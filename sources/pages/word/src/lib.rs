//! Draws a Word document as pages: WordCraft reads and lays it out, this file asks for its fonts
//! and says where each paragraph stands. The PDF is for looking only.
mod numbers;

use std::collections::BTreeMap;

use drawer::{Area, Look, Order, Wishes};
use wordcraft_doc::{Document, StoryRef};
use wordcraft_fonts::FontDb;
use wordcraft_layout::{Placed, turn_point};

/// Bullets and boxes a list or a form draws without a character in the text.
const SIGNS: &str = "•◦▪▫■□●○–✓➢❖☐☑☒→";

pub struct Word {
    doc: Document,
    /// The app's number of every paragraph of the body, in order.
    numbers: Vec<Option<usize>>,
    wishes: Wishes,
    files: Vec<Vec<u8>>,
}

drawer::drawer!(Word);

impl Word {
    pub fn open(bytes: Vec<u8>) -> Option<(Self, Vec<u8>)> {
        let doc = wordcraft_docx::read(&bytes).ok()?;
        let texts: Vec<_> = doc
            .para_paths(StoryRef::Body)
            .iter()
            .map(|path| doc.para(StoryRef::Body, path).map_or("", |para| &para.text))
            .map(numbers::letters)
            .collect();
        let numbers = numbers::align(&texts, &numbers::paragraphs(&bytes)?);
        let own = wordcraft_docx::embedded_fonts(&doc);
        let own = own.into_iter().map(|font| (font.data, font.name)).collect();
        FontDb::global().add_document_fonts(own);
        let wishes = wishes(&doc);
        let answer = wishes.answer();
        let word = Self { doc, numbers, wishes, files: Vec::new() };
        Some((word, answer))
    }

    pub fn font(&mut self, bytes: Vec<u8>) {
        self.files.push(bytes);
    }

    pub fn draw(self, order: Order) -> Option<(Vec<u8>, Vec<u8>)> {
        let db = FontDb::global();
        for file in &self.files {
            db.add_font(file.clone());
        }
        // The app chose a stand-in for what is not installed: it answers to the family's name.
        let mut named = Vec::new();
        for (look, file, first) in self.wishes.sets(&order.fonts) {
            // A symbol font's codes mean nothing in another one; those are translated instead.
            let symbols = wordcraft_doc::symbol_fonts::is_symbol_font(&look.family);
            if first && !look.family.is_empty() && !symbols && !db.is_loaded(&look.family) {
                named.push((self.files.get(file)?.clone(), look.family));
            }
        }
        db.add_document_fonts(named);
        let (pdf, layout) =
            wordcraft_pdf::export_and_layout(&self.doc, &Default::default()).ok()?;
        let units: BTreeMap<_, _> = self
            .doc
            .para_paths(StoryRef::Body)
            .into_iter()
            .zip(&self.numbers)
            .filter_map(|(path, number)| Some((path.0, format!("p{}", (*number)?))))
            .collect();
        let mut found = BTreeMap::new();
        for (page, sheet) in layout.pages.iter().enumerate() {
            lines(page, &sheet.items, &units, &mut found);
        }
        Some((drawer::places(layout.pages.len(), &found, &order.units), pdf))
    }
}

fn wishes(doc: &Document) -> Wishes {
    let mut wishes = Wishes::default();
    let db = FontDb::global();
    let mut add = |family: &str, bold, italic, text: &str, of: &dyn Fn(char) -> bool| {
        // A list of alternatives begins with the wanted one.
        let family = family.split(';').next().unwrap_or_default().trim();
        let own = !family.is_empty() && db.is_loaded(family);
        if !own && (text.is_empty() || text.chars().any(of)) {
            let look = Look { family: family.into(), bold, italic };
            wishes.add(&look, text.chars().filter(|c| of(*c)));
        }
    };
    for story in doc.shown_stories() {
        for path in doc.para_paths(story) {
            let Some(para) = doc.para(story, &path) else { continue };
            for (range, props) in para.run_ranges() {
                let Some(text) = para.text.get(range) else { continue };
                let run = doc.styles.resolve_char(para.props.style.as_deref(), props);
                if run.hidden {
                    continue;
                }
                let text = if run.caps || run.small_caps {
                    text.to_owned() + &text.to_uppercase()
                } else {
                    text.to_owned()
                };
                let complex = |c: char| run.uses_complex(c);
                let asian = |c: char| !complex(c) && wordcraft_layout::para::is_east_asian(c);
                let plain = |c: char| !complex(c) && !asian(c);
                add(&run.font, run.bold, run.italic, &text, &plain);
                // A table's style can make its rows bold.
                if path.0.len() > 1 && !run.bold {
                    add(&run.font, true, run.italic, &text, &plain);
                }
                add(&run.font_cs, run.bold_cs, run.italic_cs, &text, &complex);
                let family = wordcraft_layout::para::east_asian_font(doc, &run);
                add(family.unwrap_or_default(), run.bold, run.italic, &text, &asian);
            }
        }
    }
    add("", false, false, SIGNS, &|_| true);
    wishes
}

fn lines(
    page: usize,
    items: &[Placed],
    units: &BTreeMap<Vec<u32>, String>,
    found: &mut BTreeMap<String, Vec<Area>>,
) {
    for item in items {
        match item {
            Placed::Clip { items, .. } => lines(page, items, units, found),
            Placed::Lines { story: StoryRef::Body, path, para, l0, l1, x, y, turn } => {
                let Some(unit) = units.get(&path.0) else { continue };
                let shown = para.lines.get(*l0..*l1).unwrap_or_default();
                let top = shown.first().map_or(0.0, |line| line.top);
                for line in shown {
                    let sides = (line.c0..line.c1)
                        .filter_map(|at| Some((line.cl_left(at)?, line.cl_right(at)?)))
                        .reduce(|a, b| (a.0.min(b.0), a.1.max(b.1)));
                    let Some((left, right)) = sides else { continue };
                    let (up, down) = (line.top - top, line.top - top + line.height);
                    let (ax, ay) = turn_point(*turn, *x, *y, left, up);
                    let (bx, by) = turn_point(*turn, *x, *y, right, down);
                    found.entry(unit.clone()).or_default().push(Area {
                        page,
                        x: ax.min(bx),
                        y: ay.min(by),
                        width: (ax - bx).abs(),
                        height: (ay - by).abs(),
                    });
                }
            }
            _ => {}
        }
    }
}

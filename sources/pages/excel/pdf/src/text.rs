//! Which font sets which character, how wide text is, and its glyphs. The first drawing of a
//! document only collects the characters ([`begin`], [`asked`]); after [`install`] the same
//! drawing uses the files the app chose. Widths are in thousandths of the size.
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::rc::Rc;

use harfrust::{Direction, FontRef, ShaperData, UnicodeBuffer};
use krilla::Data;
use krilla::surface::Surface;
use krilla::text::{GlyphId, KrillaGlyph};
use skrifa::MetadataProvider;
use skrifa::instance::{LocationRef, Size};
use unicode_bidi::{BidiClass, BidiInfo, Level, bidi_class};

use crate::{Family, Font, Point, TextDirection};

/// Text no line of a sheet comes near.
const MAX_TEXT: usize = 128 * 1024;
const MAX_FAMILIES: usize = 1_024;
/// The width of a character while its font is not known yet.
const GUESS: f32 = 550.0;

struct Face {
    bytes: &'static [u8],
    shaping: ShaperData,
    pdf: krilla::text::Font,
    per_mille: f32,
    up: f32,
    down: f32,
}

#[derive(Clone, Copy)]
struct Set {
    face: usize,
    glyph: u32,
    advance: f32,
}

#[derive(Default)]
struct Fonts {
    families: Vec<String>,
    asked: Option<BTreeMap<Font, BTreeSet<char>>>,
    faces: Vec<Rc<Face>>,
    /// The files of each look, its own first.
    looks: BTreeMap<Font, Vec<usize>>,
    sets: HashMap<(Font, char), Option<Set>>,
}

thread_local! {
    static FONTS: RefCell<Fonts> = RefCell::default();
}

/// One look of a family and the characters set in it.
pub struct Asked {
    pub family: String,
    pub bold: bool,
    pub italic: bool,
    pub text: BTreeSet<char>,
}

/// A new document, whose own font is `usual`.
pub fn begin(usual: &str) {
    FONTS.with_borrow_mut(|fonts| {
        *fonts = Fonts {
            families: vec![usual.trim().into(), "Times New Roman".into(), "Courier New".into()],
            asked: Some(BTreeMap::new()),
            ..Fonts::default()
        };
    });
}

/// What was drawn since [`begin`].
pub fn asked() -> Vec<Asked> {
    FONTS.with_borrow(|fonts| {
        let asked = fonts.asked.iter().flatten();
        asked
            .map(|(font, text)| Asked {
                family: fonts.families[usize::from(font.family.0)].clone(),
                bold: font.bold,
                italic: font.italic,
                text: text.clone(),
            })
            .collect()
    })
}

/// The files, and which of them set which look of a family, the look's own one first.
pub fn install(files: Vec<Vec<u8>>, looks: Vec<(String, bool, bool, usize)>) -> Option<()> {
    let faces = files.into_iter().map(|bytes| face(bytes).map(Rc::new));
    let faces = faces.collect::<Option<Vec<_>>>()?;
    let mut sets: BTreeMap<Font, Vec<usize>> = BTreeMap::new();
    for (name, bold, italic, file) in looks {
        faces.get(file)?;
        sets.entry(Font::styled(family(&name), bold, italic)).or_default().push(file);
    }
    FONTS.with_borrow_mut(|fonts| {
        fonts.asked = None;
        fonts.faces = faces;
        fonts.looks = sets;
        fonts.sets.clear();
    });
    Some(())
}

fn face(bytes: Vec<u8>) -> Option<Face> {
    // The document lives as long as the whole instance does.
    let bytes: &'static [u8] = Box::leak(bytes.into_boxed_slice());
    let font = FontRef::new(bytes).ok()?;
    let metrics = font.metrics(Size::unscaled(), LocationRef::default());
    let per_mille = 1000.0 / f32::from(metrics.units_per_em.max(1));
    Some(Face {
        bytes,
        shaping: ShaperData::new(&font),
        pdf: krilla::text::Font::new(Data::from(bytes), 0)?,
        per_mille,
        up: metrics.ascent * per_mille,
        down: -metrics.descent * per_mille,
    })
}

pub(crate) fn looking() -> bool {
    FONTS.with_borrow(|fonts| fonts.asked.is_some())
}

/// Alternatives are parted by semicolons; the first is the wanted one.
pub(crate) fn family(name: &str) -> Family {
    let name = name.split(';').next().unwrap_or_default().trim();
    if name.is_empty() {
        return Family::Sans;
    }
    FONTS.with_borrow_mut(|fonts| {
        let families = &mut fonts.families;
        let known = families.iter().position(|known| known.eq_ignore_ascii_case(name));
        let at = known.unwrap_or_else(|| {
            if families.len() >= MAX_FAMILIES {
                return 0;
            }
            families.push(name.to_owned());
            families.len() - 1
        });
        Family(u16::try_from(at).unwrap_or(0))
    })
}

pub(crate) fn ask(font: Font, text: &str) {
    FONTS.with_borrow_mut(|fonts| {
        if let Some(asked) = &mut fonts.asked {
            asked.entry(font).or_default().extend(text.chars());
        }
    });
}

impl Fonts {
    /// The look's own files, then those of its family, of the document's font, and all others.
    fn find(&self, font: Font, c: char) -> Option<Set> {
        let plain = Font::styled(font.family, false, false);
        let usual = Font { family: Family::Sans, ..font };
        [font, plain, usual, Font::Helvetica]
            .iter()
            .filter_map(|look| self.looks.get(look))
            .flatten()
            .copied()
            .chain(0..self.faces.len())
            .find_map(|at| {
                let face = self.faces.get(at)?;
                let file = FontRef::new(face.bytes).ok()?;
                let glyph = file.charmap().map(c).filter(|glyph| glyph.to_u32() != 0)?;
                let metrics = file.glyph_metrics(Size::unscaled(), LocationRef::default());
                let advance = metrics.advance_width(glyph)? * face.per_mille;
                Some(Set { face: at, glyph: glyph.to_u32(), advance })
            })
    }

    fn set(&mut self, font: Font, c: char) -> Option<Set> {
        if let Some(known) = self.sets.get(&(font, c)) {
            return *known;
        }
        let spaced = if c.is_whitespace() { ' ' } else { c };
        let found = self.find(font, spaced);
        self.sets.insert((font, c), found);
        found
    }
}

/// A sign that is not drawn: a line's direction, a joiner, a control.
fn unseen(c: char) -> bool {
    (c.is_control() && !c.is_whitespace())
        || matches!(c, '\u{AD}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2069}' | '\u{FE00}'..='\u{FE0F}' | '\u{FEFF}')
}

pub(crate) fn char_width(font: Font, c: char) -> f32 {
    if unseen(c) {
        return 0.0;
    }
    FONTS.with_borrow_mut(|fonts| {
        if fonts.asked.is_some() {
            return GUESS;
        }
        fonts.set(font, c).map_or(GUESS, |set| set.advance)
    })
}

/// Letters that join, stack or change by their neighbours.
fn shaped(c: char) -> bool {
    matches!(u32::from(c),
        0x300..=0x36F | 0x483..=0x489 | 0x591..=0x109F | 0x1100..=0x11FF | 0x135D..=0x135F
        | 0x1700..=0x1CFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0x200C..=0x200D
        | 0xA8E0..=0xABFF | 0xFB1D..=0xFDFF | 0xFE20..=0xFE2F | 0xFE70..=0xFEFC
        | 0x10800..=0x11FFF | 0x1E900..=0x1EFFF)
}

/// One character after the other, from the left, each as wide as it is alone.
pub(crate) fn plain(text: &str, direction: TextDirection) -> bool {
    if text.is_ascii() {
        return direction != TextDirection::RightToLeft;
    }
    direction.resolve(text) != TextDirection::RightToLeft
        && !text.chars().any(|c| {
            shaped(c)
                || matches!(
                    bidi_class(c),
                    BidiClass::R | BidiClass::AL | BidiClass::RLE | BidiClass::RLO | BidiClass::RLI
                )
        })
}

/// Text of one font file, from left to right.
struct Run {
    face: Rc<Face>,
    glyphs: Vec<KrillaGlyph>,
}

fn glyph(id: u32, range: Range<usize>, [advance, x, y]: [f32; 3]) -> KrillaGlyph {
    // The page's writer counts in whole sizes.
    KrillaGlyph::new(GlyphId::new(id), advance / 1e3, x / 1e3, y / 1e3, 0.0, range, None)
}

/// Parts of `text` set by the same file. A mark or an unseen sign stays with what it follows; a
/// character no file has takes the box of the first one.
fn parts(font: Font, text: &str, range: Range<usize>) -> Vec<(Range<usize>, usize)> {
    let mut parts: Vec<(Range<usize>, usize)> = Vec::new();
    for (at, c) in text[range.clone()].char_indices() {
        let (from, to) = (range.start + at, range.start + at + c.len_utf8());
        let found = FONTS.with_borrow_mut(|fonts| fonts.set(font, c)).map(|set| set.face);
        let joins = unseen(c) || c.is_whitespace() || matches!(bidi_class(c), BidiClass::NSM);
        match parts.last_mut() {
            Some((last, face)) if joins || found.is_none_or(|found| found == *face) => last.end = to,
            _ => parts.push((from..to, found.unwrap_or(0))),
        }
    }
    parts
}

fn lay(font: Font, text: &str, direction: TextDirection) -> Vec<Run> {
    let text = text.get(..MAX_TEXT.min(text.len())).unwrap_or_default();
    let mut runs: Vec<Run> = Vec::new();
    let mut add = |face: Rc<Face>, glyphs: Vec<KrillaGlyph>| match runs.last_mut() {
        Some(run) if Rc::ptr_eq(&run.face, &face) => run.glyphs.extend(glyphs),
        _ => runs.push(Run { face, glyphs }),
    };
    if plain(text, direction) {
        FONTS.with_borrow_mut(|fonts| {
            for (at, c) in text.char_indices().filter(|(_, c)| !unseen(*c)) {
                let set = fonts.set(font, c);
                let set = set.unwrap_or(Set { face: 0, glyph: 0, advance: GUESS });
                let Some(face) = fonts.faces.get(set.face).cloned() else { return };
                let range = at..at + c.len_utf8();
                add(face, vec![glyph(set.glyph, range, [set.advance, 0.0, 0.0])]);
            }
        });
        return runs;
    }
    let level = match direction.resolve(text) {
        TextDirection::RightToLeft => Level::rtl(),
        _ => Level::ltr(),
    };
    let bidi = BidiInfo::new(text, Some(level));
    for paragraph in &bidi.paragraphs {
        let (levels, visual) = bidi.visual_runs(paragraph, paragraph.range.clone());
        for run in visual {
            let backwards = levels.get(run.start).is_some_and(Level::is_rtl);
            let mut parts = parts(font, text, run);
            if backwards {
                parts.reverse();
            }
            for (range, at) in parts {
                let face = FONTS.with_borrow(|fonts| fonts.faces.get(at).cloned());
                let Some(face) = face else { continue };
                let glyphs = shape(&face, text, range, backwards);
                add(face, glyphs);
            }
        }
    }
    runs
}

fn shape(face: &Face, text: &str, range: Range<usize>, backwards: bool) -> Vec<KrillaGlyph> {
    let Ok(font) = FontRef::new(face.bytes) else { return Vec::new() };
    let shaper = face.shaping.shaper(&font).build();
    let mut buffer = UnicodeBuffer::new();
    // A break of the line is a space here.
    let part: String = text[range.clone()]
        .chars()
        .map(|c| if c.is_whitespace() && c.len_utf8() == 1 { ' ' } else { c })
        .collect();
    buffer.push_str(&part);
    buffer.set_pre_context(&text[..range.start]);
    buffer.set_post_context(&text[range.end..]);
    buffer.set_direction(if backwards { Direction::RightToLeft } else { Direction::LeftToRight });
    buffer.set_flags(harfrust::BufferFlags::REMOVE_DEFAULT_IGNORABLES);
    buffer.guess_segment_properties();
    let shaped = shaper.shape(buffer, harfrust::ShapeOptions::new());
    let starts: BTreeSet<usize> =
        shaped.glyph_infos().iter().map(|info| info.cluster as usize).collect();
    let placed = shaped.glyph_infos().iter().zip(shaped.glyph_positions());
    placed
        .map(|(info, place)| {
            let from = info.cluster as usize;
            let to = starts.range(from + 1..).next().copied().unwrap_or(part.len());
            let scaled = [place.x_advance, place.x_offset, place.y_offset]
                .map(|value| value as f32 * face.per_mille);
            glyph(info.glyph_id, range.start + from..range.start + to, scaled)
        })
        .collect()
}

pub(crate) fn width(font: Font, text: &str, direction: TextDirection) -> f32 {
    if looking() || plain(text, direction) {
        return text.chars().map(|c| char_width(font, c)).sum();
    }
    let runs = lay(font, text, direction);
    runs.iter().flat_map(|run| &run.glyphs).map(|glyph| glyph.x_advance * 1e3).sum()
}

pub(crate) fn reach(font: Font, text: &str, direction: TextDirection) -> Option<(f32, f32)> {
    if looking() || !text.chars().any(shaped) {
        return None;
    }
    let runs = lay(font, text, direction);
    Some(runs.iter().fold((0.0, 0.0), |(up, down): (f32, f32), run| {
        (up.max(run.face.up), down.max(run.face.down))
    }))
}

pub(crate) fn draw(
    surface: &mut Surface<'_>,
    origin: Point,
    size: f32,
    font: Font,
    text: &str,
    direction: TextDirection,
) {
    let mut x = origin.x;
    for run in lay(font, text, direction) {
        let start = krilla::geom::Point::from_xy(x, origin.y);
        surface.draw_glyphs(start, &run.glyphs, run.face.pdf.clone(), text, size, false);
        x += run.glyphs.iter().map(|glyph| glyph.x_advance * size).sum::<f32>();
    }
}

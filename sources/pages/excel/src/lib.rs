//! Draws a workbook as the pages it would print: GridCraft reads and lays it out, this file asks
//! for its fonts and says where each cell stands. The PDF is for looking only.
use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use std::ops::RangeInclusive;

use drawer::{Area, Look, Order, Wishes};
use gridcraft_core::{CellRef, RangeRef};
use gridcraft_engine::cmd::print::{PrintOptions, SheetLayout, layouts, render_pdf};
use gridcraft_model::{Sheet, StyleId, Visibility, Workbook};
use gridcraft_pdf::Font;

/// What a number, a date or a sheet too narrow for one may show.
const USUAL: RangeInclusive<char> = ' '..='~';
const MAX_PROPERTIES: u64 = 1 << 20;
/// Points per sheet pixel.
const POINTS: f32 = 0.75;
/// Between a cell's edge and its text, and the most a row can be high; in pixels.
const GAP: f32 = 2.0;
const MAX_HEIGHT: f32 = 546.0;

pub struct Excel {
    book: Workbook,
    wishes: Wishes,
    files: Vec<Vec<u8>>,
}

drawer::drawer!(Excel);

impl Excel {
    pub fn open(bytes: Vec<u8>) -> Option<(Self, Vec<u8>)> {
        let (mut book, _) = gridcraft_xlsx::read_xlsx(&bytes).ok()?;
        for index in 0..book.sheets.len() {
            // Every text is to be seen, also one the file leaves out when printing.
            let sheet = book.sheet_mut(index)?;
            sheet.print.print_area = None;
            sheet.print.draft = false;
        }
        js_sys::Date::set(saved(&bytes).unwrap_or_default());
        gridcraft_pdf::begin(&book.styles.get(StyleId::DEFAULT).font.name);
        // This drawing only finds out which characters are set in which font.
        pages(&book)?;
        let mut wishes = Wishes::default();
        for asked in gridcraft_pdf::asked() {
            let look = Look { family: asked.family, bold: asked.bold, italic: asked.italic };
            wishes.add(&look, asked.text.into_iter().chain(USUAL));
        }
        let answer = wishes.answer();
        Some((Self { book, wishes, files: Vec::new() }, answer))
    }

    pub fn font(&mut self, bytes: Vec<u8>) {
        self.files.push(bytes);
    }

    pub fn draw(mut self, order: Order) -> Option<(Vec<u8>, Vec<u8>)> {
        let looks = self.wishes.sets(&order.fonts);
        let looks = looks.into_iter().map(|(look, file, _)| {
            (look.family, look.bold, look.italic, file)
        });
        gridcraft_pdf::install(self.files, looks.collect())?;
        for index in 0..self.book.sheets.len() {
            let heights = heights(&self.book, index);
            let sheet = self.book.sheet_mut(index)?;
            for (row, height) in heights {
                sheet.rows.entry(row).or_default().size = Some(height);
            }
        }
        let (layouts, pdf) = pages(&self.book)?;
        let mut found = BTreeMap::new();
        let mut page = 0;
        for layout in &layouts {
            let sheet = self.book.sheet(layout.sheet)?;
            let wanted = Wanted::of(sheet, &order.units);
            for at in 0..layout.pages.len() {
                cells(sheet, layout, at, page, &wanted, &mut found);
                page += 1;
            }
        }
        Some((drawer::places(page, &found, &order.units), pdf))
    }
}

/// The day the file was last saved on, in milliseconds since 1970.
fn saved(bytes: &[u8]) -> Option<f64> {
    let mut package = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let mut text = String::new();
    let part = package.by_name("docProps/core.xml").ok()?;
    part.take(MAX_PROPERTIES).read_to_string(&mut text).ok()?;
    let (_, rest) = text.split_once("<dcterms:modified")?;
    let mut day = rest.split_once('>')?.1.get(..10)?.splitn(3, '-');
    let year = day.next()?.parse().ok()?;
    let (month, day) = (day.next()?.parse().ok()?, day.next()?.parse().ok()?);
    Some(gridcraft_core::date::days_from_civil(year, month, day) as f64 * 86_400_000.0)
}

/// The rows whose height the file leaves to the program that opens it, where what they hold needs
/// more than the usual one. Sizes of a sheet are in pixels, those of a font in points.
fn heights(book: &Workbook, index: usize) -> BTreeMap<u32, f32> {
    let mut heights = BTreeMap::new();
    let Some((sheet, range)) = book
        .sheet(index)
        .filter(|sheet| sheet.visibility == Visibility::Visible)
        .and_then(|sheet| Some((sheet, sheet.used_range()?)))
    else {
        return heights;
    };
    let merged: BTreeMap<CellRef, RangeRef> =
        sheet.merges.iter().map(|range| (range.start, *range)).collect();
    for (at, cell) in sheet.cells.iter_range(range) {
        let given = sheet.rows.get(&at.row).is_some_and(|row| row.size.is_some() || row.hidden);
        let area = merged.get(&at).copied().unwrap_or(RangeRef::cell(at));
        if given || area.start.row != area.end.row || cell.value.is_empty() {
            continue;
        }
        let style = book.styles.get(cell.style);
        let size = style.font.size;
        let usual = size * 1.8;
        let need = if style.align.wrap || style.align.rotation != 0 {
            let text = gridcraft_engine::display::cell_text(book, sheet, at);
            let family = Font::family_for(&style.font.name);
            let font = Font::styled(family, style.font.bold, style.font.italic);
            let width = |text: &str| gridcraft_pdf::text_width(font, size, text) / POINTS;
            let room = (area.start.col..=area.end.col).map(|col| sheet.col_width(col)).sum::<f32>();
            let line = size * 1.2 / POINTS;
            match f32::from(style.align.rotation) {
                0.0 => line * lines(&text, room - 2.0 * GAP, &width) as f32 + 2.0 * GAP,
                255.0 => line * text.chars().count() as f32,
                turn => {
                    let (rise, run) = turn.to_radians().sin_cos();
                    width(&text) * rise.abs() + line * run + 2.0 * GAP
                }
            }
        } else {
            usual
        };
        let need = need.max(usual).round().min(MAX_HEIGHT);
        if need > sheet.default_row_height {
            let height = heights.entry(at.row).or_insert(need);
            *height = height.max(need);
        }
    }
    heights
}

/// Lines `text` takes when each may be `room` wide. A word wider than that is cut.
fn lines(text: &str, room: f32, width: &dyn Fn(&str) -> f32) -> usize {
    let room = room.max(1.0);
    let space = width(" ");
    let paragraph = |text: &str| {
        let (mut lines, mut used) = (1, 0.0);
        for word in text.split(' ') {
            let word = width(word);
            if used > 0.0 && used + space + word > room {
                lines += 1;
                used = word;
            } else {
                used += if used > 0.0 { space + word } else { word };
            }
            if used > room {
                let whole = (used / room).floor();
                lines += whole as usize;
                used -= whole * room;
            }
        }
        lines
    };
    text.split('\n').map(paragraph).sum()
}

fn pages(book: &Workbook) -> Option<(Vec<SheetLayout>, Vec<u8>)> {
    let layouts = layouts(book, &PrintOptions { all_sheets: true, ..Default::default() });
    let pdf = render_pdf(book, &layouts, "", "").ok()?;
    Some((layouts, pdf.bytes))
}

/// The wanted cells of a sheet with the area each takes.
#[derive(Default)]
struct Wanted<'a> {
    by_row: BTreeMap<u32, Vec<(&'a str, RangeRef)>>,
    /// Those over more than one row.
    tall: Vec<(&'a str, RangeRef)>,
}

impl<'a> Wanted<'a> {
    /// A cell is `s<sheet>.<cell>`, the sheet by the number the file gives it.
    fn of(sheet: &Sheet, units: &'a [String]) -> Self {
        let merged: BTreeMap<CellRef, RangeRef> =
            sheet.merges.iter().map(|range| (range.start, *range)).collect();
        let mut wanted = Self::default();
        let mine = format!("s{}.", sheet.file_id);
        for unit in units {
            let Some(cell) = unit.strip_prefix(&mine).and_then(CellRef::parse) else { continue };
            let range = merged.get(&cell).copied().unwrap_or(RangeRef::cell(cell));
            if range.start.row == range.end.row {
                wanted.by_row.entry(cell.row).or_default().push((unit, range));
            } else {
                wanted.tall.push((unit, range));
            }
        }
        wanted
    }

    /// Those that may lie on a page with these rows.
    fn on(&self, rows: &[Stretch]) -> impl Iterator<Item = &(&'a str, RangeRef)> {
        let rows = rows.iter().flat_map(|(first, last, _)| self.by_row.range(first..=last));
        rows.flat_map(|(_, cells)| cells).chain(&self.tall)
    }
}

/// One stretch of rows or columns on a page: the first and last, and where it begins.
type Stretch = (u32, u32, f32);

/// The repeated titles and then the page's own part, as [`render_pdf`] sets them.
fn stretches(
    titles: Option<(u32, u32)>,
    band: (u32, u32),
    from: f32,
    size: &dyn Fn(u32) -> f32,
) -> Vec<Stretch> {
    let titles = titles.filter(|(first, _)| *first < band.0);
    let titles = titles.map(|(first, last)| (first, last.min(band.0 - 1)));
    let mut at = from;
    titles
        .into_iter()
        .chain([band])
        .map(|(first, last)| {
            let begin = at;
            at += (first..=last).map(size).sum::<f32>();
            (first, last, begin)
        })
        .collect()
}

/// Where `range` lies on the page, from and to; nothing when none of it is on it.
fn span(
    stretches: &[Stretch],
    range: RangeInclusive<u32>,
    size: &dyn Fn(u32) -> f32,
) -> Option<(f32, f32)> {
    // A repeated title counts once a page, in its last place.
    stretches.iter().rev().find_map(|(first, last, begin)| {
        let (from, to) = ((*range.start()).max(*first), (*range.end()).min(*last));
        let start = begin + (*first..from).map(size).sum::<f32>();
        let length = (from..=to).map(size).sum::<f32>();
        (from <= to && length > 0.0).then_some((start, start + length))
    })
}

fn cells(
    sheet: &Sheet,
    layout: &SheetLayout,
    at: usize,
    page: usize,
    wanted: &Wanted,
    found: &mut BTreeMap<String, Vec<Area>>,
) {
    let (row, col) = layout.pages[at];
    let (Some(rows), Some(cols)) = (layout.row_bands.get(row), layout.col_bands.get(col)) else {
        return;
    };
    let k = POINTS * layout.scale;
    let height = |row: u32| sheet.row_height(row) * k;
    let width = |col: u32| sheet.col_width(col) * k;
    let [left, right, top, bottom, ..] = layout.margins;
    let rows = stretches(layout.title_rows, *rows, layout.heading_h * k, &height);
    let cols = stretches(layout.title_cols, *cols, layout.heading_w * k, &width);
    let end = |stretches: &[Stretch], size: &dyn Fn(u32) -> f32| {
        let last = stretches.last().copied().unwrap_or_default();
        last.2 + (last.0..=last.1).map(size).sum::<f32>()
    };
    let centred = |centre: bool, paper: f32, margins: f32, used: f32| {
        if centre { (((paper - margins).max(36.0) - used) / 2.0).max(0.0) } else { 0.0 }
    };
    let settings = &layout.settings;
    let x0 = left + centred(settings.center_h, layout.page_w, left + right, end(&cols, &width));
    let y0 = top + centred(settings.center_v, layout.page_h, top + bottom, end(&rows, &height));
    for (unit, range) in wanted.on(&rows) {
        let Some((up, down)) = span(&rows, range.start.row..=range.end.row, &height) else {
            continue;
        };
        let Some((from, to)) = span(&cols, range.start.col..=range.end.col, &width) else {
            continue;
        };
        let (from, to) = (x0 + from, x0 + to);
        let x = if sheet.right_to_left { layout.page_w - to } else { from };
        let area = Area { page, x, y: y0 + up, width: to - from, height: down - up };
        found.entry((*unit).to_owned()).or_default().push(area);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gridcraft_core::Value;

    fn cell(name: &str) -> CellRef {
        CellRef::parse(name).unwrap()
    }

    /// Without a font file no text is drawn, but everything stands where it would.
    fn places(book: &Workbook, units: &[&str]) -> String {
        let (excel, _) = Excel::open(gridcraft_xlsx::write_xlsx(book).unwrap()).unwrap();
        let units = units.iter().map(|unit| (*unit).to_owned()).collect();
        let (map, pdf) = excel.draw(Order { fonts: Vec::new(), units }).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
        String::from_utf8(map).unwrap()
    }

    fn book(texts: &[(&str, &str)]) -> Workbook {
        let mut book = Workbook::new();
        let sheet = book.sheet_mut(0).unwrap();
        for (at, text) in texts {
            sheet.set_value(cell(at), Value::text(*text));
        }
        book
    }

    #[test]
    fn a_repeated_title_stands_on_every_page_and_a_cell_on_its_own() {
        let mut book = book(&[("A1", "Title"), ("B100", "Last")]);
        let sheet = book.sheet_mut(0).unwrap();
        sheet.file_id = 7;
        sheet.print.title_rows = Some((0, 0));
        sheet.print.print_area = Some(RangeRef::parse("A1:A2").unwrap());
        let map = places(&book, &["s7.A1", "s7.B100", "s1.A1", "s7.C9"]);
        assert!(map.starts_with(r#"{"pages":3,"#), "{map}");
        let title = map.split(r#""unit":"s7.A1""#).next().unwrap();
        assert_eq!(title.matches(r#""page""#).count(), 3, "{map}");
        assert_eq!(map.matches(r#""unit""#).count(), 2, "{map}");
        assert_eq!(map.matches(r#""page":2"#).count(), 2, "{map}");
    }

    #[test]
    fn a_row_without_a_height_grows_with_its_text_and_a_merged_cell_is_one_area() {
        let mut book = book(&[("A1", "word word word word word word word"), ("A2", "x"), ("C4", "x")]);
        let style = book.styles.derive(StyleId::DEFAULT, |style| style.align.wrap = true);
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_style(cell("A1"), style);
        sheet.merges.push(RangeRef::parse("A2:C3").unwrap());
        let map = places(&book, &["s1.A1", "s1.A2"]);
        let sizes: Vec<_> = map
            .split(r#""height":"#)
            .skip(1)
            .map(|rest| rest.split(',').next().unwrap().parse::<u32>().unwrap())
            .collect();
        assert!(sizes[0] > 3_000 && sizes[1] == 3_000, "{map}");
        let widths: Vec<_> = map
            .split(r#""width":"#)
            .skip(1)
            .map(|rest| rest.split(',').next().unwrap().parse::<u32>().unwrap())
            .collect();
        assert_eq!(widths[1], 3 * widths[0], "{map}");
    }

    #[test]
    fn what_is_no_workbook_is_refused() {
        assert!(Excel::open(b"PK\x03\x04 no".to_vec()).is_none());
    }

    #[test]
    fn long_words_are_cut_and_breaks_begin_a_line() {
        let width = |text: &str| text.chars().count() as f32;
        assert_eq!(lines("aa bb cc", 5.0, &width), 2);
        assert_eq!(lines("aa\nbb", 9.0, &width), 2);
        assert_eq!(lines("aaaaaaaaaaaa", 5.0, &width), 3);
    }
}

//! Stands in for GridCraft's own PDF writer: the same functions, but every text is set in a font
//! file the app handed over instead of one of the fourteen fonts every PDF reader has. Pages keep
//! what was drawn on them; the PDF is written at the end.
mod text;

use krilla::color::rgb;
use krilla::geom::{Path, PathBuilder, Rect as Box, Size, Transform};
use krilla::image::Image;
use krilla::page::PageSettings;
use krilla::paint::{Fill, FillRule, LineJoin, Stroke, StrokeDash};
use krilla::surface::Surface;
use krilla::{Document, SerializeSettings};

pub use text::{Asked, asked, begin, install};

/// Everything drawn on all pages; a page past it stays as it is.
const MAX_OPS: usize = 4_000_000;
const MAX_IMAGE_PIXELS: u64 = 40_000_000;
/// Decoded pictures of one document.
pub const MAX_DOC_IMAGE_BYTES: u64 = 192 * 1024 * 1024;

pub type Rgb = [u8; 3];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TextDirection {
    #[default]
    Auto,
    /// The first character that is not a space decides.
    Context,
    LeftToRight,
    RightToLeft,
}

impl TextDirection {
    pub fn resolve(self, text: &str) -> Self {
        use unicode_bidi::{BidiClass, bidi_class};
        let strong = |c: &char| {
            matches!(bidi_class(*c), BidiClass::L | BidiClass::R | BidiClass::AL)
        };
        let first = match self {
            Self::Auto => text.chars().find(strong),
            Self::Context => text.chars().find(|c| !c.is_whitespace()),
            explicit => return explicit,
        };
        match first.map(bidi_class) {
            Some(BidiClass::R | BidiClass::AL) => Self::RightToLeft,
            _ => Self::LeftToRight,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

impl Point {
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
}

/// Where a line of text begins, and its clockwise turn in radians.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Baseline {
    pub origin: Point,
    pub angle: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Rect {
    pub const fn new(x: f32, y: f32, width: f32, height: f32) -> Self {
        Self { x, y, width, height }
    }
}

/// A family by its place in the list of names met so far.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Family(pub(crate) u16);

#[allow(non_upper_case_globals)]
impl Family {
    /// The workbook's own font.
    pub const Sans: Self = Self(0);
    pub(crate) const Serif: Self = Self(1);
    pub(crate) const Mono: Self = Self(2);
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Font {
    pub(crate) family: Family,
    pub(crate) bold: bool,
    pub(crate) italic: bool,
}

/// GridCraft's names for the fonts it draws charts and formulas with.
#[allow(non_upper_case_globals)]
impl Font {
    pub const Helvetica: Self = Self::styled(Family::Sans, false, false);
    pub const HelveticaBold: Self = Self::styled(Family::Sans, true, false);
    pub const HelveticaOblique: Self = Self::styled(Family::Sans, false, true);
    pub const TimesRoman: Self = Self::styled(Family::Serif, false, false);
    pub const TimesBold: Self = Self::styled(Family::Serif, true, false);
    pub const TimesItalic: Self = Self::styled(Family::Serif, false, true);
    pub const TimesBoldItalic: Self = Self::styled(Family::Serif, true, true);
    pub const Courier: Self = Self::styled(Family::Mono, false, false);
    pub const Symbol: Self = Self::TimesRoman;

    pub const fn styled(family: Family, bold: bool, italic: bool) -> Self {
        Self { family, bold, italic }
    }

    pub fn family_for(name: &str) -> Family {
        text::family(name)
    }

    /// Every character is drawn: by this font, by another one, or as its box.
    pub fn can_encode(self, _: char) -> bool {
        true
    }

    /// In thousandths of the size.
    pub fn char_width(self, c: char) -> u16 {
        text::char_width(self, c).round().clamp(0.0, 65_535.0) as u16
    }
}

pub fn width_is_char_sum(_: Font, text: &str, direction: TextDirection) -> bool {
    text::plain(text, direction)
}

pub fn text_width(font: Font, size: f32, text: &str) -> f32 {
    text_width_with_direction(font, size, text, TextDirection::Auto)
}

pub fn text_width_with_direction(
    font: Font,
    size: f32,
    text: &str,
    direction: TextDirection,
) -> f32 {
    text::width(font, text, direction) * size / 1000.0
}

#[derive(Debug)]
pub struct Error(&'static str);

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Error {}

enum Op {
    Save,
    Restore,
    Clip(Rect),
    Shape { path: Path, fill: Option<Rgb>, stroke: Option<Stroke> },
    Text { at: Baseline, size: f32, font: Font, color: Rgb, text: String, direction: TextDirection },
    Image { at: Rect, image: Image },
}

pub struct Page {
    width: f32,
    height: f32,
    ops: Vec<Op>,
    ops_left: usize,
    image_room: u64,
}

fn finite(values: &[f32]) -> bool {
    values.iter().all(|value| value.is_finite() && value.abs() < 1.0e6)
}

fn line(color: Rgb, width: f32, dash: &[f32], join: LineJoin) -> Stroke {
    let usable = !dash.is_empty()
        && dash.iter().all(|part| part.is_finite() && *part >= 0.0)
        && dash.iter().sum::<f32>() > 0.0;
    let [r, g, b] = color;
    Stroke {
        paint: rgb::Color::new(r, g, b).into(),
        width: if width.is_finite() { width.clamp(0.05, 1_000.0) } else { 0.5 },
        line_join: join,
        dash: usable.then(|| StrokeDash { array: dash.to_vec(), offset: 0.0 }),
        ..Default::default()
    }
}

fn polygon(points: &[[f32; 2]], close: bool) -> Option<Path> {
    let (first, rest) = points.split_first()?;
    if rest.is_empty() || !points.iter().all(|point| finite(point)) {
        return None;
    }
    let mut path = PathBuilder::new();
    path.move_to(first[0], first[1]);
    rest.iter().for_each(|point| path.line_to(point[0], point[1]));
    if close {
        path.close();
    }
    path.finish()
}

fn corners(x: f32, y: f32, w: f32, h: f32) -> [[f32; 2]; 4] {
    [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
}

impl Page {
    pub fn width(&self) -> f32 {
        self.width
    }

    pub fn height(&self) -> f32 {
        self.height
    }

    /// Nothing is decoded while only the characters are looked for.
    pub fn image_room(&self) -> u64 {
        if text::looking() { 0 } else { self.image_room }
    }

    fn push(&mut self, op: Op) {
        if self.ops_left > 0 && !text::looking() {
            self.ops_left -= 1;
            self.ops.push(op);
        }
    }

    fn shape(&mut self, path: Option<Path>, fill: Option<Rgb>, stroke: Option<Stroke>) {
        if let Some(path) = path
            && (fill.is_some() || stroke.is_some())
        {
            self.push(Op::Shape { path, fill, stroke });
        }
    }

    /// The pages are for looking; nothing on them is clicked.
    pub fn link_uri(&mut self, _: f32, _: f32, _: f32, _: f32, _: &str) {}

    pub fn link_page(&mut self, _: Rect, _: usize, _: Point) {}

    /// Always kept, so that every `restore` finds its `save`.
    pub fn save(&mut self) {
        self.ops.push(Op::Save);
    }

    pub fn restore(&mut self) {
        self.ops.push(Op::Restore);
    }

    pub fn clip_rect(&mut self, x: f32, y: f32, w: f32, h: f32) {
        self.push(Op::Clip(Rect::new(x, y, w.max(0.0), h.max(0.0))));
    }

    pub fn fill_rect(&mut self, x: f32, y: f32, w: f32, h: f32, color: Rgb) {
        if w > 0.0 && h > 0.0 {
            self.shape(polygon(&corners(x, y, w, h), true), Some(color), None);
        }
    }

    pub fn rect_stroke(&mut self, x: f32, y: f32, w: f32, h: f32, width: f32, color: Rgb) {
        let stroke = line(color, width, &[], LineJoin::Miter);
        self.shape(polygon(&corners(x, y, w, h), true), None, Some(stroke));
    }

    pub fn stroke_line(&mut self, x0: f32, y0: f32, x1: f32, y1: f32, width: f32, color: Rgb) {
        self.stroke_line_dashed(Point::new(x0, y0), Point::new(x1, y1), width, color, &[]);
    }

    pub fn stroke_line_dashed(
        &mut self,
        start: Point,
        end: Point,
        width: f32,
        color: Rgb,
        dash: &[f32],
    ) {
        let path = polygon(&[[start.x, start.y], [end.x, end.y]], false);
        self.shape(path, None, Some(line(color, width, dash, LineJoin::Miter)));
    }

    pub fn polyline(&mut self, points: &[[f32; 2]], width: f32, color: Rgb, dash: &[f32]) {
        let stroke = line(color, width, dash, LineJoin::Round);
        self.shape(polygon(points, false), None, Some(stroke));
    }

    pub fn polygon(&mut self, points: &[[f32; 2]], fill: Option<Rgb>, stroke: Option<(Rgb, f32)>) {
        let stroke = stroke.map(|(color, width)| line(color, width, &[], LineJoin::Round));
        self.shape(polygon(points, true), fill, stroke);
    }

    pub fn circle(
        &mut self,
        cx: f32,
        cy: f32,
        r: f32,
        fill: Option<Rgb>,
        stroke: Option<(Rgb, f32)>,
    ) {
        if r <= 0.0 || !finite(&[cx, cy, r]) {
            return;
        }
        let k = r * 0.552_284_8;
        let mut path = PathBuilder::new();
        path.move_to(cx + r, cy);
        path.cubic_to(cx + r, cy + k, cx + k, cy + r, cx, cy + r);
        path.cubic_to(cx - k, cy + r, cx - r, cy + k, cx - r, cy);
        path.cubic_to(cx - r, cy - k, cx - k, cy - r, cx, cy - r);
        path.cubic_to(cx + k, cy - r, cx + r, cy - k, cx + r, cy);
        path.close();
        let stroke = stroke.map(|(color, width)| line(color, width, &[], LineJoin::Miter));
        self.shape(path.finish(), fill, stroke);
    }

    /// How far shaped text reaches above and below its line. The usual reach fits all other text.
    pub fn text_vertical_extents_with_direction(
        &mut self,
        font: Font,
        size: f32,
        text: &str,
        direction: TextDirection,
    ) -> Option<(f32, f32)> {
        let (up, down) = text::reach(font, text, direction)?;
        Some((up * size / 1000.0, down * size / 1000.0))
    }

    pub fn text(&mut self, x: f32, y: f32, size: f32, font: Font, color: Rgb, text: &str) {
        let origin = Point::new(x, y);
        self.text_with_direction(origin, size, font, color, text, TextDirection::Auto);
    }

    pub fn text_with_direction(
        &mut self,
        origin: Point,
        size: f32,
        font: Font,
        color: Rgb,
        text: &str,
        direction: TextDirection,
    ) {
        let at = Baseline { origin, angle: 0.0 };
        self.text_rotated_with_direction(at, size, font, color, text, direction);
    }

    pub fn text_rotated(
        &mut self,
        origin: Point,
        size: f32,
        font: Font,
        color: Rgb,
        text: &str,
        angle: f32,
    ) {
        let at = Baseline { origin, angle };
        self.text_rotated_with_direction(at, size, font, color, text, TextDirection::Auto);
    }

    pub fn text_rotated_with_direction(
        &mut self,
        at: Baseline,
        size: f32,
        font: Font,
        color: Rgb,
        text: &str,
        direction: TextDirection,
    ) {
        if text.is_empty() || size <= 0.0 || !finite(&[size, at.origin.x, at.origin.y, at.angle]) {
            return;
        }
        text::ask(font, text);
        self.push(Op::Text { at, size, font, color, text: text.to_owned(), direction });
    }

    /// `rgba` holds the picture row by row, four bytes a pixel.
    pub fn image_rgba(&mut self, at: Rect, rgba: &[u8], [width, height]: [u32; 2]) {
        let pixels = u64::from(width) * u64::from(height);
        let bytes = pixels * 4;
        let shown = at.width > 0.0
            && at.height > 0.0
            && finite(&[at.x, at.y, at.width, at.height]);
        if !shown || pixels == 0 || pixels > MAX_IMAGE_PIXELS || bytes > self.image_room() {
            return;
        }
        let Some(rgba) = rgba.get(..bytes as usize) else { return };
        self.image_room -= bytes;
        let image = Image::from_rgba8(rgba.to_vec(), width, height);
        self.push(Op::Image { at, image });
    }
}

#[derive(Clone, Debug, Default)]
pub struct Info {
    pub title: String,
    pub author: String,
    pub creator: String,
}

#[derive(Default)]
pub struct PdfDoc {
    pages: Vec<Page>,
    pub info: Info,
}

impl PdfDoc {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_page(&mut self, width: f32, height: f32) -> &mut Page {
        let side = |value: f32, usual| {
            if value.is_finite() { value.clamp(3.0, 14_400.0) } else { usual }
        };
        let (ops_left, image_room) = self
            .pages
            .last()
            .map_or((MAX_OPS, MAX_DOC_IMAGE_BYTES), |page| (page.ops_left, page.image_room));
        self.pages.push(Page {
            width: side(width, 612.0),
            height: side(height, 792.0),
            ops: Vec::new(),
            ops_left,
            image_room,
        });
        let last = self.pages.len() - 1;
        &mut self.pages[last]
    }

    /// The room is the same for every document.
    pub fn set_image_budget(&mut self, _: u64) {}

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    pub fn page_mut(&mut self, index: usize) -> Option<&mut Page> {
        self.pages.get_mut(index)
    }

    /// The app says itself which font it had to replace.
    pub fn missing_arabic_font(&self) -> bool {
        false
    }

    pub fn missing_indic_font(&self) -> bool {
        false
    }

    pub fn finish(self) -> Result<Vec<u8>, Error> {
        if text::looking() {
            return Ok(Vec::new());
        }
        let mut document = Document::new_with(SerializeSettings {
            enable_tagging: false,
            xmp_metadata: false,
            ..Default::default()
        });
        for page in self.pages {
            let size = PageSettings::from_wh(page.width, page.height).ok_or(Error("page size"))?;
            let mut sheet = document.start_page_with(size);
            let mut surface = sheet.surface();
            replay(&mut surface, page.ops);
            surface.finish();
            sheet.finish();
        }
        document.finish().map_err(|_| Error("The pages could not be written"))
    }
}

/// `saved` holds how much was put on the surface since each `save`.
fn replay(surface: &mut Surface<'_>, ops: Vec<Op>) {
    let mut saved: Vec<usize> = Vec::new();
    let mut open = 0usize;
    let solid = |[r, g, b]: Rgb| Fill { paint: rgb::Color::new(r, g, b).into(), ..Default::default() };
    for op in ops {
        match op {
            Op::Save => saved.push(std::mem::take(&mut open)),
            Op::Restore => {
                if let Some(before) = saved.pop() {
                    (0..open).for_each(|_| surface.pop());
                    open = before;
                }
            }
            Op::Clip(rect) => {
                // Nothing shows through an area without a size, and neither does a hair of one.
                let path = finite(&[rect.x, rect.y, rect.width, rect.height])
                    .then(|| {
                        let (w, h) = (rect.width.max(0.001), rect.height.max(0.001));
                        let area = Box::from_xywh(rect.x, rect.y, w, h)?;
                        let mut path = PathBuilder::new();
                        path.push_rect(area);
                        path.finish()
                    })
                    .flatten();
                if let Some(path) = path {
                    surface.push_clip_path(&path, &FillRule::NonZero);
                    open += 1;
                }
            }
            Op::Shape { path, fill, stroke } => {
                surface.set_fill(fill.map(solid));
                surface.set_stroke(stroke);
                surface.draw_path(&path);
            }
            Op::Text { at, size, font, color, text, direction } => {
                surface.set_fill(Some(solid(color)));
                surface.set_stroke(None);
                let Baseline { origin, angle } = at;
                let turned = angle != 0.0;
                if turned {
                    let turn = Transform::from_rotate_at(angle.to_degrees(), origin.x, origin.y);
                    surface.push_transform(&turn);
                }
                text::draw(surface, origin, size, font, &text, direction);
                if turned {
                    surface.pop();
                }
            }
            Op::Image { at, image } => {
                if let Some(size) = Size::from_wh(at.width, at.height) {
                    surface.push_transform(&Transform::from_translate(at.x, at.y));
                    surface.draw_image(image, size);
                    surface.pop();
                }
            }
        }
    }
    (0..open + saved.iter().sum::<usize>()).for_each(|_| surface.pop());
}

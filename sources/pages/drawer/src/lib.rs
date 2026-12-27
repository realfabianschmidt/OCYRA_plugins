//! What a page drawer and the app say to each other (PLUGIN_API, "Page drawer"). The app runs the
//! drawer without any file, clock or network: bytes come in through `take`, bytes go out as a
//! pointer to their lengths followed by the parts.
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

const MAX_WISHES: usize = 64;
const MAX_CHARS: usize = 8_192;
/// Areas of one text, and of all of them.
const MAX_REGIONS: usize = 64;
const MAX_ALL: usize = 65_536;

#[derive(Serialize)]
struct Wish {
    family: String,
    bold: bool,
    italic: bool,
    text: String,
}

/// One look of a family.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub struct Look {
    pub family: String,
    pub bold: bool,
    pub italic: bool,
}

/// The characters a document sets in each look, apart by script: a font rarely has all of them,
/// and the app looks for a file per wish.
#[derive(Default)]
pub struct Wishes(BTreeMap<(Look, u8), (usize, BTreeSet<char>)>);

/// Which characters one file can be expected to hold together.
fn script(c: char) -> u8 {
    match u32::from(c) {
        0..=0x36F | 0x1E00..=0x1EFF | 0x2000..=0x206F | 0x20A0..=0x20CF => 0,
        0x370..=0x3FF | 0x1F00..=0x1FFF => 1,
        0x400..=0x52F => 2,
        0x590..=0x5FF => 3,
        0x600..=0x77F | 0x8A0..=0x8FF | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF => 4,
        0x900..=0xDFF => 5,
        0xE00..=0xE7F => 6,
        0x1100..=0x11FF | 0x3130..=0x318F | 0xAC00..=0xD7AF => 7,
        0x2E80..=0x312F | 0x3190..=0x9FFF | 0xF900..=0xFAFF | 0xFE30..=0xFE4F
        | 0xFF00..=0xFFEF | 0x20000..=0x3FFFF => 8,
        0x2070..=0x2BFF => 9,
        _ => 10,
    }
}

impl Wishes {
    /// Characters without a shape of their own, and the private ones of symbol fonts, ask for
    /// nothing; the look itself is always asked for.
    pub fn add(&mut self, look: &Look, text: impl IntoIterator<Item = char>) {
        let mut found: BTreeMap<u8, (usize, BTreeSet<char>)> = BTreeMap::new();
        for c in text {
            let private = matches!(u32::from(c), 0xE000..=0xF8FF | 0xFFF0..=0xFFFF);
            if c.is_whitespace() || c.is_control() || private {
                continue;
            }
            let entry = found.entry(script(c)).or_default();
            entry.0 += 1;
            entry.1.insert(c);
        }
        if found.is_empty() {
            found.insert(0, Default::default());
        }
        for (script, (count, chars)) in found {
            let entry = self.0.entry((look.clone(), script)).or_default();
            entry.0 += count;
            entry.1.extend(chars);
        }
    }

    /// The most used wishes, in a fixed order.
    fn chosen(&self) -> Vec<(&(Look, u8), &BTreeSet<char>)> {
        let mut all: Vec<_> = self.0.iter().collect();
        all.sort_by_key(|(_, (count, _))| std::cmp::Reverse(*count));
        all.truncate(MAX_WISHES);
        all.sort_by_key(|(key, _)| *key);
        all.into_iter().map(|(key, (_, chars))| (key, chars)).collect()
    }

    pub fn answer(&self) -> Vec<u8> {
        let fonts: Vec<_> = self
            .chosen()
            .into_iter()
            .map(|((look, _), chars)| Wish {
                family: look.family.chars().filter(|c| !c.is_control()).take(40).collect(),
                bold: look.bold,
                italic: look.italic,
                text: chars.iter().take(MAX_CHARS).collect(),
            })
            .collect();
        serde_json::json!({ "fonts": fonts }).to_string().into_bytes()
    }

    /// Which file sets which look, by the wish first in it; the others are fallbacks.
    pub fn sets(&self, used: &[usize]) -> Vec<(Look, usize, bool)> {
        let mut last: Option<&Look> = None;
        self.chosen()
            .into_iter()
            .zip(used)
            .map(|(((look, _), _), file)| {
                let first = last != Some(look);
                last = Some(look);
                (look.clone(), *file, first)
            })
            .collect()
    }
}

/// What the app asks for in the end.
#[derive(Deserialize)]
pub struct Order {
    /// Per wish, which file sets it.
    pub fonts: Vec<usize>,
    pub units: Vec<String>,
}

/// A place on a page, in points from its upper left corner.
#[derive(Clone, Copy, Debug)]
pub struct Area {
    pub page: usize,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// The places of the wanted texts, ready to send.
pub fn places(pages: usize, found: &BTreeMap<String, Vec<Area>>, wanted: &[String]) -> Vec<u8> {
    let points = |value: f32| (f64::from(value) * 100.0).round();
    let mut left = MAX_ALL;
    let mut places = Vec::new();
    let mut seen = BTreeSet::new();
    for unit in wanted {
        let Some(areas) = found.get(unit).filter(|_| seen.insert(unit)) else {
            continue;
        };
        let mut regions = Vec::new();
        for area in areas.iter().take(MAX_REGIONS.min(left)) {
            // Text may begin left of the paper; what is on it counts.
            let (x, y) = (points(area.x.max(0.0)), points(area.y.max(0.0)));
            let width = points(area.x + area.width) - x;
            let height = points(area.y + area.height) - y;
            let fits = |at: f64, length: f64| length >= 1.0 && at + length <= 1_440_000.0;
            if area.page < pages && fits(x, width) && fits(y, height) {
                regions.push(serde_json::json!({
                    "page": area.page, "x": x as u32, "y": y as u32,
                    "width": width as u32, "height": height as u32,
                }));
            }
        }
        if !regions.is_empty() {
            left -= regions.len();
            places.push(serde_json::json!({ "unit": unit, "regions": regions }));
        }
    }
    serde_json::json!({ "pages": pages, "places": places }).to_string().into_bytes()
}

pub fn room(length: usize) -> *mut u8 {
    Box::leak(vec![0u8; length].into_boxed_slice()).as_mut_ptr()
}

/// # Safety
/// `at` came from [`room`] with this very length and is given back once.
pub unsafe fn given(at: *mut u8, length: usize) -> Vec<u8> {
    unsafe { Vec::from_raw_parts(at, length, length) }
}

/// The parts' lengths, four bytes each, and then the parts.
pub fn answer(parts: &[&[u8]]) -> *const u8 {
    let mut out = Vec::new();
    for part in parts {
        let Ok(length) = u32::try_from(part.len()) else {
            return std::ptr::null();
        };
        out.extend(length.to_le_bytes());
    }
    parts.iter().for_each(|part| out.extend_from_slice(part));
    Box::leak(out.into_boxed_slice()).as_ptr()
}

/// The four functions the app calls, over a type with `open`, `font` and `draw`.
#[macro_export]
macro_rules! drawer {
    ($document:ty) => {
        thread_local! {
            static OPEN: std::cell::RefCell<Option<$document>> = const { std::cell::RefCell::new(None) };
        }
        #[unsafe(no_mangle)]
        pub extern "C" fn take(length: usize) -> *mut u8 {
            $crate::room(length)
        }
        #[unsafe(no_mangle)]
        pub extern "C" fn begin(at: *mut u8, length: usize) -> *const u8 {
            let bytes = unsafe { $crate::given(at, length) };
            let Some((document, wishes)) = <$document>::open(bytes) else {
                return std::ptr::null();
            };
            OPEN.with_borrow_mut(|open| *open = Some(document));
            $crate::answer(&[&wishes])
        }
        #[unsafe(no_mangle)]
        pub extern "C" fn font(at: *mut u8, length: usize) {
            let bytes = unsafe { $crate::given(at, length) };
            OPEN.with_borrow_mut(|open| {
                if let Some(open) = open {
                    open.font(bytes);
                }
            });
        }
        #[unsafe(no_mangle)]
        pub extern "C" fn draw(at: *mut u8, length: usize) -> *const u8 {
            let order = unsafe { $crate::given(at, length) };
            let document = OPEN.with_borrow_mut(Option::take);
            let drawn = document
                .zip($crate::order(&order))
                .and_then(|(document, order)| document.draw(order));
            match drawn {
                Some((map, pdf)) => $crate::answer(&[&map, &pdf]),
                None => std::ptr::null(),
            }
        }
    };
}

pub fn order(bytes: &[u8]) -> Option<Order> {
    serde_json::from_slice(bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn look(family: &str) -> Look {
        Look { family: family.into(), bold: false, italic: false }
    }

    #[test]
    fn scripts_are_asked_for_apart_and_the_first_sets_the_look() {
        let mut wishes = Wishes::default();
        wishes.add(&look("Arial"), "Hafen, Порт\u{F0B7}\n".chars());
        wishes.add(&look("Wingdings"), "\u{F0FC}".chars());
        let answer = String::from_utf8(wishes.answer()).unwrap();
        assert!(answer.contains(r#""text":",Haefn""#), "{answer}");
        assert!(answer.contains(r#""text":"Порт""#), "{answer}");
        let sets = wishes.sets(&[0, 1, 2]);
        assert_eq!(
            sets.iter().map(|(look, file, first)| (look.family.as_str(), *file, *first)).collect::<Vec<_>>(),
            [("Arial", 0, true), ("Arial", 1, false), ("Wingdings", 2, true)]
        );
    }

    #[test]
    fn only_wanted_places_on_the_paper_are_sent() {
        let area = |page, x, width| Area { page, x, y: 5.0, width, height: 10.0 };
        let found = [
            ("p1".to_owned(), vec![area(0, -3.0, 10.0), area(2, 0.0, 10.0), area(1, 0.0, 0.0)]),
            ("p2".to_owned(), vec![area(0, 0.0, 10.0)]),
        ]
        .into();
        let map = places(2, &found, &["p1".into(), "p1".into(), "p3".into()]);
        assert_eq!(
            String::from_utf8(map).unwrap(),
            r#"{"pages":2,"places":[{"regions":[{"height":1000,"page":0,"width":700,"x":0,"y":500}],"unit":"p1"}]}"#
        );
    }
}

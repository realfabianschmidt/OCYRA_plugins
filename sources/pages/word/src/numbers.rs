//! The app numbers the paragraphs of the file itself (`p1`, `p2`, …; `sources/office/src/docx.js`).
//! The layout's own paragraphs are matched to them, so that a place never belongs to another text.
use std::io::{Cursor, Read};

use quick_xml::events::Event;

const MAX_XML: u64 = 64 * 1024 * 1024;
/// The largest comparison of what differs between the two lists: 4,000 by 4,000 paragraphs.
const MAX_CELLS: usize = 16_000_000;

fn part(archive: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str) -> Option<String> {
    let mut text = String::new();
    let file = archive.by_name(name).ok()?;
    file.take(MAX_XML).read_to_string(&mut text).ok()?;
    Some(text)
}

pub fn letters(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).collect()
}

/// The letters of every paragraph of the body that the app counts, in order.
pub fn paragraphs(bytes: &[u8]) -> Option<Vec<String>> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    let links = part(&mut archive, "_rels/.rels")?;
    let mut reader = quick_xml::Reader::from_str(&links);
    let mut main = None;
    loop {
        match reader.read_event().ok()? {
            Event::Eof => break,
            Event::Start(tag) | Event::Empty(tag) => {
                let value = |name: &str| {
                    let found = tag.try_get_attribute(name).ok()??;
                    Some(String::from_utf8_lossy(&found.value).into_owned())
                };
                if value("Type").is_some_and(|kind| kind.ends_with("/officeDocument")) {
                    main = value("Target");
                }
            }
            _ => {}
        }
    }
    Some(body(&part(&mut archive, main?.trim_start_matches('/'))?)?)
}

fn body(xml: &str) -> Option<Vec<String>> {
    #[derive(Clone, Copy, PartialEq)]
    enum Role {
        Document,
        Blocks,
        Paragraph,
        Text,
        Other,
    }
    let mut reader = quick_xml::Reader::from_str(xml);
    let (mut roles, mut found) = (Vec::<Role>::new(), Vec::<String>::new());
    let role = |parent: Option<Role>, name: &[u8]| match (parent, name) {
        (None, b"document") => Role::Document,
        (Some(Role::Document), b"body") => Role::Blocks,
        (Some(Role::Blocks), b"p") => Role::Paragraph,
        (
            Some(Role::Blocks),
            b"tbl" | b"tr" | b"tc" | b"sdt" | b"sdtContent" | b"customXml",
        ) => Role::Blocks,
        // A text box is a story of its own.
        (Some(Role::Paragraph), b"txbxContent" | b"Fallback" | b"del" | b"moveFrom") => Role::Other,
        (Some(Role::Paragraph), b"t") => Role::Text,
        (Some(Role::Paragraph), _) => Role::Paragraph,
        _ => Role::Other,
    };
    loop {
        match reader.read_event().ok()? {
            Event::Eof => return Some(found),
            Event::Start(tag) => {
                let parent = roles.last().copied();
                let next = role(parent, tag.local_name().as_ref());
                if parent == Some(Role::Blocks) && next == Role::Paragraph {
                    found.push(String::new());
                }
                roles.push(next);
            }
            Event::Empty(tag) => {
                let parent = roles.last().copied();
                if parent == Some(Role::Blocks) && tag.local_name().as_ref() == b"p" {
                    found.push(String::new());
                }
            }
            Event::Text(text) if roles.last() == Some(&Role::Text) => {
                if let Some(last) = found.last_mut() {
                    last.push_str(&letters(&text.decode().ok()?));
                }
            }
            Event::End(_) => {
                roles.pop();
            }
            _ => {}
        }
    }
}

/// Whether at least half of the longer text is a common beginning and a common end.
fn alike(a: &str, b: &str) -> bool {
    let (a, b): (Vec<_>, Vec<_>) = (a.chars().collect(), b.chars().collect());
    let shorter = a.len().min(b.len());
    let head = a.iter().zip(&b).take_while(|(a, b)| a == b).count();
    let tail = a.iter().rev().zip(b.iter().rev()).take(shorter - head).take_while(|(a, b)| a == b);
    let same = head + tail.count();
    same > 0 && same * 2 >= a.len().max(b.len())
}

/// Which of the file's paragraphs, counted from one, each laid out paragraph is. Only the text
/// decides: a paragraph that could be another one has no place.
pub fn align(shown: &[String], file: &[String]) -> Vec<Option<usize>> {
    let mut found = vec![None; shown.len()];
    let same = |(a, b): &(&String, &String)| a == b;
    let head = shown.iter().zip(file).take_while(same).count();
    let (rest, own) = (&shown[head..], &file[head..]);
    let tail = rest.iter().rev().zip(own.iter().rev()).take_while(same).count();
    let (rows, columns) = (rest.len() - tail, own.len() - tail);
    for at in 0..head {
        found[at] = Some(at + 1);
    }
    for back in 1..=tail {
        found[shown.len() - back] = Some(file.len() - back + 1);
    }
    if rows.saturating_mul(columns) > MAX_CELLS {
        return found;
    }
    // The longest common sequence of what lies between.
    let width = columns + 1;
    let mut longest = vec![0u16; (rows + 1) * width];
    for row in (0..rows).rev() {
        for column in (0..columns).rev() {
            longest[row * width + column] = if rest[row] == own[column] {
                longest[(row + 1) * width + column + 1] + 1
            } else {
                longest[(row + 1) * width + column].max(longest[row * width + column + 1])
            };
        }
    }
    // One that reads a little differently (a field, a symbol) is its counterpart if as many lie
    // between the same neighbours in both lists and the two begin and end alike.
    let mut gap = |rows: std::ops::Range<usize>, columns: std::ops::Range<usize>| {
        if rows.len() != columns.len() {
            return;
        }
        for (row, column) in rows.zip(columns) {
            let (a, b) = (&rest[row], &own[column]);
            if alike(a, b) {
                found[head + row] = Some(head + column + 1);
            }
        }
    };
    let (mut row, mut column) = (0, 0);
    let (mut from_row, mut from_column) = (0, 0);
    let mut pairs = Vec::new();
    while row < rows && column < columns {
        if rest[row] == own[column] {
            gap(from_row..row, from_column..column);
            pairs.push((row, column));
            (row, column) = (row + 1, column + 1);
            (from_row, from_column) = (row, column);
        } else if longest[(row + 1) * width + column] >= longest[row * width + column + 1] {
            row += 1;
        } else {
            column += 1;
        }
    }
    gap(from_row..rows, from_column..columns);
    for (row, column) in pairs {
        found[head + row] = Some(head + column + 1);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paragraphs_are_counted_as_the_app_counts_them() {
        let xml = r#"<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>One, two</w:t></w:r></w:p>
          <w:p/><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t><w:drawing><w:txbxContent><w:p><w:r>
          <w:t>Box</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r></w:p></w:tc></w:tr></w:tbl>
          <w:ins><w:p><w:r><w:t>Not counted</w:t></w:r></w:p></w:ins></w:body></w:document>"#;
        assert_eq!(body(xml).unwrap(), ["Onetwo", "", "Cell"]);
    }

    #[test]
    fn a_missing_or_added_paragraph_never_moves_the_others() {
        let list = |texts: &[&str]| texts.iter().map(|text| text.to_string()).collect::<Vec<_>>();
        let file = list(&["a", "b", "c", "d"]);
        assert_eq!(align(&file, &file), [Some(1), Some(2), Some(3), Some(4)]);
        // As many, but not the same ones.
        assert_eq!(align(&list(&["a", "x", "b", "d"]), &file), [Some(1), None, Some(2), Some(4)]);
        // One reads a little differently: another page number in a field, or none.
        let field = list(&["a", "onpage3now", "c", "d"]);
        for shown in ["onpage12now", "onpagenow"] {
            let shown = list(&["a", shown, "c", "d"]);
            assert_eq!(align(&shown, &field), [Some(1), Some(2), Some(3), Some(4)]);
        }
        assert_eq!(align(&list(&["a", "other", "c", "d"]), &field)[1], None);
        // A text that comes again further down does not take the ones between along.
        assert_eq!(
            align(&list(&["a", "d", "b", "c", "d"]), &file),
            [Some(1), None, Some(2), Some(3), Some(4)]
        );
        assert_eq!(align(&list(&["a", "c", "d"]), &file), [Some(1), Some(3), Some(4)]);
        assert_eq!(
            align(&list(&["a", "b", "x", "", "c", "d"]), &file),
            [Some(1), Some(2), None, None, Some(3), Some(4)]
        );
    }
}

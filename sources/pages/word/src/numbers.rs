//! The app numbers the paragraphs of the file itself (`p1`, `p2`, …; `sources/office/src/docx.js`).
//! The layout's own paragraphs are matched to them, so that a place never belongs to another text.
use std::io::{Cursor, Read};

use quick_xml::events::Event;

const MAX_XML: u64 = 64 * 1024 * 1024;
/// How far the two lists may be apart before a paragraph counts as missing.
const WINDOW: usize = 200;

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

/// Which of the file's paragraphs, counted from one, each laid out paragraph is.
pub fn align(shown: &[String], file: &[String]) -> Vec<Option<usize>> {
    if shown.len() == file.len() {
        return (1..=file.len()).map(Some).collect();
    }
    let mut from = 0;
    shown
        .iter()
        .map(|text| {
            if text.is_empty() {
                return None;
            }
            let near = file.get(from..)?.iter().take(WINDOW);
            let at = from + near.into_iter().position(|own| own == text)?;
            from = at + 1;
            Some(from)
        })
        .collect()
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
        assert_eq!(align(&list(&["1", "2", "3", "4"]), &file), [Some(1), Some(2), Some(3), Some(4)]);
        assert_eq!(align(&list(&["a", "c", "d"]), &file), [Some(1), Some(3), Some(4)]);
        assert_eq!(
            align(&list(&["a", "b", "x", "", "c", "d"]), &file),
            [Some(1), Some(2), None, None, Some(3), Some(4)]
        );
    }
}

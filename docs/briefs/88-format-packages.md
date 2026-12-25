# 88 Format packages: representation and dropped data

App brief 88 owns this work. Packages: `webvtt`, `ass`, `sbv`, `sami`, `microdvd`, `xliff`, `csv`, `i18n-json`,
`tmx`, `glossary-csv` (next to `subrip`). Each is one `handler.js` with the sole ES-module default and no host
capability. A package cannot import a shared module, so the subtitle packages and the tabular
packages each carry a copy of one prelude; `tests/formats/packages.test.mjs` keeps the copies equal.

## Left out

- MicroDVD export: `FormatExportRequest` carries no frame rate, so the package imports only.
- XLSX (brief 75's writer path).
- Binary subtitle input: the subtitle packages accept text only, like SubRip.

## Subtitle formats (exact ticks, whole units only)

An export refuses a tick that is not a whole number of the format's unit (ms; ASS centiseconds)
and a cue the format cannot express, with `invalid_input` and `{ item }`.

| Format | Kept | Dropped on import |
|---|---|---|
| WebVTT | start, end, text with its tags (`<v>`, `<i>`, `<c>`, ...) | header text, NOTE, STYLE, REGION, cue identifiers, cue settings |
| ASS/SSA | Start, End, Text with override tags (`{\an8}`, `{\i1}`) and `\N` as a line break | other Dialogue columns (layer, style, name, margins, effect), Comment lines, every section but [Events]; export writes one Default style |
| SBV | start, end, text | nothing (no style data) |
| SAMI | SYNC start, P text, `<br>` as line break, inline tags | STYLE block, P class, everything outside SYNC; a cue ends at the next SYNC; an unclosed last cue and several P per SYNC are refused; export refuses overlapping cues |

## MicroDVD (import only, extension `sub`)

- The frame rate is always the request's `frameRate`; without one the answer is
  `frame_rate_required`, after the file itself was read. A rate in the file never replaces it.
- A first line `{1}{1}<rate>` or `{0}{0}<rate>` is a declaration. A whole number or one decimal must
  equal the chosen rate; two or more decimals may be the chosen rate rounded (23.976 and 23.98 for
  24000/1001). Anything else is `invalid_input` at that line.
- `frame * 254016000000 * denominator / numerator` must be a whole tick (all common rates are),
  otherwise `unsupported_input`.
- `|` becomes a line break; `{y:i}`, `{c:$0000FF}` and the other codes stay in the cue text.
  Dropped: the declaration line and a `{DEFAULT}{}` style line before the first cue.
- Refused: a missing end frame, an end not after its start, an empty text, any other line, more than
  3600 cues. Text input only.

## XLIFF 1.2 and 2.0/2.1: closing GP03-D02 and D03

- `sourceMarkup` and a target's `markup` are token lists. Each inline element is a code whose `id`
  is the element in canonical form (`<x id="name"/>`, `<ph id="1">...</ph>`); containers (1.2 `g`,
  `mrk`; 2.x `pc`, `mrk`) are an opening code (`<g id="1">`) and a closing code (`</g>`) around their
  text. `label` is `{id}`, `<id>` and `</id>`. `source` is the text with labels. A target code that
  its source lacks is refused as `invalid_input`.
- Review states map one to one: 1.2 `new` (and read-only `needs-translation`), `translated`,
  `signed-off` = reviewed, `final`, `needs-review-translation` = rejected; 2.x `initial` = new,
  `translated`, `reviewed`, `final`. 2.x rejected is written as `state="translated"
  subState="ocyra:rejected"`; the 1.2 value `needs-review-translation` found in a 2.x file (as in
  the GP03 input) is read as rejected. A target without a state is translated in 1.2 and new in
  2.x. Any other state is `unsupported_input`. 2.x state is read from `segment` (the standard
  place) and, failing that, from `target` (as the GP03 input has it); it is written on `segment`.
- Export is rebuilt from the track alone (`roundtripFile` is null). Dropped: groups, `ignorable`,
  `seg-source`, `alt-trans`, `context-group`, `approved` and every attribute or extension element
  not named in `plugins/format/xliff/handler.js`. Export always writes `resname`/`name` and the
  XLIFF namespace. A code that did not come from XLIFF is written as its label text.
- Malformed XML, a second root, a bad entity, a duplicate attribute, a missing `source` or `id`, a
  target without a target language: `invalid_input` with `{ line, column }` (or `{ line }`).
  DOCTYPE and a non-UTF encoding declaration: `unsupported_input`. Other versions:
  `unsupported_version`.

## CSV and i18n JSON

- CSV: columns `key`, `source`, optional `context`, `notes`, and one column per target language
  tag. Delimiter `,` `;` or tab, read from the header (a tie is `unsupported_input`). Input is
  UTF-8 (BOM allowed) or UTF-16 with a BOM, from text or base64; other encodings are refused, not
  guessed. Export is UTF-8 without BOM, comma, CRLF, all target languages. No review state: a
  filled target is translated.
- i18n JSON: one language per file, nested or flat string values. The path is kept in
  `reference.unitId` so export rebuilds the nesting. Each brace group (ICU argument, plural block,
  `{{mustache}}`) is one opaque code. Non-string values are `unsupported_input`.

## TMX and glossary CSV (target `terminology`)

The manifest names what the file holds: `resources: ["memory"]` or `["glossary"]`. Languages come from
the file; nothing is asked. An entry a package cannot use is counted under a reason and the rest of the
file is still read or written: `incomplete` (a side is missing or blank), `languages` (missing, not a
BCP 47 tag, or the same twice), `unsupported` (cannot be written in the format, or over the limits),
`draft` (the format has no status). A broken file is an error with a position. Text only: the app
decodes UTF-8 and UTF-16; anything else arrives as bytes and is refused.

- TMX, extension `tmx`: reads 1.1 to 1.4b, writes `version="1.4"` (what the 1.4b DTD fixes) with one `tu`
  per entry. A unit with several target variants gives several entries. The source is `tu srclang`, then
  the header's; `*all*`, none or an empty one means the first variant; `en` finds `en-US` when nothing else fits.
  `en_US` reads as `en-US`. Dropped: `bpt`, `ept`, `ph`, `it`, `ut` with their content, notes, props, dates,
  users. A DOCTYPE that only names the DTD is passed over, one with declarations is refused, so no
  entity is ever expanded. Characters XML 1.0 cannot carry leave an entry out of the export.
- Glossary CSV, extension `csv`: `sourceLanguage,targetLanguage,term,approvedTranslation,forbiddenVariants,caseSensitive,domainTags`,
  any order, all required: an import replaces a known term, so a missing column would empty that field.
  `|` separates variants and tags. An unknown column is refused. A value starting with `=`, `+`, `-` or `@`
  is written with a leading apostrophe, so no spreadsheet runs it, and read without it. Rows
  read as approved, so drafts stay out of the export. Written with a BOM and commas; read with `,` `;` or
  tab. The 2.x column names and its notes column are not read.

### Review fixes (2026-12-25)

- TMX: `en-US` no longer takes an `en-GB` variant as its source; the unit is counted as `languages`. Unknown entities, characters XML forbids and a `tu` outside `body` are refused at their own position.
- Glossary CSV: every delimiter is quoted, so no spreadsheet starts an unguarded cell inside a value. The header row alone decides the delimiter, also with CR line ends (the table CSV package, too).
- Both accept the same registered old language tags as the host, such as `i-klingon`.
- MicroDVD: a `{DEFAULT}{}` line may also follow the stated rate, and a text may hold U+2028; both refused the whole file before.
- Known limit: a `caseSensitive` value a spreadsheet translated, such as `FALSCH`, is counted as `unsupported`.

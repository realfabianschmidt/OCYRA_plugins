// API v1: explicit results, no ambient or host access.
// ---- shared terminology prelude (identical in every terminology package; a test enforces it) ----
class Rejection extends Error {
  constructor(code, location) {
    super();
    this.result = { status: 'error', error: { code, ...(location ? { location } : {}) } };
  }
}
function reject(code = 'invalid_input', location) { throw new Rejection(code, location); }
function shape(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
// The host's language rule: BCP 47 by structure (language, extlangs, script, region, variants,
// extensions, private use); the registry is not consulted. An underscore is read as a hyphen.
const TAG = /^(?:(?:[a-z]{2,3}(?:-[a-z]{3}(?![a-z0-9])){0,3}|[a-z]{4,8})(?:-[a-z]{4}(?![a-z0-9]))?(?:-(?:[a-z]{2}|[0-9]{3})(?![a-z0-9]))?((?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3})(?![a-z0-9]))*)((?:-[a-wyz0-9](?:-[a-z0-9]{2,8})+)*)(?:-x(?:-[a-z0-9]{1,8})+)?|x(?:-[a-z0-9]{1,8})+)$/;
// Registered before that structure existed; the host accepts exactly these as well.
const GRANDFATHERED = new Set(['en-gb-oed', 'i-ami', 'i-bnn', 'i-default', 'i-enochian', 'i-hak', 'i-klingon', 'i-lux',
  'i-mingo', 'i-navajo', 'i-pwn', 'i-tao', 'i-tay', 'i-tsu', 'sgn-be-fr', 'sgn-be-nl', 'sgn-ch-de', 'art-lojban',
  'cel-gaulish', 'no-bok', 'no-nyn', 'zh-guoyu', 'zh-hakka', 'zh-min', 'zh-min-nan', 'zh-xiang']);
const tags = new Map();
function languageTag(raw) {
  const text = (raw ?? '').trim().replace(/_/g, '-');
  if (!tags.has(text)) tags.set(text, checkedTag(text));
  return tags.get(text);
}
function checkedTag(text) {
  // ASCII first: lower case would turn some other letters into ASCII ones.
  if (!/^[A-Za-z0-9-]{1,255}$/.test(text)) return null;
  if (GRANDFATHERED.has(text.toLowerCase())) return text;
  const match = TAG.exec(text.toLowerCase());
  if (!match) return null;
  const variants = (match[1] ?? '').split('-').slice(1);
  const singletons = (match[2] ?? '').split('-').filter((part) => part.length === 1);
  return new Set(variants).size === variants.length && new Set(singletons).size === singletons.length ? text : null;
}
const sameLanguage = (a, b) => a.toLowerCase() === b.toLowerCase();
const blank = (text) => /^[\t-\r \x85\xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]*$/.test(text);
function utf8Length(text) {
  let bytes = 0;
  for (const c of text) { const point = c.codePointAt(0); bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4; }
  return bytes;
}
// An entry's text holds at most 65,536 bytes of UTF-8.
const fits = (text) => text.length * 3 <= 65536 || utf8Length(text) <= 65536;
// `read(text, skip)` returns the items; `write(items, skip)` returns { filename, mediaType, content }.
// `skip(reason)` counts one entry that stays out; the rest of the file is still used.
function terminologyPlugin({ read, write }) {
  function counter() {
    const counts = new Map();
    const skip = (reason) => { counts.set(reason, (counts.get(reason) ?? 0) + 1); };
    return { skip, skipped: () => [...counts].map(([reason, count]) => ({ reason, count })) };
  }
  function importFile({ file }) {
    if (!shape(file, ['filename', 'mediaType', 'data'])) reject();
    // The host decodes UTF-8 and UTF-16; bytes that arrive here are in no encoding it knows.
    const { data } = file;
    if (!shape(data, ['encoding', 'content']) || data.encoding !== 'text' || typeof data.content !== 'string') reject('unsupported_input');
    const text = data.content.replace(/^\uFEFF/, '');
    if (!text.trim()) reject('empty_input');
    const { skip, skipped } = counter();
    const items = read(text, skip);
    if (!(items.entries ?? items.terms).length && !skipped().length) reject('empty_input');
    return { items, skipped: skipped() };
  }
  function exportItems({ items }) {
    const { skip, skipped } = counter();
    const { filename, mediaType, content } = write(items, skip);
    return { file: { filename, mediaType, data: { encoding: 'text', content } }, skipped: skipped() };
  }
  return async function run(request) {
    try {
      if (request?.target !== 'terminology') reject('unsupported_input');
      const artifact = shape(request, ['target', 'file']) ? importFile(request)
        : shape(request, ['target', 'items']) ? exportItems(request) : reject();
      return { status: 'ok', artifact };
    } catch (error) {
      if (error instanceof Rejection) return error.result;
      throw error;
    }
  };
}
// ---- end of shared prelude ----
// Glossary as CSV (RFC 4180), one term per row, seven columns by header name in any order. All are
// required, because an import replaces a known term: a column that is missing would silently empty
// that field. `|` separates variants and tags; caseSensitive is true, false or empty.
// The delimiter is the one of , ; or tab that the header row uses. An unknown column is refused rather
// than lost. Spaces around a value are not part of it. CSV has no status: every row reads as approved,
// and a draft stays out of an export. Export writes UTF-8 with a BOM (spreadsheets need it), commas and
// CRLF rows. A value that a spreadsheet would run as a formula gets a leading
// apostrophe, which an import takes off again. A term that would not come back the same, such as a variant with a `|`, stays out too.
function records(text) {
  const header = text.split(/[\r\n]/, 1)[0];
  const counts = [',', ';', '\t'].map((delimiter) => {
    let quoted = false, count = 0;
    for (const c of header) { if (c === '"') quoted = !quoted; else if (!quoted && c === delimiter) count++; }
    return count;
  });
  const best = Math.max(...counts);
  if (!best) reject('invalid_input', { line: 1 });
  if (counts.filter((count) => count === best).length > 1) reject('unsupported_input', { line: 1 });
  const delimiter = [',', ';', '\t'][counts.indexOf(best)];
  const rows = [];
  let row = [], field = '', quoted = false, opened = false, line = 1, rowLine = 1, quoteLine = 1;
  const endField = () => { row.push(field); field = ''; opened = false; };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0] !== '') rows.push({ cells: row, line: rowLine });
    row = [];
    rowLine = line + 1;
  };
  for (let at = 0; at < text.length; at++) {
    const c = text[at];
    if (quoted) {
      if (c === '"' && text[at + 1] === '"') { field += '"'; at++; } else if (c === '"') quoted = false; else { if (c === '\n') line++; field += c; }
    } else if (c === '"') {
      if (field !== '' || opened) reject('invalid_input', { line });
      quoted = opened = true;
      quoteLine = line;
    } else if (c === delimiter) endField();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[at + 1] === '\n') at++;
      endRow();
      line++;
    } else if (opened) reject('invalid_input', { line });
    else field += c;
  }
  if (quoted) reject('invalid_input', { line: quoteLine });
  if (field !== '' || row.length) endRow();
  return rows;
}
const COLUMNS = ['sourceLanguage', 'targetLanguage', 'term', 'approvedTranslation', 'forbiddenVariants', 'caseSensitive', 'domainTags'];
const list = (value) => [...new Set(value.split('|').map((part) => part.trim()).filter((part) => !blank(part)))];
const tagFits = (tag) => !/[\x00-\x1F\x7F-\x9F]/.test(tag) && utf8Length(tag) <= 64;
function read(text, skip) {
  const [header, ...rows] = records(text);
  const names = header.cells.map((name) => name.trim().toLowerCase());
  while (names.length && !names[names.length - 1]) names.pop();
  const where = COLUMNS.map((column) => names.indexOf(column.toLowerCase()));
  if (where.includes(-1) || names.length !== COLUMNS.length) reject('invalid_input', { line: 1 });
  const terms = [];
  for (const { cells, line } of rows) {
    if (cells.every((cell) => blank(cell))) continue;
    if (cells.length < names.length || cells.slice(names.length).some((cell) => !blank(cell))) reject('invalid_input', { line });
    const [source, target, term, approvedTranslation, variants, sensitive, domains] = where.map((index) => plain(cells[index].trim()));
    const sourceLanguage = languageTag(source), targetLanguage = languageTag(target);
    const forbiddenVariants = list(variants), domainTags = list(domains), caseSensitive = sensitive.toLowerCase();
    if (blank(term) || blank(approvedTranslation)) skip('incomplete');
    else if (!sourceLanguage || !targetLanguage || sameLanguage(sourceLanguage, targetLanguage)) skip('languages');
    else if (![term, approvedTranslation, ...forbiddenVariants].every(fits) || forbiddenVariants.length > 256
        || domainTags.length > 16 || !domainTags.every(tagFits) || !['', 'true', 'false'].includes(caseSensitive)) skip('unsupported');
    else terms.push({ sourceLanguage, targetLanguage, term, approvedTranslation, forbiddenVariants,
      caseSensitive: caseSensitive === 'true', status: 'approved', domainTags });
  }
  return { resource: 'glossary', terms };
}
// `=1+1` is written as `'=1+1` and `'=1+1` as `''=1+1`, so every value comes back as it was.
const guarded = (value) => (/^'*[=+\-@]/.test(value) ? `'${value}` : value);
const plain = (value) => (/^'+[=+\-@]/.test(value) ? value.slice(1) : value);
// Every delimiter is quoted: a spreadsheet that splits at `;` would else start a new, unguarded cell there.
const cell = (value) => (/[",;\t\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
function write({ terms }, skip) {
  const rows = [COLUMNS];
  for (const term of terms) {
    const parts = [...term.forbiddenVariants, ...term.domainTags];
    if (term.status !== 'approved') skip('draft');
    else if ([term.term, term.approvedTranslation, ...parts].some((text) => text !== text.trim())
        || parts.some((text) => text.includes('|'))) skip('unsupported');
    else rows.push([term.sourceLanguage, term.targetLanguage, term.term, term.approvedTranslation, term.forbiddenVariants.join('|'),
      String(term.caseSensitive), term.domainTags.join('|')]);
  }
  return { filename: 'glossary.csv', mediaType: 'text/csv', content: '\uFEFF' + rows.map((row) => row.map((value) => cell(guarded(value))).join(',')).join('\r\n') + '\r\n' };
}
export default terminologyPlugin({ read, write });

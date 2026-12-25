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
// TMX 1.4b (and the older 1.x files with the same elements). Each target variant of a unit becomes one
// entry. The source is the variant in the unit's srclang, else in the header's; `*all*`, none or an empty one means the
// unit's first variant. A srclang that says less or more than a variant (`en` for `en-US`) is matched when
// only one variant fits; one that says something else (`en-GB` for `en-US`) is not. Inline codes (bpt, ept, ph, it, ut) are dropped with their content, `hi` keeps its text;
// line ends read as \n. Also dropped: header, notes, props, segtype, dates, users and usage counts.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const NAME = '[^\\s/>=<"\'&!?]+';
const OPEN = new RegExp(`<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`, 'y');
const ATTRIBUTE = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g');
// A DOCTYPE that names the DTD is common and passed over; one with its own declarations is refused.
const DOCTYPE = /<!DOCTYPE(?:[^[\]<>"']|"[^"<]*"|'[^'<]*')*>/y;
const CODES = new Set(['bpt', 'ept', 'ph', 'it', 'ut']);
const legal = (point) => point === 9 || point === 10 || point === 13 || (point >= 0x20 && point <= 0xD7FF)
  || (point >= 0xE000 && point <= 0xFFFD) || (point >= 0x10000 && point <= 0x10FFFF);
const ILLEGAL = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/;

function read(source, skip) {
  const fail = (offset) => {
    const before = source.slice(0, offset);
    reject('invalid_input', { line: before.split(/\r\n?|\n/).length,
      column: offset - Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) });
  };
  // `offset` is where `raw` stands. Line ends are read in the same pass, so a written `&#13;` stays.
  const decode = (raw, offset) => (/[&\r]/.test(raw) ? raw.replace(/\r\n?|&(?:(#x[0-9A-Fa-f]+|#[0-9]+|[A-Za-z]+);)?/g, (match, body, index) => {
    if (match[0] === '\r') return '\n';
    if (!body) fail(offset + index);
    if (body[0] !== '#') return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : fail(offset + index);
    const point = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return legal(point) ? String.fromCodePoint(point) : fail(offset + index);
  }) : raw);
  const lines = (raw) => (raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw);
  const attributes = (raw, offset) => {
    const found = {};
    for (const match of raw.matchAll(ATTRIBUTE)) {
      const [whole, name, double, single] = match, value = double ?? single;
      if (Object.hasOwn(found, name)) fail(offset + match.index);
      found[name] = decode(value, offset + match.index + whole.length - 1 - value.length);
    }
    return found;
  };
  // Most tags of a file are the same few, so each is parsed once.
  const known = new Map();
  const tagAt = (offset) => {
    const text = source.slice(offset, source.indexOf('>', offset) + 1);
    const seen = known.get(text);
    if (seen) return seen;
    OPEN.lastIndex = offset;
    const match = OPEN.exec(source);
    if (!match) fail(offset);
    const tag = { name: match[1], raw: match[2], empty: Boolean(match[3]), length: match[0].length };
    if (known.size < 1000 && match[0] === text) known.set(text, tag);
    return tag;
  };
  const named = (tag, offset) => (tag.attributes ??= attributes(tag.raw, offset + 1 + tag.name.length));
  let at = 0;
  if (source.startsWith('<?xml')) {
    const end = source.indexOf('?>');
    if (end < 0) fail(0);
    const encoding = /encoding\s*=\s*["']([^"']+)["']/.exec(source.slice(0, end));
    if (encoding && !/^(?:utf-?8|utf-?16(?:le|be)?|us-ascii)$/i.test(encoding[1])) reject('unsupported_input', { line: 1 });
    at = end + 2;
  }
  const illegal = source.search(ILLEGAL);
  if (illegal >= 0) fail(illegal);
  const entries = [], stack = [];
  // `segment` collects the text of the open seg; `hidden` is the depth at which a code began.
  let rooted = false, headerLanguage, unit = null, variant = null, segment = null, hidden = 0;
  const open = (tag, offset) => {
    const { name } = tag;
    const parent = stack[stack.length - 1];
    if (!stack.length) {
      if (rooted || name !== 'tmx') fail(offset);
      rooted = true;
      const { version } = named(tag, offset);
      if (version === undefined) fail(offset);
      if (!/^1\.[1-4]b?$/.test(version)) reject('unsupported_version');
    } else if (segment !== null) {
      if (!hidden && CODES.has(name)) hidden = stack.length + 1;
    } else if (name === 'header' && parent === 'tmx') headerLanguage = named(tag, offset).srclang;
    else if (name === 'tu' && parent === 'body') unit = { source: named(tag, offset).srclang, variants: [] };
    else if (name === 'tuv' && parent === 'tu' && unit) {
      const attribute = named(tag, offset);
      variant = { language: languageTag(attribute['xml:lang'] ?? attribute.lang), text: null };
      unit.variants.push(variant);
    } else if (name === 'seg' && parent === 'tuv' && variant) {
      if (variant.text !== null) fail(offset);
      segment = '';
    } else if (name === 'tu' || name === 'tuv' || name === 'seg') fail(offset); // Its text would be lost unsaid.
  };
  const close = (name) => {
    if (hidden > stack.length) hidden = 0;
    if (name === 'seg' && segment !== null && stack[stack.length - 1] === 'tuv') {
      variant.text = segment;
      segment = null;
    } else if (name === 'tuv' && segment === null) variant = null;
    else if (name === 'tu' && unit && segment === null) { pairs(unit, headerLanguage, entries, skip); unit = null; }
  };
  while (at < source.length) {
    if (source[at] !== '<') {
      const next = source.indexOf('<', at), end = next < 0 ? source.length : next;
      if (segment !== null) { if (!hidden) segment += decode(source.slice(at, end), at); }
      else if (!stack.length && source.slice(at, end).trim()) fail(at);
      at = end;
      continue;
    }
    const next = source[at + 1];
    if (next === '/') {
      const end = source.indexOf('>', at), name = source.slice(at + 2, end).trimEnd();
      if (end < 0 || stack.pop() !== name) fail(at);
      close(name);
      at = end + 1;
    } else if (next === '?' || source.startsWith('<!--', at)) {
      const [skipTo, mark] = next === '?' ? [at + 2, '?>'] : [at + 4, '-->'];
      const end = source.indexOf(mark, skipTo);
      if (end < 0) fail(at);
      at = end + mark.length;
    } else if (source.startsWith('<![CDATA[', at)) {
      const end = source.indexOf(']]>', at);
      if (end < 0 || !stack.length) fail(at);
      if (segment !== null && !hidden) segment += lines(source.slice(at + 9, end));
      at = end + 3;
    } else if (next === '!') {
      DOCTYPE.lastIndex = at;
      if (stack.length || rooted || !DOCTYPE.test(source)) reject('unsupported_input', { line: source.slice(0, at).split('\n').length });
      at = DOCTYPE.lastIndex;
    } else {
      if (stack.length > 200) fail(at);
      const tag = tagAt(at);
      open(tag, at);
      if (tag.empty) close(tag.name); else stack.push(tag.name);
      at += tag.length;
    }
  }
  if (stack.length || !rooted) fail(source.length);
  return { resource: 'memory', entries };
}

function pairs({ source: named, variants }, headerLanguage, entries, skip) {
  const wanted = named?.trim() || headerLanguage?.trim() || '*all*';
  let source = variants[0];
  if (wanted.toLowerCase() !== '*all*') {
    const tag = languageTag(wanted), within = (a, b) => !a.toLowerCase().startsWith('x-') && b.toLowerCase().startsWith(`${a.toLowerCase()}-`);
    const known = tag ? variants.filter(({ language }) => language) : [];
    const near = known.filter(({ language }) => within(language, tag) || within(tag, language));
    source = known.find(({ language }) => sameLanguage(language, tag)) ?? (near.length === 1 ? near[0] : undefined);
    if (!source && variants.length) { skip('languages'); return; }
  }
  const targets = variants.filter((variant) => variant !== source);
  if (!targets.length) { skip('incomplete'); return; }
  for (const target of targets) {
    if (!source.language || !target.language || sameLanguage(source.language, target.language)) skip('languages');
    else if (blank(source.text ?? '') || blank(target.text ?? '')) skip('incomplete');
    else if (!fits(source.text) || !fits(target.text)) skip('unsupported');
    else entries.push({ sourceLanguage: source.language, targetLanguage: target.language, sourceText: source.text, targetText: target.text });
  }
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
function write({ entries }, skip) {
  const kept = entries.filter(({ sourceText, targetText }) => {
    const plain = !ILLEGAL.test(sourceText) && !ILLEGAL.test(targetText);
    if (!plain) skip('unsupported');
    return plain;
  });
  const first = kept[0]?.sourceLanguage;
  const common = first && kept.every(({ sourceLanguage }) => sameLanguage(sourceLanguage, first)) ? first : '*all*';
  const variant = (language, text) => `      <tuv xml:lang="${language}"><seg>${escape(text)}</seg></tuv>`;
  const content = ['<?xml version="1.0" encoding="UTF-8"?>', '<tmx version="1.4">',
    `  <header creationtool="format-plugin-tmx" creationtoolversion="1" segtype="block" o-tmf="none" adminlang="en" srclang="${common}" datatype="plaintext"/>`,
    '  <body>',
    ...kept.flatMap((entry) => [`    <tu srclang="${entry.sourceLanguage}">`, variant(entry.sourceLanguage, entry.sourceText),
      variant(entry.targetLanguage, entry.targetText), '    </tu>']),
    '  </body>', '</tmx>', ''].join('\n');
  return { filename: 'memory.tmx', mediaType: 'application/x-tmx+xml', content };
}
export default terminologyPlugin({ read, write });

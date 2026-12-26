// Excel: every cell of a visible sheet that holds a text of its own is one unit. A translated cell gets
// its text inside the sheet, so another cell that shared the old one keeps it. A text in that place is
// never read as a formula. Numbers, formulas, hidden sheets, rows and columns are never units.
import { codesOf, compose } from './codes.js';
import { links, openPackage, records, xmlPart } from './package.js';
import { changesOf, groupsOf, prefixOf, splice } from './pieces.js';
import { attribute, escapeText, legalText, scan, toBytes } from './xml.js';
import { replace } from './zip.js';
import { plugin, textOf } from './host.js';
import { refuse } from './refusal.js';

const MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SPACES = {
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main': 'x',
  'http://purl.oclc.org/ooxml/spreadsheetml/main': 'x',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
};
const MAX_UNITS = 4096, MAX_CELL = 32767, LAST_ROW = 1048576, LAST_COLUMN = 16384;
const on = (value) => value === '1' || value === 'true';
const number = (value) => (/^\d{1,7}$/.test(value ?? '') ? Number(value) : refuse());

const column = (letters) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
function place(ref) {
  const [, letters, row] = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/.exec(ref) ?? refuse();
  if (column(letters) > LAST_COLUMN || Number(row) > LAST_ROW) refuse();
  return { x: column(letters), y: Number(row) };
}
function area(ref) {
  const [from, to = from] = (ref ?? refuse()).split(':').map(place);
  return { x0: from.x, x1: to.x, y0: from.y, y1: to.y };
}
const inside = (areas, { x, y }) => areas.some((one) => x >= one.x0 && x <= one.x1 && y >= one.y0 && y <= one.y1);
const nameOf = (x) => { let out = ''; for (; x > 0; x = Math.floor((x - 1) / 26)) out = String.fromCharCode(65 + ((x - 1) % 26)) + out; return out; };

// A cell writes a character XML has no place for as _x0007_, and an underscore that looks like one as _x005F_.
const plain = (text) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (whole, hex) => {
  const point = parseInt(hex, 16);
  return point >= 0xD800 && point <= 0xDFFF ? whole : String.fromCharCode(point);
});
const coded = (text) => text
  // The sign after it may become an underscore below.
  // eslint-disable-next-line no-control-regex
  .replace(/_(?=x[0-9A-Fa-f]{4}[_\0-\x08\x0B-\x1F\uFFFE\uFFFF])/g, '_x005F_')
  // eslint-disable-next-line no-control-regex
  .replace(/[\0-\x08\x0B-\x1F\uFFFE\uFFFF]/g, (sign) => `_x${sign.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);
const render = (text, tag) => `<${tag} xml:space="preserve">${escapeText(coded(text))}</${tag}>`;

/** Collects the texts of an `si` or `is`: its own `t`, or one per formatted run. Reading aids do not count. */
function collector(source) {
  let pieces = null, style = '', aids = 0, run = null, guides = [];
  return {
    begin() { pieces = []; style = ''; aids = 0; run = null; guides = []; },
    enter(element) {
      element.text = '';
      if (element.name === 'x:rPh') aids++;
      if (element.name === 'x:r') { style = ''; run = element; Object.assign(run, { format: '', properties: [] }); } else if (run?.inFormat) {
        run.properties.push(`${element.name === 'x:vertAlign' ? attribute(element, 'val') : element.name.slice(2)} ${element.raw}`);
      } else if (run && element.name === 'x:rPr') run.inFormat = true;
      return element.name === 'x:t' && !aids;
    },
    leave(element) {
      if (element.name === 'x:rPh' || element.name === 'x:phoneticPr') guides.push(element);
      if (element.name === 'x:rPh') aids--;
      else if (element.name === 'x:r') run = null;
      else if (element.name === 'x:rPr') {
        style = source.slice(element.inner, element.close).trim();
        if (run) { run.format = source.slice(element.start, element.end); run.inFormat = false; }
      }
      else if (element.name === 'x:t' && !aids && element.text)
        pieces.push({ text: plain(element.text), sign: false, style, start: element.start, end: element.end, tag: element.tag, run });
    },
    end: () => ({ pieces, guides }),
  };
}

/** The codes of a cell with words in more than one formatting. */
const codesIn = (pieces, source) => (pieces.every(({ run }) => run) ? codesOf(pieces.map(({ text, style, tag, run }) => ({ text, style, tag,
  properties: run.properties, format: run.format, open: source.slice(run.start, run.inner), close: `</${run.tag}>` }))) : undefined);

/** What the workbook generates or looks up by name: changing the text there would break it. */
function fixed(archive, sheet) {
  const areas = [];
  for (const { type, name } of links(archive, sheet)) {
    if (type === 'table') {
      const table = records(archive, name)[0], whole = area(attribute(table, 'ref'));
      const heads = number(attribute(table, 'headerRowCount') ?? '1'), totals = number(attribute(table, 'totalsRowCount') ?? '0');
      if (heads) areas.push({ ...whole, y1: whole.y0 + heads - 1 });
      if (totals) areas.push({ ...whole, y0: whole.y1 - totals + 1 });
    } else if (type === 'pivotTable') areas.push(area(attribute(records(archive, name).find((entry) => /:location$/.test(entry.name)) ?? refuse(), 'ref')));
  }
  return areas;
}

/**
 * Where the next cell with a text begins. Most cells of a large sheet hold numbers, and reading each one
 * takes too long, so they are passed over. A sheet written in an unusual way is read cell by cell.
 */
const ODD = ['<!', ':sheetData', "='", '<c>', 't =', '</row ', '</row\n', '</row\r', '</row\t', ...['\n', '\r', '\t'].flatMap((space) => [`${space}t=`, `<c${space}`])];
function finder(source) {
  // Native searches only: a pattern tried at each of ten million characters is what takes the time.
  if (ODD.some((odd) => source.includes(odd)) || !source.includes('</sheetData>')) return undefined;
  const marks = [' t="s"', ' t="str"', ' t="inlineStr"'].map((mark) => ({ mark, at: -1, hit: -1 }));
  const after = (at) => Math.min(...marks.map((one) => {
    while (one.at < at) {
      const found = source.indexOf(one.mark, Math.max(at, one.hit + 1));
      one.hit = found;
      // The mark may stand in a text; then the last tag before it is not a cell.
      const tag = found < 0 ? Infinity : source.lastIndexOf('<', found);
      if (tag === Infinity || source.startsWith('<c ', tag)) one.at = tag;
    }
    return one.at;
  }));
  return {
    cell: (at) => Math.min(after(at), source.indexOf('</row>', at)),
    row: (at) => { const next = after(at); return next === Infinity ? source.indexOf('</sheetData>', at) : Math.max(at, source.lastIndexOf('<row', next)); },
  };
}
const hasFormula = (source) => (source.includes(':sheetData') ? /<\w+:f[\s/>]/.test(source) : ['<f>', '<f ', '<f/'].some((tag) => source.includes(tag)));

function readSheet(archive, name, id, visible, slow = false) {
  const source = xmlPart(archive, name), jump = slow ? undefined : finder(source),  areas = fixed(archive, name), hidden = [], cells = [], seen = new Set();
  const texts = collector(source);
  let row = 0, x = 0, skipped = false, cell = null, unplaced = false, formulas = hasFormula(source);
  scan(source, SPACES, {
    enter(element, parent) {
      const { name: kind } = element;
      element.text = '';
      if (!parent) { if (kind !== 'x:worksheet') refuse(); return false; }
      if (cell) {
        if (kind === 'x:is' && parent === cell.element) { cell.is = element; texts.begin(); return false; }
        if (cell.is && !cell.is.end) return texts.enter(element);
        if (kind !== 'x:v') cell.other = true;
        return kind === 'x:v';
      }
      if (kind === 'x:col' && parent.name === 'x:cols' && on(attribute(element, 'hidden')))
        hidden.push({ x0: number(attribute(element, 'min')), x1: number(attribute(element, 'max')), y0: 1, y1: LAST_ROW });
      else if (kind === 'x:sheetData') return jump?.row(element.inner);
      else if (kind === 'x:row' && parent.name === 'x:sheetData') {
        unplaced ||= attribute(element, 'r') === undefined;
        const next = number(attribute(element, 'r') ?? String(row + 1));
        if (next <= row || next > LAST_ROW) refuse();
        row = next;
        x = 0;
        skipped = on(attribute(element, 'hidden'));
        return jump?.cell(element.inner);
      } else if (kind === 'x:c' && parent.name === 'x:row') {
        unplaced ||= attribute(element, 'r') === undefined;
        const ref = attribute(element, 'r') ?? `${nameOf(x + 1)}${row}`, at = place(ref);
        if (at.y !== row || at.x <= x) refuse();
        x = at.x;
        cell = { element, ref, at, type: attribute(element, 't') ?? 'n', hidden: skipped };
      }
      return false;
    },
    text(value, element) { element.text += value; },
    leave(element) {
      if (!cell) return element.name === 'x:row' ? jump?.row(element.end) : undefined;
      if (element !== cell.element) {
        if (cell.is && !cell.is.end) texts.leave(element);
        else if (element.name === 'x:v') cell.value = element.text;
        return undefined;
      }
      const { type, ref, at } = cell, own = type === 's' || type === 'str' || type === 'inlineStr';
      if (visible && own && !cell.other && !cell.hidden && !inside(hidden, at)) {
        if (seen.has(ref)) refuse();
        seen.add(ref);
        const entry = { id: `s${id}.${ref}`, part: name, source, start: element.start, inner: element.inner, close: element.close, end: element.end,
          empty: element.empty, tag: element.tag, raw: element.raw, fixed: inside(areas, at) };
        if (type === 's' && cell.value) cells.push({ ...entry, index: number(cell.value) });
        else if (type === 'inlineStr' && cell.is) cells.push({ ...entry, ...texts.end(), body: { source, from: cell.is.inner, to: cell.is.close } });
        else if (type === 'str' && cell.value) cells.push({ ...entry, pieces: [{ text: plain(cell.value), sign: false, style: '', start: 0, end: 0, tag: `${prefixOf(element.tag)}t` }] });
        if (cells.length > MAX_UNITS) refuse('resource_limit');
      }
      cell = null;
      return jump?.cell(element.end);
    },
  });
  // A cell without a place of its own follows the one before it, so none may be passed over.
  return unplaced && jump ? readSheet(archive, name, id, visible, true) : { cells, formulas };
}

/** Only the texts some cell asks for are kept, so a large table costs no memory. */
function sharedTexts(archive, name, wanted) {
  const source = xmlPart(archive, name), found = new Map(), texts = collector(source), plainly = !['<!', 'si/>', 'si />'].some((odd) => source.includes(odd));
  let index = -1, item = null;
  scan(source, SPACES, {
    enter(element, parent) {
      element.text = '';
      if (item) return texts.enter(element);
      if (element.name !== 'x:si' || parent?.name !== 'x:sst') return false;
      if (!wanted.has(++index)) return plainly ? source.indexOf(`</${element.tag}>`, element.inner) : false;
      item = element;
      texts.begin();
      return false;
    },
    text(value, element) { element.text += value; },
    leave(element) {
      if (!item) return;
      if (element !== item) { texts.leave(element); return; }
      found.set(index, { ...texts.end(), body: { source, from: element.inner, to: element.close } });
      item = null;
    },
  });
  return found;
}

function read(bytes) {
  const { archive, name, signed } = openPackage(bytes, `${MEDIA_TYPE}.main+xml`);
  const book = xmlPart(archive, name), parts = links(archive, name), sheets = [];
  let calculation = null, anchor = null;
  scan(book, SPACES, {
    enter(element, parent) {
      if (!parent && element.name !== 'x:workbook') refuse();
      if (element.name === 'x:sheet' && parent.name === 'x:sheets') sheets.push({ id: number(attribute(element, 'sheetId')),
        hidden: (attribute(element, 'state') ?? 'visible') !== 'visible', part: parts.find(({ id }) => id === attribute(element, 'r:id')) ?? refuse() });
      if (element.name === 'x:calcPr') calculation = element;
      return false;
    },
    leave(element, parent) {
      if (parent?.name === 'x:workbook' && /^x:(?:sheets|functionGroups|externalReferences|definedNames)$/.test(element.name)) anchor = element;
    },
    text() {},
  });
  if (new Set(sheets.map(({ id }) => id)).size !== sheets.length || new Set(sheets.map(({ part }) => part.name)).size !== sheets.length) refuse();
  const cells = [];
  let formulas = false;
  for (const sheet of sheets) {
    if (sheet.part.type !== 'worksheet') continue;
    const found = readSheet(archive, sheet.part.name, sheet.id, !sheet.hidden);
    formulas ||= found.formulas;
    cells.push(...found.cells);
    if (cells.length > MAX_UNITS) refuse('resource_limit');
  }
  const wanted = new Set(cells.filter((cell) => cell.index !== undefined).map((cell) => cell.index));
  const table = parts.find(({ type }) => type === 'sharedStrings');
  const shared = wanted.size ? sharedTexts(archive, table?.name ?? refuse(), wanted) : new Map();
  const units = [];
  for (const cell of cells) {
    const { pieces, guides, body } = cell.index === undefined ? cell : shared.get(cell.index) ?? refuse();
    const text = pieces.map((piece) => piece.text).join('');
    if (!/\S/.test(text)) continue;
    const locked = signed || cell.fixed, codes = locked || !body ? undefined : codesIn(pieces, body.source);
    units.push({ id: cell.id, text, locked, groups: groupsOf(pieces), guides, cell, body, ...(codes && { codes, markup: codes.markup, shown: textOf(codes.markup) }) });
  }
  return { archive, name, book, calculation, anchor, formulas, units };
}

/** A formula may repeat a translated text, so Excel works them all out again when it opens the file. */
function recalculated({ book, calculation, anchor }) {
  if (calculation) {
    const head = book.slice(calculation.start, calculation.inner), old = /\sfullCalcOnLoad\s*=\s*(?:"[^"]*"|'[^']*')/;
    const next = (old.test(head) ? head.replace(old, '') : head).replace(/\s*(\/?>)$/, ' fullCalcOnLoad="1"$1');
    return splice(book, [{ start: calculation.start, end: calculation.inner, text: next }]);
  }
  return splice(book, [{ start: anchor.end, end: anchor.end, text: `<${prefixOf(anchor.tag)}calcPr fullCalcOnLoad="1"/>` }]);
}

function write(document, edits) {
  const sheets = new Map();
  for (const edit of edits) {
    const { unit, text, markup, item } = edit, { cell, guides, body } = unit, prefix = prefixOf(cell.tag);
    const words = markup ? markup.map((token) => (token.kind === 'text' ? token.text : '')).join('') : text;
    // A formatting around nothing leaves no text to write.
    if (markup && !words) refuse('unsupported_input', { item });
    if (words.length > MAX_CELL) refuse('resource_limit', { item });
    if (!legalText(text.replace(/[\0-\x1F\uFFFE\uFFFF]/g, ''))) refuse('invalid_input', { item });
    const inOwn = (next, tag) => render(next, `${prefix}${tag.slice(prefixOf(tag).length)}`), changes = markup ? [] : changesOf(edit, inOwn);
    // How the old text is read aloud says nothing about the new one.
    for (const { start, end } of guides ?? []) changes.push({ start, end, text: '' });
    const inner = markup ? compose(unit.codes, markup, inOwn) ?? refuse('unsupported_input', { item }) : body ? splice(body.source, changes, body.from, body.to) : changes.map((change) => change.text).join('');
    // The shared table may use names the sheet does not know; then its formatting cannot move there.
    for (const [, name] of inner.matchAll(/<\/?([^\s/>]+)/g)) if (prefixOf(name) !== prefix) refuse('unsupported_input', { item });
    const head = `<${cell.tag}${cell.raw.replace(/(\st\s*=\s*)(?:"[^"]*"|'[^']*')/, '$1"inlineStr"')}>`;
    const known = sheets.get(cell.part) ?? { source: cell.source, changes: [] };
    known.changes.push({ start: cell.start, end: cell.end, text: `${head}<${prefix}is>${inner}</${prefix}is></${cell.tag}>` });
    sheets.set(cell.part, known);
  }
  const parts = new Map([...sheets].map(([name, { source, changes }]) => [name, toBytes(splice(source, changes))]));
  if (document.formulas) parts.set(document.name, toBytes(recalculated(document)));
  return replace(document.archive, parts);
}

export default plugin({ mediaType: MEDIA_TYPE, read, write });

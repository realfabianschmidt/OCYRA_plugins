// Word: every paragraph of the body, in a table cell or not, is one unit. Only its own characters are
// ever written. What a paragraph cannot say in plain text (a picture, a note mark, a field or a tracked
// change between its words) locks it: it is shown and stays as it is.
import { openPackage, xmlPart } from './package.js';
import { changesOf, groupsOf, prefixOf, splice } from './pieces.js';
import { attribute, escapeText, legalText, scan, toBytes } from './xml.js';
import { replace } from './zip.js';
import { plugin } from './host.js';
import { refuse } from './refusal.js';

const MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SPACES = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing': 'wp',
};
const set = (names) => new Set(names.split(' ').map((name) => `w:${name}`));
const BLOCKS = set('tbl tr tc sdt sdtContent customXml');
const INLINE = set('hyperlink smartTag customXml dir bdo sdt sdtContent');
/** Text may not leave or enter one of these. */
const HOLDS = set('hyperlink dir bdo sdt');
const TRACKED = set('ins moveTo'), GONE = set('del moveFrom');
/** Where something begins or ends that lies around words. */
const RANGES = { 'w:bookmarkStart': 1, 'w:bookmarkEnd': -1, 'w:commentRangeStart': 1, 'w:commentRangeEnd': -1, 'w:permStart': 1, 'w:permEnd': -1 };
/** Marks without a width: they stay where they stand. */
const NEUTRAL = set('proofErr moveFromRangeStart '
  + 'moveFromRangeEnd moveToRangeStart moveToRangeEnd customXmlInsRangeStart customXmlInsRangeEnd customXmlDelRangeStart '
  + 'customXmlDelRangeEnd customXmlMoveFromRangeStart customXmlMoveFromRangeEnd customXmlMoveToRangeStart customXmlMoveToRangeEnd '
  + 'lastRenderedPageBreak commentReference delText delInstrText');
const CHARACTERS = { 'w:tab': '\t', 'w:br': '\n', 'w:cr': '\n', 'w:noBreakHyphen': '\u2011', 'w:softHyphen': '\u00AD' };

/** What only steers the spelling check, or how the text looked before a tracked change. */
const SILENT = set('lang noProof rPrChange');
const off = (value) => value === '0' || value === 'false' || value === 'off';

function paragraph(id, all, locked) {
  // Where nothing lies between a beginning and an end, as Word marks the last edit, nothing is parted.
  const pieces = [];
  for (const piece of all) if (piece.range === -1 && pieces.at(-1)?.range === 1) pieces.pop(); else pieces.push(piece);
  // What a mark parts, and whether a bookmark or a comment lies around it.
  let part = 0, depth = 0;
  for (const piece of pieces) {
    if (piece.text === undefined) { part++; depth = Math.max(depth + (piece.range ?? 0), 0); } else Object.assign(piece, { part, ranged: depth > 0 });
  }
  const words = pieces.filter((piece) => piece.text !== undefined && piece.text !== '');
  const text = words.map((piece) => piece.text).join('');
  if (!/[^\s\u00AD]/.test(text)) return undefined;
  const speaks = (piece) => piece.text !== undefined && /\S/.test(piece.text);
  const first = pieces.findIndex(speaks), last = pieces.findLastIndex(speaks);
  if (pieces.some((piece, i) => piece.object && i > first && i < last)
    || words.some((piece) => piece.hold !== words[0].hold)) locked = true;
  // A bookmark around some of the words only: another place of the document may repeat just those.
  const names = [], ends = new Map(pieces.flatMap((piece, i) => (piece.closes === undefined ? [] : [[piece.closes, i]])));
  pieces.forEach((piece, i) => {
    const until = ends.get(piece.closing) ?? pieces.length;
    if (piece.name !== undefined && first < until && last > i && (first < i || last > until)) names.push(piece.name);
  });
  return { id, text, locked, names, groups: groupsOf(words) };
}

function read(bytes) {
  const { archive, name, signed } = openPackage(bytes, `${MEDIA_TYPE}.main+xml`);
  const source = xmlPart(archive, name), units = [];
  let count = 0, open = null, run = null, fields = 0, instructions = '';
  const object = (element) => { const piece = { object: true }; element.object = piece; open.pieces.push(piece); return 'object'; };

  /** What an element is, seen from its parent. */
  const place = (element, parent) => {
    const { name: kind } = element, within = parent?.role;
    switch (within) {
      case undefined: return kind === 'w:document' ? 'document' : refuse();
      case 'document': return kind === 'w:body' ? 'blocks' : 'skip';
      case 'blocks':
        if (kind === 'w:p') {
          open = { id: `p${++count}`, pieces: [], locked: signed || parent.bound || fields > 0 };
          return 'paragraph';
        }
        if (kind === 'w:sdtPr') return 'control';
        return BLOCKS.has(kind) ? 'blocks' : 'skip';
      case 'control':
        // Word fills a bound control again from its own data, over any translation.
        if (kind.endsWith(':dataBinding')) { if (open) open.locked = true; else element.control.bound = true; }
        return 'control';
      case 'paragraph':
        if (kind === 'w:r') { run = { style: '', hidden: false, silent: [] }; return 'run'; }
        if (kind === 'w:pPr') return 'format';
        if (kind === 'w:sdtPr') return 'control';
        if (kind === 'w:fldSimple') instructions += ` ${attribute(element, 'w:instr') ?? ''} `;
        if (kind === 'w:fldSimple' || TRACKED.has(kind)) { open.locked = true; return 'paragraph'; }
        if (GONE.has(kind)) { open.locked = true; return 'skip'; }
        if (INLINE.has(kind)) return 'paragraph';
        if (Object.hasOwn(RANGES, kind)) {
          const key = attribute(element, 'w:id');
          open.pieces.push({ range: RANGES[kind], ...(kind === 'w:bookmarkStart' && { name: attribute(element, 'w:name') ?? '', closing: key }),
            ...(kind === 'w:bookmarkEnd' && { closes: key }) });
          return 'skip';
        }
        return NEUTRAL.has(kind) ? 'skip' : object(element);
      case 'format':
        // A paragraph whose end is deleted belongs to the next one.
        if (GONE.has(kind)) open.locked = true;
        return 'format';
      case 'style':
        // Only what holds now: a tracked change repeats the old formatting inside it.
        if (kind === 'w:vanish' && !off(attribute(element, 'w:val'))) run.hidden = true;
        if (SILENT.has(kind)) run.silent.push(element);
        return 'skip';
      case 'run': {
        if (kind === 'w:rPr') return 'style';
        if (kind === 'w:t') return 'text';
        if (kind === 'w:instrText') return 'instruction';
        if (kind === 'w:fldChar') {
          const step = attribute(element, 'w:fldCharType');
          if (step === 'begin') fields++;
          else if (step === 'end') { if (--fields < 0) refuse(); }
          open.locked = true;
          return 'skip';
        }
        if (NEUTRAL.has(kind)) return 'skip';
        const breaks = kind === 'w:br' ? attribute(element, 'w:type') ?? 'textWrapping' : 'textWrapping';
        return Object.hasOwn(CHARACTERS, kind) && breaks === 'textWrapping' ? 'sign' : object(element);
      }
      case 'object':
        element.object = parent.object;
        // A floating picture hangs beside the text, wherever its mark stands.
        if (parent.object.object && kind === 'wp:anchor') parent.object.object = false;
        return kind === 'wp:anchor' || kind === 'wp:inline' ? 'skip' : 'object';
      default: return 'skip';
    }
  };
  const add = (element, text, sign) => {
    if (!run.hidden) open.pieces.push({ text, sign, style: run.style, hold: element.hold, start: element.start, end: element.end, tag: element.tag });
  };
  scan(source, SPACES, {
    enter(element, parent) {
      element.control = parent?.name === 'w:sdt' ? parent : parent?.control;
      element.hold = HOLDS.has(element.name) ? element.start : parent?.hold;
      element.bound = parent?.bound;
      element.role = place(element, parent);
      element.text = '';
      return element.role === 'text' || element.role === 'instruction';
    },
    text(value, element) { element.text += value; },
    leave(element) {
      const { role } = element;
      if (role === 'style') {
        const silent = run.silent.map(({ start, end }) => ({ start, end, text: '' }));
        run.style = splice(source, silent, element.inner, element.close).replace(/\s(?:[^\s/>:=]+:)?hint="[^"]*"/g, '');
      } else if (role === 'instruction') {
        instructions += element.text;
      } else if (role === 'text') {
        const kept = attribute(element, 'xml:space') === 'preserve' ? element.text : element.text.replace(/^[ \t\n]+|[ \t\n]+$/g, '');
        add(element, kept.replace(/[\t\n\r]/g, ' '), false);
      } else if (role === 'sign') add(element, CHARACTERS[element.name], true);
      else if (role === 'paragraph' && element.name === 'w:p') {
        const unit = paragraph(open.id, open.pieces, open.locked);
        if (unit) units.push(unit);
        open = null;
      }
    },
  });
  const named = new Set(instructions.split(/[\s"]+/));
  for (const unit of units) unit.locked ||= unit.names.some((name) => named.has(name));
  return { archive, name, source, units };
}

/** Plain text as Word writes it: breaks, tabs and hyphens are elements of their own. */
function render(text, tag) {
  const prefix = prefixOf(tag);
  return text.split(/(\r\n?|[\n\t\u2011\u00AD])/).map((part) => {
    if (part === '') return '';
    const sign = part[0] === '\r' ? 'br' : { '\n': 'br', '\t': 'tab', '\u2011': 'noBreakHyphen', '\u00AD': 'softHyphen' }[part];
    return sign ? `<${prefix}${sign}/>` : `<${prefix}t xml:space="preserve">${escapeText(part)}</${prefix}t>`;
  }).join('');
}

function write({ archive, name, source }, edits) {
  const changes = edits.flatMap((edit) => {
    if (!legalText(edit.text)) refuse('invalid_input', { item: edit.item });
    return changesOf(edit, render);
  });
  return replace(archive, new Map([[name, toBytes(splice(source, changes))]]));
}

export default plugin({ mediaType: MEDIA_TYPE, read, write });

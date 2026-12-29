// Word: every paragraph of the body, in a table cell or not, is one unit. Only its own characters are
// ever written. What plain text cannot say (a formatting, a link, a picture, a note mark or a field between
// its words) stands in it as a code. A tracked change locks a paragraph: it is shown and stays as it is.
import { balanced, codesOf, compose } from './codes.js';
import { openPackage, xmlPart } from './package.js';
import { changesOf, groupsOf, prefixOf, splice } from './pieces.js';
import { attribute, escapeText, legalText, scan, toBytes } from './xml.js';
import { replace } from './zip.js';
import { plugin, textOf } from './host.js';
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

/** What a thing between the words is called. */
const THINGS = { 'w:commentRangeStart': 'comment', 'w:commentRangeEnd': '/comment', 'w:bookmarkStart': 'bookmark', 'w:bookmarkEnd': '/bookmark',
  'w:drawing': 'image', 'w:pict': 'image', 'w:object': 'object', 'w:footnoteReference': 'footnote', 'w:endnoteReference': 'endnote', 'w:sym': 'symbol',
  'w:commentReference': 'comment/', 'w:br': 'break' };
/** Containers a paragraph is not written anew with. */
const FIRM = set('smartTag customXml dir bdo sdt ins moveTo del moveFrom');

/** A field whose words are the document's own: a code would hide them. */
const LINKS = /(?:^|\s)HYPERLINK\b/i;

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

/** What the reader noted down in a paragraph, as text the codes can be made of. */
function flowOf(source, notes) {
  const sideOf = ({ name, raw, scope }) => {
    const key = Object.hasOwn(RANGES, name) && `${name.replace(/(?:Start|End)$/, '')} ${attribute({ raw, scope }, 'w:id')}`;
    return key ? { key, [RANGES[name] > 0 ? 'opens' : 'closes']: key } : {};
  };
  const whole = ({ element, run }) => {
    const raw = source.slice(element.start, element.end);
    return run ? `${source.slice(run.element.start, run.element.inner)}${run.format}${raw}</${run.element.tag}>` : raw;
  };
  return notes.map((note) => {
    if (note.text !== undefined) return { text: note.text, style: note.run.style, properties: note.run.properties, format: note.run.format, tag: note.tag,
      open: source.slice(note.run.element.start, note.run.element.inner), close: `</${note.run.element.tag}>` };
    if (note.link) return { link: source.slice(note.link.start, note.link.inner) };
    if (note.shut) return { shut: source.slice(note.shut.close, note.shut.end), whole: source.slice(note.shut.start, note.shut.end) };
    if (note.field) return { parts: note.field.map(whole), label: 'field', torn: !balanced(note.field.map(({ element }) => sideOf(element))) };
    const { name } = note.element;
    return { parts: [whole(note)], label: note.hidden ? 'hidden' : THINGS[name] ?? 'object', ...sideOf(note.element),
      ...(name === 'w:commentReference' && { signs: `w:commentRange ${attribute(note.element, 'w:id')}` }), ...(name === 'w:bookmarkStart' && { name: attribute(note.element, 'w:name') }) };
  });
}

function read(bytes) {
  const { archive, name, signed } = openPackage(bytes, `${MEDIA_TYPE}.main+xml`), source = xmlPart(archive, name);
  return { archive, name, source, signed, units: paragraphs(source, signed) };
}

function paragraphs(source, signed) {
  const units = [];
  let count = 0, open = null, run = null, fields = 0, instructions = '';
  /** Notes what stands next in the paragraph. All of a field is one thing. */
  const note = (what) => {
    // A range or a link hidden in a field cannot be told from outside.
    if (open.mute) { if (what.link || Object.hasOwn(RANGES, what.element?.name ?? '')) open.firm = true; return; }
    if (open.field) { if (what.element) open.field.push(what); else open.firm = true; } else open.notes.push(what);
  };
  const object = (element) => { const piece = { object: true }; element.object = piece; open.pieces.push(piece); return 'object'; };

  /** What an element is, seen from its parent. */
  const place = (element, parent) => {
    const { name: kind } = element, within = parent?.role;
    switch (within) {
      case undefined: return kind === 'w:document' ? 'document' : refuse();
      case 'document': return kind === 'w:body' ? 'blocks' : 'skip';
      case 'blocks':
        if (kind === 'w:p') {
          open = { id: `p${++count}`, element, pieces: [], notes: [], runs: new Set(), locked: signed || parent.bound || fields > 0 };
          open.firm = open.locked;
          return 'paragraph';
        }
        if (kind === 'w:sdtPr') return 'control';
        return BLOCKS.has(kind) ? 'blocks' : 'skip';
      case 'control':
        // Word fills a bound control again from its own data, over any translation.
        if (kind.endsWith(':dataBinding')) { if (open) open.locked = open.firm = true; else element.control.bound = true; }
        return 'control';
      case 'paragraph':
        if (kind === 'w:r') { run = { element, style: '', format: '', properties: [], hidden: false, silent: [], children: [] }; return 'run'; }
        if (kind === 'w:pPr') { open.head = element; return 'format'; }
        if (kind === 'w:sdtPr') return 'control';
        if (FIRM.has(kind)) open.firm = true;
        if (kind === 'w:hyperlink') { if (element.within) open.firm = true; note({ link: element }); }
        if (kind === 'w:fldSimple') {
          const command = attribute(element, 'w:instr') ?? '';
          instructions += ` ${command} `;
          if (LINKS.test(command)) open.firm = true;
          note({ field: [{ element }] });
          open.mute ??= element;
        }
        if (kind === 'w:fldSimple' || TRACKED.has(kind)) { open.locked = true; return 'paragraph'; }
        if (GONE.has(kind)) { open.locked = true; return 'skip'; }
        if (INLINE.has(kind)) return 'paragraph';
        if (kind !== 'w:proofErr') note({ element });
        if (Object.hasOwn(RANGES, kind)) {
          const key = attribute(element, 'w:id');
          open.pieces.push({ range: RANGES[kind], ...(kind === 'w:bookmarkStart' && { name: attribute(element, 'w:name') ?? '', closing: key }),
            ...(kind === 'w:bookmarkEnd' && { closes: key }) });
          return 'skip';
        }
        return NEUTRAL.has(kind) ? 'skip' : object(element);
      case 'format':
        // A paragraph whose end is deleted belongs to the next one.
        if (GONE.has(kind)) open.locked = open.firm = true;
        return 'format';
      case 'style':
        run.sheet = parent;
        run.children.push(element);
        // Only what holds now: a tracked change repeats the old formatting inside it.
        if (kind === 'w:vanish' && !off(attribute(element, 'w:val'))) run.hidden = true;
        // Two runs may not share one tracked change, and words that move would.
        if (kind === 'w:rPrChange') open.firm = true;
        if (SILENT.has(kind)) run.silent.push(element);
        else run.properties.push(`${kind === 'w:vertAlign' ? attribute(element, 'w:val') : kind.slice(2)} ${element.raw}`);
        return 'skip';
      case 'run': {
        if (kind === 'w:rPr') { run.sheet = element; return 'style'; }
        if (kind === 'w:t') return 'text';
        if (kind === 'w:instrText') { note({ element, run }); return 'instruction'; }
        if (kind === 'w:fldChar') {
          const step = attribute(element, 'w:fldCharType');
          if (step === 'begin') { if (!fields++ && !open.mute) { open.field = []; open.command = ''; open.fieldIn = element.within; } }
          note({ element, run });
          if (step === 'end') {
            if (--fields < 0) refuse();
            // A field that began in another paragraph, or outside the link it ends in.
            if (!fields && !open.mute) {
              if (!open.field || LINKS.test(open.command) || open.fieldIn !== element.within) open.firm = true;
              else open.notes.push({ field: open.field });
              open.field = null;
            }
          }
          open.locked = true;
          return 'skip';
        }
        const breaks = kind === 'w:br' ? attribute(element, 'w:type') ?? 'textWrapping' : 'textWrapping';
        // A break that also clears a picture is more than a character.
        const clears = kind === 'w:br' && attribute(element, 'w:clear') !== undefined;
        if (Object.hasOwn(CHARACTERS, kind) && breaks === 'textWrapping' && !clears) return 'sign';
        if (kind !== 'w:lastRenderedPageBreak') note({ element, run });
        return NEUTRAL.has(kind) ? 'skip' : object(element);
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
    if (run.hidden || open.field) note({ element, run, hidden: run.hidden });
    else if (text) note({ text, run, tag: element.tag });
    if (!run.hidden && !open.field && !open.mute && !sign && /\S/.test(text)) open.runs.add(run);
    if (!run.hidden) open.pieces.push({ text, sign, style: run.style, hold: element.hold, start: element.start, end: element.end, tag: element.tag });
  };
  scan(source, SPACES, {
    enter(element, parent) {
      element.control = parent?.name === 'w:sdt' ? parent : parent?.control;
      element.hold = HOLDS.has(element.name) ? element.start : parent?.hold;
      element.bound = parent?.bound;
      element.within = parent?.name === 'w:hyperlink' ? parent : parent?.within;
      element.role = place(element, parent);
      element.text = '';
      return element.role === 'text' || element.role === 'instruction';
    },
    text(value, element) { element.text += value; },
    leave(element) {
      const { role } = element;
      if (role === 'style') {
        const silent = run.silent.map(({ start, end }) => ({ start, end, text: '' }));
        run.format = source.slice(element.start, element.end);
        run.style = splice(source, silent, element.inner, element.close).replace(/\s(?:[^\s/>:=]+:)?hint="[^"]*"/g, '');
      } else if (role === 'instruction') {
        instructions += element.text;
        open.command += element.text;
      } else if (role === 'text') {
        const kept = attribute(element, 'xml:space') === 'preserve' ? element.text : element.text.replace(/^[ \t\n]+|[ \t\n]+$/g, '');
        add(element, kept.replace(/[\t\n\r]/g, ' '), false);
      } else if (role === 'sign') add(element, CHARACTERS[element.name], true);
      else if (role === 'paragraph' && element.name === 'w:hyperlink') note({ shut: element });
      else if (role === 'paragraph' && element === open.mute) open.mute = undefined;
      else if (role === 'paragraph' && element.name === 'w:p') {
        const unit = paragraph(open.id, open.pieces, open.locked), { head } = open;
        const flow = unit && !open.firm && !open.field ? flowOf(source, open.notes) : undefined;
        const codes = flow && !flow.some((event) => event.torn) ? codesOf(flow) : undefined;
        if (codes) Object.assign(unit, { codes: { ...codes, start: head?.end ?? element.inner, end: element.close }, markup: codes.markup, shown: textOf(codes.markup) });
        if (unit) units.push(Object.assign(unit, { runs: open.runs }));
        open = null;
      }
    },
  });
  const named = new Set(instructions.split(/[\s"]+/));
  for (const unit of units) unit.locked ||= unit.names.some((name) => named.has(name));
  return units;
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

/** Which attribute of Word's names the language of this one's letters. */
const EAST = /^(?:zh|ja|ko)(?:-|$)/i, COMPLEX = /^(?:ar|he|fa|ur|yi|ps|sd|ug|dv|ckb|syr|th|lo|km|my|bo|dz|hi|mr|ne|sa|kok|bn|as|or|pa|gu|ta|te|kn|ml|si)(?:-|$)/i;
const nameOf = (language) => (EAST.test(language) ? 'eastAsia' : COMPLEX.test(language) ? 'bidi' : 'val');
/** What Word wants behind the language of a run. Anything of another vocabulary comes later still. */
const LATER = set('eastAsianLayout specVanish oMath rPrChange');

/** The one change that lets a run name the language of its new words. */
function speaking(source, { element, sheet, children }, language) {
  const prefix = prefixOf(element.tag), what = nameOf(language), attributed = `${prefix}${what}="${language}"`;
  const mark = `<${prefix}lang ${attributed}/>`;
  if (!sheet) return { start: element.inner, end: element.inner, text: `<${prefix}rPr>${mark}</${prefix}rPr>` };
  if (sheet.empty) return { start: sheet.start, end: sheet.end, text: `<${sheet.tag}>${mark}</${sheet.tag}>` };
  const own = children.find((child) => child.name === 'w:lang');
  if (!own) {
    const at = children.find((child) => LATER.has(child.name) || !child.name.startsWith('w:'))?.start ?? sheet.close;
    return { start: at, end: at, text: mark };
  }
  const tag = source.slice(own.start, own.inner), old = new RegExp(`(\\s)(?:[^\\s=:]+:)?${what}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
  return { start: own.start, end: own.inner, text: old.test(tag) ? tag.replace(old, `$1${attributed}`) : tag.replace(/\s*\/?>$/, (end) => ` ${attributed}${end.trim()}`) };
}

function write({ archive, name, source, signed }, edits, language) {
  const changes = edits.flatMap((edit) => {
    if (!legalText(edit.text)) refuse('invalid_input', { item: edit.item });
    if (!edit.markup) return changesOf(edit, render);
    const { codes } = edit.unit, text = compose(codes, edit.markup, render);
    return [{ start: codes.start, end: codes.end, text: text ?? refuse('unsupported_input', { item: edit.item }) }];
  });
  const written = splice(source, changes), edited = new Set(edits.map((edit) => edit.unit.id));
  const spoken = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(language) ? paragraphs(written, signed).filter((unit) => edited.has(unit.id))
    .flatMap((unit) => [...unit.runs].map((run) => speaking(written, run, language))) : [];
  return replace(archive, new Map([[name, toBytes(splice(written, spoken))]]));
}

export default plugin({ mediaType: MEDIA_TYPE, read, write });

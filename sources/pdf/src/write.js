// Puts the translation in the place of the old text, in the font Rust sent. The old letters leave the
// page; where they cannot be told apart safely they are covered and stay underneath. This is never a
// redaction. Nothing is shrunk, moved or cut to fit.
import fontkit from '@pdf-lib/fontkit';
import { PDFHexString, PDFName, PDFOperator, PDFString, beginText, closePath, cmyk, endText, fill, lineTo, moveTo, popGraphicsState, pushGraphicsState,
  rgb, setFillingColor, setFontAndSize, setTextMatrix, showText } from 'pdf-lib';
import { at, invert, multiply } from './page.js';
import { contentOf, number, paired, replaceContent, rewritten } from './content.js';
import { lettersOf, placeOf } from './units.js';

const colour = (value) => {
  const [hex, ...inks] = value.split(' ');
  return inks.length ? cmyk(...inks.map((ink) => Math.min(Math.max(Number(ink), 0), 1))) : rgb(...[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255));
};

// Words fill the old lines. A longer text goes on below them; one single line goes on to the right.
// `measure` is only asked for single words and the space: laying out a line takes an interpreter long.
export function wrap(text, rooms, measure) {
  // One old line and the room below it: a heading or a cell stays one line.
  if (rooms.length === 2) return [text.replace(/\s+/g, ' ').trim()];
  const out = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '', used = 0;
    for (const word of paragraph.split(/[ \t]+/).filter(Boolean)) {
      const own = measure(word), longer = used + measure(' ') + own;
      if (line && longer > (rooms[out.length] ?? rooms.at(-1))) { out.push(line); line = word; used = own; }
      else if (line) { line += ' ' + word; used = longer; }
      else { line = word; used = own; }
    }
    out.push(line);
  }
  return out;
}

// Marks that only steer a line are not letters. A joiner shapes the text, so it stays if the font has it.
const visible = (text, font) => text.replace(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF]/g,
  (mark) => (/[\u200C\u200D]/.test(mark) && font.embedder.font.hasGlyphForCodePoint(mark.codePointAt(0)) ? mark : ''));

// A document says the same words again and again, and no letter changes for the word next to it.
const once = (work) => {
  const known = new Map();
  return (text) => { if (!known.has(text)) known.set(text, work(text)); return known.get(text); };
};

// The lines of a new text with the place and the turn of each, in the page as displayed.
function laidOut({ unit, text, font: chosen }, embedded, widths) {
  const lines = wrap(visible(text, embedded[chosen]), [...unit.slots.map((slot) => slot.room), unit.room].map((room) => room + 0.01),
    (word) => widths[chosen](word) * unit.size / 1000);
  const [ox, oy] = placeOf(unit, 0, 0), [ux, uy] = placeOf(unit, 1, 0), [vx, vy] = placeOf(unit, 0, -1);
  const turn = [ux - ox, uy - oy, vx - ox, vy - oy], last = unit.slots.at(-1);
  return lines.map((line, i) => {
    const slot = unit.slots[i] ?? { u: last.u, v: last.v + (i - unit.slots.length + 1) * unit.step };
    return { line, at: [...turn, ...placeOf(unit, slot.u, slot.v)] };
  }).filter(({ line }) => line);
}
// Size and matrix of a line in the space `into` leads to.
function placed(into, { at: from }, size) {
  const m = multiply(into, from), scale = Math.hypot(m[0], m[1]);
  return { size: size * scale, m: [...m.slice(0, 4).map((n) => n / scale), m[4], m[5]] };
}

// Takes the old letters out and writes the new ones there, inside the same tag. Returns the jobs that stay.
function exchange(doc, page, list, lay, encode, nameOf, mark) {
  const { texts } = list[0].unit, bytes = contentOf(page);
  let pairs = null;
  try { pairs = bytes && paired(bytes, texts); } catch { /* A drawing this reader does not know stays whole. */ }
  if (!pairs) return list;
  const letters = lettersOf(list.map((job) => job.unit), texts), gone = new Map(), added = new Map(), left = [];
  list.forEach((job, k) => {
    const own = letters[k], first = own?.[0][0];
    if (!own || own.some(([i]) => !pairs[i].font) || !texts[first].h || !texts[first].size) { left.push(job); return; }
    for (const [i, n] of own) { if (!gone.has(i)) gone.set(i, new Set()); gone.get(i).add(n); }
    const { m } = texts[first];
    const drawn = lay(job).map((line) => {
      const { size, m: matrix } = placed(invert(m), line, job.unit.size);
      return `${nameOf(job.font)} ${number(size)} Tf ${matrix.map(number).join(' ')} Tm ${encode(job.font, line.line)} Tj`;
    });
    if (!added.has(first)) added.set(first, new Map());
    if (drawn.length) added.get(first).set(own[0][1], `/Span ${mark} BDC\n0 Tc 0 Tw 100 Tz 0 Ts\n${drawn.join('\n')}\nEMC`);
  });
  if (gone.size) replaceContent(doc, page, rewritten(bytes, pairs, gone, added));
  return left;
}

export async function draw(doc, jobs, fonts, language, whole) {
  doc.registerFontkit(fontkit);
  const embedded = [];
  for (const [i, font] of fonts.entries()) {
    // The tag is fixed, so the same request gives the same file.
    const tag = 'OVLAY' + String.fromCharCode(65 + i);
    embedded.push(await doc.embedFont(font.bytes, { subset: true, customName: `${tag}+${font.name}` }));
    // fontkit cannot write a subset without any glyph, as for a text the font does not cover at all.
    embedded.at(-1).encodeText(' .');
  }
  const widths = embedded.map((font) => once((word) => font.widthOfTextAtSize(word, 1000)));
  const codes = embedded.map((font) => once((word) => font.encodeText(word).asString()));
  const encode = (chosen, line) => PDFHexString.of(line.split(' ').map(codes[chosen]).join(codes[chosen](' ')));
  const pages = doc.getPages();
  const byPage = new Map();
  for (const job of jobs) byPage.set(job.unit.page, [...(byPage.get(job.unit.page) ?? []), job]);
  const mark = `<</Lang ${PDFString.of(language)}>>`, lay = (job) => laidOut(job, embedded, widths);
  if (whole) doc.catalog.set(PDFName.of('Lang'), PDFString.of(language));
  for (const [index, all] of byPage) {
    const page = pages[index], names = new Map(), covers = [], texts = [];
    const nameOf = (chosen) => {
      if (!names.has(chosen)) names.set(chosen, page.node.newFontDictionary('Overlay', embedded[chosen].ref));
      return names.get(chosen);
    };
    const list = exchange(doc, page, all, lay, encode, nameOf, mark);
    if (!list.length) continue;
    for (const job of list) {
      const { unit, font: chosen } = job, home = invert(unit.view);
      const user = ([x, y]) => at(home, x, y).map((n) => Math.round(n * 1000) / 1000);
      covers.push(setFillingColor(colour(unit.ground)));
      for (const [x0, y0, x1, y1] of unit.covers) {
        const [a, b, c, d] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(user);
        covers.push(moveTo(...a), lineTo(...b), lineTo(...c), lineTo(...d), closePath(), fill());
      }
      texts.push(setFillingColor(colour(unit.colour)), PDFOperator.of('BDC', [PDFName.of('Span'), mark]));
      for (const line of lay(job)) {
        const { size, m } = placed(home, line, unit.size);
        texts.push(beginText(), setFontAndSize(nameOf(chosen), Number(number(size))), setTextMatrix(...m.map((n) => Number(number(n)))),
          showText(encode(chosen, line.line)), endText());
      }
      texts.push(PDFOperator.of('EMC'));
    }
    // Every cover goes first, so none can hide a translation next to it.
    page.pushOperators(pushGraphicsState(), ...covers, ...texts, popGraphicsState());
  }
  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
}

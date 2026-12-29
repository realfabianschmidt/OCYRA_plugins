// Lays the translation over the old text in the font Rust sent. The old text stays in the file
// underneath: this is an overlay, never a redaction. Nothing is shrunk, moved or cut to fit.
import fontkit from '@pdf-lib/fontkit';
import { PDFHexString, beginText, closePath, cmyk, endText, fill, lineTo, moveTo, popGraphicsState, pushGraphicsState,
  rgb, setFillingColor, setFontAndSize, setTextMatrix, showText } from 'pdf-lib';
import { at, invert, multiply } from './page.js';
import { placeOf } from './units.js';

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

export async function draw(doc, jobs, fonts) {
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
  for (const [index, list] of byPage) {
    const page = pages[index], names = new Map(), covers = [], texts = [];
    for (const { unit, text, font: chosen } of list) {
      const font = embedded[chosen], home = invert(unit.view);
      if (!names.has(chosen)) names.set(chosen, page.node.newFontDictionary('Overlay', font.ref));
      const user = ([x, y]) => at(home, x, y).map((n) => Math.round(n * 1000) / 1000);
      covers.push(setFillingColor(colour(unit.ground)));
      for (const [x0, y0, x1, y1] of unit.covers) {
        const [a, b, c, d] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(user);
        covers.push(moveTo(...a), lineTo(...b), lineTo(...c), lineTo(...d), closePath(), fill());
      }
      const lines = wrap(visible(text, font), [...unit.slots.map((slot) => slot.room), unit.room].map((room) => room + 0.01),
        (word) => widths[chosen](word) * unit.size / 1000);
      texts.push(setFillingColor(colour(unit.colour)));
      const [ox, oy] = placeOf(unit, 0, 0), [ux, uy] = placeOf(unit, 1, 0), [vx, vy] = placeOf(unit, 0, -1);
      const turn = multiply(home, [ux - ox, uy - oy, vx - ox, vy - oy, 0, 0]);
      lines.forEach((line, i) => {
        if (!line) return;
        const last = unit.slots.at(-1);
        const slot = unit.slots[i] ?? { u: last.u, v: last.v + (i - unit.slots.length + 1) * unit.step };
        const [x, y] = user(placeOf(unit, slot.u, slot.v));
        const scale = Math.hypot(turn[0], turn[1]);
        const m = turn.slice(0, 4).map((n) => Math.round((n / scale) * 1e6) / 1e6);
        texts.push(beginText(), setFontAndSize(names.get(chosen), Math.round(unit.size * scale * 1000) / 1000),
          setTextMatrix(m[0], m[1], m[2], m[3], x, y), showText(encode(chosen, line)), endText());
      });
    }
    // Every cover goes first, so none can hide a translation next to it.
    page.pushOperators(pushGraphicsState(), ...covers, ...texts, popGraphicsState());
  }
  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
}

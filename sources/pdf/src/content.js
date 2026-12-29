// Takes letters out of a page's own drawing. Every other byte of it stays as it was.
import { PDFArray, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';

const SPACE = new Uint8Array(256), ENDS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) SPACE[c] = ENDS[c] = 1;
for (const c of '()<>[]{}/%') ENDS[c.charCodeAt(0)] = 1;
const ESCAPES = { n: 10, r: 13, t: 9, b: 8, f: 12 };
const SHOWS = new Set(['Tj', 'TJ', "'", '"']);
const text = (bytes, from, to) => { let out = ''; for (let i = from; i < to; i++) out += String.fromCharCode(bytes[i]); return out; };

// Bytes of a string in brackets; `i` stands behind the opening one.
function literal(bytes, i) {
  const out = [];
  for (let open = 1; i < bytes.length; i++) {
    let c = bytes[i];
    if (c === 0x28) open++;
    else if (c === 0x29 && --open === 0) return [out, i + 1];
    else if (c === 0x5c) {
      c = bytes[++i];
      if (c >= 0x30 && c <= 0x37) {
        let value = 0;
        for (let k = 0; k < 3 && bytes[i] >= 0x30 && bytes[i] <= 0x37; k++) value = value * 8 + bytes[i++] - 0x30;
        i--;
        c = value & 255;
      } else if (c === 13 || c === 10) { if (c === 13 && bytes[i + 1] === 10) i++; continue; }
      else c = ESCAPES[String.fromCharCode(c)] ?? c;
    } else if (c === 13) { if (bytes[i + 1] === 10) i++; c = 10; }
    out.push(c);
  }
  throw new Error('content');
}
function hex(bytes, i) {
  let digits = '';
  for (; bytes[i] !== 0x3e; i++) { if (i >= bytes.length) throw new Error('content'); if (!SPACE[bytes[i]]) digits += String.fromCharCode(bytes[i]); }
  if (!/^[0-9a-f]*$/i.test(digits)) throw new Error('content');
  if (digits.length % 2) digits += '0';
  const out = [];
  for (let k = 0; k < digits.length; k += 2) out.push(parseInt(digits.slice(k, k + 2), 16));
  return [out, i + 1];
}
// A picture inside the drawing: its end is a mark that stands alone before more text.
function pictureEnd(bytes, i) {
  for (; i < bytes.length; i++) {
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x49 || !SPACE[bytes[i - 1]] || (i + 2 < bytes.length && !SPACE[bytes[i + 2]])) continue;
    if (bytes.subarray(i + 2, i + 12).every((c) => SPACE[c] || (c >= 0x20 && c < 0x7f))) return i + 2;
  }
  throw new Error('content');
}

// What a marked part says to a reader instead of what it draws.
const SAYS = /\/(?:ActualText|Alt|E)(?![A-Za-z0-9])/;
// The settings of a marked part without what it says, or null if that takes more than reading along.
function silent(bytes, from, to) {
  const out = [];
  let i = from, kept = from, drop = -1;
  // A value ends where the next one begins.
  const next = (at) => { if (drop >= 0) { out.push(text(bytes, kept, drop)); kept = at; drop = -1; } };
  let value = false, open = 0;
  while (i < to) {
    const c = bytes[i], start = i;
    if (SPACE[c]) { i++; continue; }
    if (c === 0x3c && bytes[i + 1] === 0x3c) { if (open++) return null; i += 2; continue; }
    if (c === 0x3e) { next(start); i += 2; continue; }
    if (c === 0x28) { [, i] = literal(bytes, i + 1); value = false; continue; }
    if (c === 0x3c) { [, i] = hex(bytes, i + 1); value = false; continue; }
    if (c === 0x5b || c === 0x5d) return null;
    i++;
    while (i < to && !ENDS[bytes[i]]) i++;
    if (c !== 0x2f) { if (/^\d+$/.test(text(bytes, start, i)) || open) value = false; continue; }
    if (!open || value) { value = false; continue; }
    next(start);
    value = true;
    if (SAYS.test(text(bytes, start, i))) drop = start;
  }
  return open === 1 ? out.join('') + text(bytes, kept, to) : null;
}

// Every text drawn by the page itself: { op, start, end, items, font, spacing, marks }. `marks` are the
// parts around it that say something of their own: { shows, silent }.
export function shows(bytes, says = () => false) {
  const out = [], fonts = [], marks = [];
  out.marks = [];
  let i = 0, args = [], start = -1, font = null, list = null;
  const add = (value, from) => { if (list) list.push(value); else { if (!args.length) start = from; args.push(value); } };
  while (i < bytes.length) {
    const c = bytes[i], from = i;
    if (SPACE[c]) i++;
    else if (c === 0x25) while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i++;
    else if (c === 0x28) { let value; [value, i] = literal(bytes, i + 1); add({ bytes: value }, from); }
    else if (c === 0x3c && bytes[i + 1] !== 0x3c) { let value; [value, i] = hex(bytes, i + 1); add({ bytes: value }, from); }
    else if (c === 0x3c || c === 0x3e) { i += 2; add({}, from); }
    else if (c === 0x5b) { i++; if (list) throw new Error('content'); list = []; list.from = from; }
    else if (c === 0x5d) { i++; const all = list; if (!all) throw new Error('content'); list = null; add(all, all.from); }
    else if (c === 0x2f) { i++; while (i < bytes.length && !ENDS[bytes[i]]) i++; add({ name: text(bytes, from, i) }, from); }
    else if (ENDS[c]) i++;
    else {
      while (i < bytes.length && !ENDS[bytes[i]]) i++;
      const word = text(bytes, from, i);
      if (/^[-+.\d]/.test(word)) { add(Number.parseFloat(word) || 0, from); continue; }
      if (list || word === 'true' || word === 'false' || word === 'null') { add({}, from); continue; }
      if (word === 'q') fonts.push(font);
      else if (word === 'Q') { if (fonts.length) font = fonts.pop(); }
      else if (word === 'Tf') font = args.at(-2)?.name ? `${args.at(-2).name} ${args.at(-1)} Tf` : null;
      else if (word === 'BMC') marks.push(null);
      else if (word === 'BDC') {
        const last = args.at(-1), named = args.length === 2 && last?.name;
        const speaks = named ? says(named.slice(1)) : SAYS.test(text(bytes, start, from));
        const mark = speaks ? { start, end: from, shows: [], silent: named ? null : silent(bytes, start, from) } : null;
        if (mark) out.marks.push(mark);
        marks.push(mark);
      } else if (word === 'EMC') marks.pop();
      else if (word === 'ID') i = pictureEnd(bytes, i + 1);
      else if (SHOWS.has(word)) {
        const last = args.at(-1), items = Array.isArray(last) ? last : [last];
        for (const mark of marks) mark?.shows.push(out.length);
        out.push({ op: word, start: start < 0 ? from : start, end: i, font, items: items.filter((item) => typeof item === 'number' || item?.bytes),
          spacing: word === '"' ? `${args.at(-3)} Tw ${args.at(-2)} Tc ` : '' });
      }
      args = []; start = -1;
    }
  }
  return out;
}

export const number = (value) => String(Number(value.toFixed(5)));
const hexOf = (bytes) => `<${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}>`;
const advance = (glyph, state) => glyph.width * state.scale + (glyph.isSpace ? state.words : 0) + state.chars;

// How many bytes one letter takes; null if both readings of the page do not agree on this text.
function step(show, state) {
  const size = show.items.reduce((n, item) => n + (item.bytes?.length ?? 0), 0);
  const letters = state.glyphs.filter((glyph) => typeof glyph !== 'number').length;
  const numbers = state.glyphs.length - letters;
  if (numbers !== show.items.filter((item) => typeof item === 'number').length) return null;
  if (!letters) return size ? null : 1;
  return [1, 2].find((width) => size === width * letters) ?? null;
}

// Both readings side by side, or null where they differ: then nothing on the page can be taken out.
export function paired(bytes, states, says) {
  const found = shows(bytes, says);
  if (found.length !== states.length) return null;
  const steps = found.map((show, i) => step(show, states[i]));
  return steps.includes(null) ? null : Object.assign(found.map((show, i) => ({ ...show, step: steps[i], state: states[i] })), { marks: found.marks });
}

// Puts back every setting a new text changed, and the place `x` where the old one goes on.
function restored({ font, state }, x) {
  const { tm, lx, ly, size, h, chars, words, rise } = state;
  const line = [tm[0], tm[1], tm[2], tm[3], tm[0] * lx + tm[2] * ly + tm[4], tm[1] * lx + tm[3] * ly + tm[5]];
  const back = (lx - state.x) * 1000 / (size * h) - x * 1000 / size;
  return `${font} ${number(chars)} Tc ${number(words)} Tw ${number(h * 100)} Tz ${number(rise)} Ts ${line.map(number).join(' ')} Tm`
    + (Math.abs(back) > 1e-5 ? ` [${number(back)}] TJ` : '');
}

// The same text without the letters in `gone`; what stays keeps its place to the point. Each new text in
// `added` stands where its first old letter stood, so both are read in the same order.
function changed(show, gone, added) {
  const { op, items, step, spacing, state } = show, lines = op === "'" || op === '"' ? [`${spacing}T*`] : [];
  let parts = [], run = [], shift = 0, at = 0, x = 0;
  const flush = () => { if (run.length) parts.push(hexOf(run)); run = []; };
  const settle = () => { if (shift) { flush(); parts.push(number(shift)); shift = 0; } };
  const close = () => { settle(); flush(); if (parts.length) lines.push(`[${parts.join(' ')}] TJ`); parts = []; };
  const move = (n) => { flush(); shift += n; x -= n * state.size / 1000; };
  for (const item of items) {
    if (typeof item === 'number') { move(item); at++; continue; }
    for (let i = 0; i < item.bytes.length; i += step, at++) {
      const width = advance(state.glyphs[at], state);
      if (added.has(at)) { close(); lines.push(added.get(at), restored(show, x)); }
      if (gone.has(at)) move(-width * 1000 / state.size);
      else { settle(); run.push(...item.bytes.slice(i, i + step)); x += width; }
    }
  }
  close();
  return lines.join('\n');
}

// `gone`: for each text the letters to take out; `added`: what is drawn in their place, by letter. A mark
// among `marks` says nothing any more.
export function rewritten(bytes, pairs, gone, added, marks) {
  const pieces = [];
  let from = 0;
  const places = [...pairs.flatMap((show, i) => (gone.has(i) ? [{ ...show, text: () => `\n${changed(show, gone.get(i), added.get(i) ?? new Map())}\n` }] : [])),
    ...marks.map((mark) => ({ ...mark, text: () => mark.silent }))].sort((a, b) => a.start - b.start);
  for (const place of places) {
    pieces.push(bytes.subarray(from, place.start), Uint8Array.from(place.text(), (c) => c.charCodeAt(0)));
    from = place.end;
  }
  pieces.push(bytes.subarray(from));
  const out = new Uint8Array(pieces.reduce((n, piece) => n + piece.length, 0));
  let at = 0;
  for (const piece of pieces) { out.set(piece, at); at += piece.length; }
  return out;
}

const refsOf = (page) => {
  const value = page.node.get(PDFName.of('Contents')), found = page.node.context.lookup(value);
  return found instanceof PDFArray ? found.asArray() : value ? [value] : [];
};

// What a page draws as one text, or null if one of its parts is packed in a way not known here.
export function contentOf(page) {
  try {
    const parts = refsOf(page).map((ref) => {
      const stream = page.node.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) throw new Error('content');
      return decodePDFRawStream(stream).decode();
    });
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length + 1, 0)).fill(10);
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length + 1; }
    return out;
  } catch {
    return null;
  }
}

// The old drawing leaves the file too, unless another page still uses it.
export function replaceContent(doc, page, bytes) {
  const { context } = doc, old = refsOf(page).filter((ref) => ref instanceof PDFRef);
  page.node.set(PDFName.of('Contents'), context.obj([context.register(context.flateStream(bytes))]));
  const used = new Set(doc.getPages().flatMap((other) => refsOf(other)).map(String));
  for (const ref of old) if (!used.has(String(ref))) context.delete(ref);
}

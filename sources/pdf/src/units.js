// Text pieces of a page become the units a translator works on: a line, or lines that wrap.
import { at, box, meets, multiply, touches } from './page.js';

const LETTER = /\p{L}/u;
const ITEM = /^\s*(?:[-–—•·▪◦*‣]|\(?(?:\d{1,3}|[a-z])[.)])\s/iu;
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const NEAR = 0.3;

// A frame turned with the text: u runs along the line, v down the page of lines.
const turned = (angle, [x, y]) => [[x, y], [y, -x], [-x, -y], [-y, x]][angle];
const back = (angle, [u, v]) => [[u, v], [-v, u], [-u, -v], [v, -u]][angle];

function lineItems(content, base) {
  // PDF.js gives widths in the page's own unit, which can be larger than a point.
  const out = [], unit = Math.hypot(base[0], base[1]);
  for (const item of content.items) {
    if (typeof item.str !== 'string') continue;
    const m = multiply(base, item.transform), size = Math.hypot(m[2], m[3]);
    if (!item.str) { if (item.hasEOL && out.length) out.at(-1).eol = true; continue; }
    const degrees = Math.atan2(m[1], m[0]) * 180 / Math.PI, quarter = Math.round(degrees / 90);
    const angle = ((quarter % 4) + 4) % 4, style = content.styles[item.fontName] ?? {};
    // A mirrored, slanted or freely turned text cannot be set again in a rectangle.
    const straight = Math.abs(degrees - quarter * 90) < 0.5 && m[0] * m[3] - m[1] * m[2] < 0 && !style.vertical
      && item.dir !== 'rtl' && !RTL.test(item.str) && size > 0;
    const [u, v] = turned(angle, [m[4], m[5]]);
    const ascent = style.ascent > 0 && style.ascent < 1.5 ? style.ascent : 0.8;
    const descent = style.descent < 0 && style.descent > -1 ? -style.descent : 0.2;
    out.push({ text: item.str, u, v, end: u + item.width * unit, size, angle, straight, font: item.fontName, ascent, descent,
      eol: item.hasEOL, origin: [m[4], m[5]] });
  }
  return out;
}

// Small raised or lowered text, such as the 2 of a square metre, stays in its line.
function level(item, last) {
  const off = Math.abs(item.v - last.v), [small, big] = [item.size, last.size].sort((a, b) => a - b);
  return off < NEAR * last.size || (small < 0.85 * big && off < 0.6 * big);
}

function lines(items) {
  const out = [];
  for (const item of items) {
    const last = out.at(-1), inked = Boolean(item.text.trim());
    const gap = last && item.u - last.end;
    // A gap this wide lies between two columns or two cells, never between two words.
    const wide = !inked && item.end - item.u > item.size;
    if (last && !last.done && !wide && last.angle === item.angle && last.straight === item.straight
      && level(item, last) && gap > -NEAR * last.size && gap < last.size) {
      if (gap > 0.2 * last.size && !/\s$/.test(last.text) && !/^\s/.test(item.text)) last.text += ' ';
      last.text += item.text;
      last.end = Math.max(last.end, item.end);
      last.parts.push(item);
      if (inked && item.size > last.size) { last.size = item.size; last.v = item.v; }
    } else if (inked) out.push({ ...item, parts: [item], done: false });
    else if (wide && last) last.done = true;
    // White space at the end of a line only says that the line is over.
    if (item.eol && out.length) out.at(-1).done = true;
  }
  for (const line of out) {
    const inked = line.parts.filter((part) => part.text.trim());
    line.end = Math.max(...inked.map((part) => part.end));
    line.text = line.text.replace(/\s+/g, ' ').trim();
    line.ascent = Math.max(...inked.map((part) => part.ascent * part.size + line.v - part.v));
    line.descent = Math.max(...inked.map((part) => part.descent * part.size + part.v - line.v));
    const weight = new Map();
    for (const part of inked) weight.set(part.font, (weight.get(part.font) ?? 0) + part.text.trim().length);
    line.font = [...weight].sort((a, b) => b[1] - a[1])[0][0];
  }
  return out;
}

// The colour and visibility of a line come from the drawing step at its start.
function look(line, pieces) {
  const found = [];
  for (const part of line.parts) {
    if (!part.text.trim()) continue;
    const near = pieces.filter((piece) => {
      const [u, v] = turned(line.angle, [piece.x, piece.y]), [end] = turned(line.angle, piece.end);
      return Math.abs(v - part.v) < 0.1 * part.size + 0.01 && u < part.u + 0.15 * part.size && end > part.u + 0.01;
    });
    if (!near.length) return null;
    found.push(...near);
  }
  return { colour: found[0].colour, plain: found.every((piece) => piece.plain),
    order: Math.max(...found.map((piece) => piece.order)) };
}

const width = (line, text) => (line.end - line.u) * text.length / Math.max(1, line.text.length);

// A small drawn shape before a line is the bullet of a list item.
const bulleted = (line, surfaces) => surfaces.some(({ area, kind }) => {
  if (kind !== 'fill' || area[2] - area[0] > 0.8 * line.size || area[3] - area[1] > 0.8 * line.size) return false;
  const [u, v] = turned(line.angle, [(area[0] + area[2]) / 2, (area[1] + area[3]) / 2]);
  return u < line.u && u > line.u - 2.5 * line.size && v < line.v && v > line.v - line.size;
});

function continues(previous, next, unit) {
  const step = next.v - previous.v, [first] = next.text.split(' ');
  if (!previous.straight || !next.straight || previous.angle !== next.angle || previous.font !== next.font
    || Math.abs(previous.size - next.size) > 0.05 * previous.size || step < 0.8 * next.size || step > 1.7 * next.size
    || Math.abs(next.u - (unit.length > 1 ? previous.u : unit[0].u)) > 0.5 * next.size || ITEM.test(next.text) || next.bullet
    || previous.look?.colour !== next.look?.colour) return false;
  if (unit.length > 1 && Math.abs(step - (previous.v - unit.at(-2).v)) > 0.1 * next.size) return false;
  // The next word would have fitted: the line ended because the text did.
  const right = Math.max(...unit.map((line) => line.end), next.end);
  return previous.end + width(next, first + ' ') > right - 0.05 * next.size;
}

function join(unit) {
  return unit.map((line) => line.text).reduce((text, next) => {
    if (/\u00AD$/.test(text)) return text.slice(0, -1) + next;
    if (/\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(next)) return text.slice(0, -1) + next;
    return /[-–—/]$/.test(text) && !/\s[-–—/]$/.test(text) ? text + next : text + ' ' + next;
  });
}

// What lies under and over a line. Only one plain colour can be laid over the old text.
function ground(area, look, surfaces) {
  const inner = [area[0] + 0.25, area[1] + 0.25, area[2] - 0.25, area[3] - 0.25];
  let colour = '#ffffff', plain = true;
  for (const surface of surfaces) {
    if (!touches(surface.area, inner)) continue;
    const thin = Math.min(surface.area[2] - surface.area[0], surface.area[3] - surface.area[1]) < 1.5
      && surface.kind !== 'picture';
    const how = surface.lines ? meets(surface.lines, inner, surface.evenOdd) : 'part';
    // A frame drawn around the text does not touch it.
    if (how === 'none' || (how === 'all' && surface.kind === 'line')) continue;
    // An underline goes with the text it belongs to.
    if (how === 'part' && thin) continue;
    if (surface.order > look.order) return null;
    if (how === 'all' && surface.colour) { colour = surface.colour; plain = true; } else plain = false;
  }
  return plain ? colour : null;
}

const hundredths = ([x0, y0, x1, y1], [w, h]) => {
  const clamp = (value, most) => Math.round(Math.min(Math.max(value, 0), most) * 100);
  const [x, y] = [clamp(x0, w), clamp(y0, h)];
  return { x, y, width: clamp(x1, w) - x, height: clamp(y1, h) - y };
};

// The box every letter of a line fills: text beside another text never shares it.
const core = (line) => [line.u, line.v - 0.5 * line.size, line.end, line.v - 0.05 * line.size];
// Other texts at the height of a unit. A page can hold thousands of cells, so they are kept by height.
const BAND = 64;
function neighbours(all) {
  const bands = new Map();
  const each = (from, to, visit) => { for (let k = Math.floor(from / BAND); k <= Math.floor(to / BAND); k++) visit(k); };
  for (const line of all) {
    const area = core(line);
    each(area[1], area[3], (k) => { if (bands.has(k)) bands.get(k).push([line, area]); else bands.set(k, [[line, area]]); });
  }
  return (unit) => {
    const found = new Map();
    const [from, to] = [Math.min(...unit.map((line) => line.v - 1.5 * line.size)), Math.max(...unit.map((line) => line.v + line.size))];
    each(from, to, (k) => bands.get(k)?.forEach(([line, area]) => { if (line.angle === unit[0].angle) found.set(line, area); }));
    unit.forEach((line) => found.delete(line));
    const boxes = [...found.values()];
    // Where the letters of those texts begin, with the marks over a capital.
    boxes.tops = [...found.keys()].map((line) => [line.u, line.v - Math.max(line.ascent, line.size), line.end, line.v]);
    return boxes;
  };
}
const ACCENTED = /\p{Lu}\p{M}/u;
// Letters, signs and marks that reach below the line, in a decomposed text.
const DEEP = /[gjpqyQJ\u00DF,;()[\]{}|_@$\u00A7\u00B5\u00FE\u014B\u0316-\u0333\u03B2\u03B3\u03B6\u03B7\u03BC\u03BE\u03C1-\u03C2\u03C6-\u03C8\u0414\u0426\u0429\u0434\u0440\u0443\u0444\u0446\u0449\u0452\u0458\u045F]/u;

// The place of each line: `cover` hides the old text and nothing else, `region` is where the new
// one may stand. Both are null for a line that shares its place with a text of another unit.
function place(line, right, foreign, crossed) {
  const rim = 0.06 * line.size, bottom = line.v + line.descent + rim;
  const own = [line.u - rim, line.v - line.ascent - rim, line.end + rim, bottom];
  if (foreign.some((box) => touches(box, own))) return null;
  // Accented capitals rise above most fonts' own idea of their height.
  const high = Math.min(own[1], line.v - 0.98 * line.size);
  const tall = foreign.some((box) => touches(box, [own[0], high, own[2], bottom])) ? own[1] : high;
  // Fonts for East Asian text often name less room below the line than their Latin letters take.
  const deep = Math.max(bottom, line.v + 0.25 * line.size + rim), below = [own[0], bottom, own[2], deep];
  const free = Math.min(deep, ...foreign.tops.filter((box) => touches(box, below)).map((box) => box[1]));
  const low = free <= bottom || crossed([own[0], bottom, own[2], free]) ? bottom : free;
  const letters = line.text.normalize('NFD');
  const beside = foreign.filter((box) => box[0] >= line.end && box[1] < low && box[3] > tall).map((box) => box[0]);
  return { cover: [own[0], ACCENTED.test(letters) ? tall : own[1], own[2], DEEP.test(letters) ? low : bottom],
    region: [own[0], tall, Math.max(own[2], Math.min(right + rim, ...beside.map((u) => u - 0.25 * line.size))), low] };
}

// Text drawn row by row across two columns: the line above is then not the last one.
const RECENT = 8;
function above(groups, line) {
  for (let i = groups.length - 1; i >= Math.max(0, groups.length - RECENT); i--) {
    const unit = groups[i], last = unit.at(-1);
    if (unit.length >= 64 || !continues(last, line, unit)) continue;
    // Cells of a table are short, and the ones below them are texts of their own.
    if (i === groups.length - 1 || last.end - last.u > 12 * last.size) return unit;
  }
  return null;
}

// Each unit: { text, page, editable, regions, font, size, colour, ground, angle, slots }.
export function pageUnits(page, content, base, sheet, drawn, readOnly) {
  const all = lines(lineItems(content, base));
  for (const line of all) { line.look = look(line, drawn.pieces); line.bullet = bulleted(line, drawn.surfaces); }
  const groups = [];
  for (const line of all) {
    const unit = above(groups, line);
    if (unit) unit.push(line); else groups.push([line]);
  }
  const near = neighbours(all);
  const units = [];
  for (const unit of groups) {
    const text = join(unit);
    if (!LETTER.test(text)) continue;
    const [first] = unit, right = Math.max(...unit.map((line) => line.end));
    const foreign = near(unit);
    const sheetArea = ([u0, v0, u1, v1]) => box([[u0, v0], [u1, v1]].map((point) => back(first.angle, point)));
    // Something drawn just below a line, such as the rule of a cell, is never covered.
    const crossed = (area) => drawn.surfaces.some((surface) => {
      const [x0, y0, x1, y1] = sheetArea(area), wide = surface.half ?? 0;
      const inner = [x0 - wide, y0 - wide, x1 + wide, y1 + wide];
      if (!touches(surface.area, inner)) return false;
      return (surface.lines ? meets(surface.lines, inner, surface.evenOdd) : 'part') === 'part';
    });
    const places = unit.map((line) => place(line, right, foreign, crossed));
    const look = unit.every((line) => line.look?.plain) && first.look;
    const own = (line) => [line.u, line.v - line.ascent, line.end, line.v + line.descent];
    const covers = unit.map((line, i) => sheetArea(places[i]?.cover ?? own(line)));
    const grounds = look && places.every(Boolean) ? unit.map((line, i) => ground(covers[i], line.look, drawn.surfaces)) : [null];
    // The new text may use the rest of the line only where it looks the same as under the old one.
    const wide = unit.map((line, i) => places[i] && sheetArea(places[i].region));
    const fits = unit.map((line, i) => wide[i] && look && ground(wide[i], line.look, drawn.surfaces) === grounds[i]);
    const areas = covers.map((cover, i) => (fits[i] ? wide[i] : cover));
    const ends = unit.map((line, i) => (fits[i] ? places[i].region[2] - 0.06 * line.size : line.end));
    const regions = areas.map((area) => ({ page, ...hundredths(area, sheet) }));
    // Text outside the sheet is never seen, so nobody has to translate it.
    if (regions.some((region) => region.width < 1 || region.height < 1)) continue;
    const editable = !readOnly && first.straight && Boolean(look) && grounds.every((g) => g !== null && g === grounds[0]);
    units.push({ text, page, editable, regions, font: first.font, size: first.size, colour: look?.colour, ground: grounds[0],
      angle: first.angle, slots: unit.map((line, i) => ({ u: line.u, v: line.v, room: ends[i] - line.u })), room: right - unit.at(-1).u,
      step: unit.length > 1 ? unit[1].v - unit[0].v : 1.2 * first.size, covers,
      parts: unit.flatMap((line, i) => line.parts.map(({ text, u, v, end, size }) => ({ text, u, v, end, size, line: i }))) });
  }
  return units;
}

// Which letters of a page belong to which text, each as [text drawn, letter, line of the unit].
// A unit is left out if the letters found are not exactly its own.
export function lettersOf(units, texts) {
  const found = units.map(() => ({ letters: '', at: [] }));
  texts.forEach((state, i) => {
    const m = multiply(state.m, state.tm);
    let x = 0;
    const places = state.glyphs.map((glyph) => {
      const from = x;
      x += typeof glyph === 'number' ? -glyph * state.size / 1000 : glyph.width * state.scale + (glyph.isSpace ? state.words : 0) + state.chars;
      return typeof glyph === 'number' ? null : at(m, state.x + (from + 0.5 * glyph.width * state.scale) * state.h, state.y + state.rise);
    });
    const ends = [places.find(Boolean), places.findLast(Boolean)];
    if (!ends[0] || !state.named || state.mode !== 0) return;
    units.forEach((unit, k) => {
      const [a, b] = ends.map((point) => turned(unit.angle, point));
      const near = unit.parts.filter((part) => Math.abs(a[1] - part.v) < 0.1 * part.size + 0.01 && Math.abs(b[1] - part.v) < 0.1 * part.size + 0.01
        && a[0] < part.end && b[0] > part.u);
      if (!near.length) return;
      places.forEach((point, n) => {
        if (!point) return;
        const [u] = turned(unit.angle, point);
        const part = near.find((one) => u > one.u && u < one.end);
        if (part) { found[k].at.push([i, n, part.line]); found[k].letters += state.glyphs[n].unicode; }
      });
    });
  });
  const sorted = (text) => [...text.replace(/\s+/g, '')].sort().join('');
  return found.map(({ letters, at }, k) => (at.length && sorted(letters) === sorted(units[k].parts.map((part) => part.text).join('')) ? at : null));
}

export const placeOf = (unit, u, v) => back(unit.angle, [u, v]);

// Text pieces of a page become the units a translator works on: a line, or lines that wrap.
import { box, meets, multiply, touches } from './page.js';

const LETTER = /\p{L}/u;
const ITEM = /^\s*(?:[-–—•·▪◦*‣]|\(?(?:\d{1,3}|[a-z])[.)])\s/iu;
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const NEAR = 0.3;

// A frame turned with the text: u runs along the line, v down the page of lines.
const turned = (angle, [x, y]) => [[x, y], [y, -x], [-x, -y], [-y, x]][angle];
const back = (angle, [u, v]) => [[u, v], [-v, u], [-u, -v], [v, -u]][angle];

function lineItems(content, base) {
  const out = [];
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
    out.push({ text: item.str, u, v, end: u + item.width, size, angle, straight, font: item.fontName, ascent, descent,
      eol: item.hasEOL, origin: [m[4], m[5]] });
  }
  return out;
}

function lines(items) {
  const out = [];
  for (const item of items) {
    const last = out.at(-1);
    const gap = last && item.u - last.end;
    if (last && !last.done && last.angle === item.angle && last.straight === item.straight
      && Math.abs(item.v - last.v) < NEAR * last.size && gap > -NEAR * last.size && gap < last.size) {
      if (gap > 0.2 * last.size && !/\s$/.test(last.text) && !/^\s/.test(item.text)) last.text += ' ';
      last.text += item.text;
      last.end = Math.max(last.end, item.end);
      last.parts.push(item);
      last.size = Math.max(last.size, item.text.trim() ? item.size : 0);
    } else if (item.text.trim()) out.push({ ...item, parts: [item], done: false });
    // White space at the end of a line only says that the line is over.
    if (item.eol && out.length) out.at(-1).done = true;
  }
  for (const line of out) {
    const inked = line.parts.filter((part) => part.text.trim());
    line.end = Math.max(...inked.map((part) => part.end));
    line.text = line.text.replace(/\s+/g, ' ').trim();
    line.ascent = Math.max(...inked.map((part) => part.ascent * part.size));
    line.descent = Math.max(...inked.map((part) => part.descent * part.size));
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

// Each unit: { text, page, editable, regions, font, size, colour, ground, angle, slots }.
export function pageUnits(page, content, base, sheet, drawn, readOnly) {
  const all = lines(lineItems(content, base));
  for (const line of all) { line.look = look(line, drawn.pieces); line.bullet = bulleted(line, drawn.surfaces); }
  const groups = [];
  for (const line of all) {
    const unit = groups.at(-1);
    if (unit && unit.length < 64 && continues(unit.at(-1), line, unit)) unit.push(line);
    else groups.push([line]);
  }
  const units = [];
  for (const unit of groups) {
    const text = join(unit);
    if (!LETTER.test(text)) continue;
    const [first] = unit, right = Math.max(...unit.map((line) => line.end));
    // A little more than the letters' own box: edges are blurred, and tails reach below it.
    const rim = 0.06 * first.size;
    const areas = unit.map((line) => box([[line.u - rim, line.v - line.ascent - rim], [right + rim, line.v + line.descent + rim]]
      .map((point) => back(line.angle, point))));
    const look = unit.every((line) => line.look?.plain) && first.look;
    const grounds = look ? unit.map((line, i) => ground(areas[i], line.look, drawn.surfaces)) : [null];
    const regions = areas.map((area) => ({ page, ...hundredths(area, sheet) }));
    // Text outside the sheet is never seen, so nobody has to translate it.
    if (regions.some((region) => region.width < 1 || region.height < 1)) continue;
    const editable = !readOnly && first.straight && Boolean(look) && grounds.every((g) => g !== null && g === grounds[0]);
    units.push({ text, page, editable, regions, font: first.font, size: first.size, colour: look?.colour, ground: grounds[0],
      angle: first.angle, slots: unit.map((line) => ({ u: line.u, v: line.v })), room: right - first.u,
      step: unit.length > 1 ? unit[1].v - unit[0].v : 1.2 * first.size, areas });
  }
  return units;
}

export const placeOf = (unit, u, v) => back(unit.angle, [u, v]);

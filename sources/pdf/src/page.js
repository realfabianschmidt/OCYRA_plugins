// What one page draws, in reading order: text with its colour, and the surfaces around it.
// Every place is in points from the top left of the page as displayed.
import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
export const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function invert(m) {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d,
    (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
export function box(points) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}
export const touches = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const corners = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

function colour(args) {
  const value = args[0];
  // '#rrggbb', and behind it the four inks if the page names inks.
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value))
    return [value.toLowerCase(), ...(args[1]?.length === 4 ? args[1] : [])].join(' ');
  const parts = typeof value === 'object' && value ? value : args;
  if (parts.length >= 3 && [0, 1, 2].every((k) => Number.isFinite(parts[k])))
    return '#' + [0, 1, 2].map((k) => Math.round(parts[k]).toString(16).padStart(2, '0')).join('');
  return null;
}

// Whether the path holds only the steps known here.
const STEPS = [2, 2, 6, 4, 0];
function straight(data) {
  let i = 0;
  while (i < data.length) { const step = STEPS[data[i]]; if (step === undefined) return false; i += step + 1; }
  return true;
}
// Straight outlines of a path; a curve becomes eight short lines.
function outlines(data, m) {
  const all = [];
  let line = [], x = 0, y = 0;
  const to = (px, py) => { [x, y] = [px, py]; line.push(at(m, px, py)); };
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if (op === 0) { if (line.length > 1) all.push(line); line = []; to(data[i], data[i + 1]); i += 2; }
    else if (op === 1) { to(data[i], data[i + 1]); i += 2; }
    else if (op === 2 || op === 3) {
      const [sx, sy] = [x, y], p = Array.from(data.slice(i, i + (op === 2 ? 6 : 4)));
      i += p.length;
      const c = op === 2 ? p : [sx + (p[0] - sx) * 2 / 3, sy + (p[1] - sy) * 2 / 3,
        p[2] + (p[0] - p[2]) * 2 / 3, p[3] + (p[1] - p[3]) * 2 / 3, p[2], p[3]];
      for (let k = 1; k <= 8; k++) {
        const t = k / 8, u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
        to(w[0] * sx + w[1] * c[0] + w[2] * c[2] + w[3] * c[4], w[0] * sy + w[1] * c[1] + w[2] * c[3] + w[3] * c[5]);
      }
    }
  }
  if (line.length > 1) all.push(line);
  return all;
}

function crosses([ax, ay], [bx, by], [x0, y0, x1, y1]) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]]) {
    if (p === 0) { if (q <= 0) return false; continue; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    if (t0 >= t1) return false;
  }
  return true;
}
// How a filled path meets an area: 'all' of it, 'none' of it, or a part of it.
export function meets(lines, area, evenOdd) {
  const edges = lines.flatMap((line) => line.map((p, i) => [p, line[(i + 1) % line.length]]));
  if (edges.some(([a, b]) => crosses(a, b, area))) return 'part';
  const [x, y] = [(area[0] + area[2]) / 2, (area[1] + area[3]) / 2];
  let winding = 0, count = 0;
  for (const [[ax, ay], [bx, by]] of edges) {
    if ((ay <= y) === (by <= y)) continue;
    if (ax + (y - ay) * (bx - ax) / (by - ay) <= x) continue;
    winding += ay < by ? 1 : -1;
    count++;
  }
  return (evenOdd ? count % 2 : winding) ? 'all' : 'none';
}

const FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const STROKES = new Set([OPS.stroke, OPS.closeStroke]);
const STROKED_FILLS = new Set([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const EVEN_ODD = new Set([OPS.eoFill, OPS.eoFillStroke, OPS.closeEOFillStroke]);
const PICTURES = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
  OPS.paintImageMaskXObjectGroup, OPS.paintInlineImageXObjectGroup, OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask]);

// surfaces: { order, area, half, kind: 'fill'|'line'|'picture', colour, lines, evenOdd }
// pieces:   { order, x, y, end, colour, font, plain }
// texts:    what the page itself draws, not a form in it, with the settings it was drawn in
export function walk(list, base, fontOf, budget) {
  const surfaces = [], pieces = [], texts = [], stack = [];
  const everything = [-1e6, -1e6, 1e6, 1e6];
  let s = { m: base, fill: '#000000', opaque: true, tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lx: 0, ly: 0,
    font: null, size: 0, line: 1, h: 1, chars: 0, words: 0, leading: 0, rise: 0, mode: 0, clip: everything };
  let depth = 0, clips = false;
  const save = () => { stack.push({ ...s }); };
  const restore = () => { if (stack.length) s = stack.pop(); };
  const picture = (order, area) => surfaces.push({ order, area, kind: 'picture', colour: null });
  for (let order = 0; order < list.fnArray.length; order++) {
    const op = list.fnArray[order], a = list.argsArray[order];
    if (--budget.steps < 0) throw new Error('too_much');
    if (op === OPS.save) save();
    else if (op === OPS.restore) restore();
    else if (op === OPS.transform) s.m = multiply(s.m, a);
    else if (op === OPS.setLineWidth) s.line = a[0];
    else if (op === OPS.setFillRGBColor || op === OPS.setFillGray || op === OPS.setFillCMYKColor) s.fill = colour(a);
    else if (op === OPS.setFillColorN || op === OPS.setFillTransparent) s.fill = null;
    else if (op === OPS.setGState) {
      for (const [key, value] of a[0]) {
        if (key === 'ca') s.ca = value !== 1;
        else if (key === 'LW') s.line = value;
        else if (key === 'SMask') s.mask = Boolean(value);
        else if (key === 'BM') s.blend = value !== 'source-over' && value !== 'Normal';
        else if (key === 'Font') { s.font = value[0]; s.size = value[1]; s.named = false; }
      }
      s.opaque = !s.ca && !s.mask && !s.blend;
    } else if (op === OPS.beginGroup || op === OPS.paintFormXObjectBegin) {
      save();
      if (op === OPS.paintFormXObjectBegin && a[0]) s.m = multiply(s.m, a[0]);
      depth++;
    } else if (op === OPS.endGroup || op === OPS.paintFormXObjectEnd) { restore(); depth--; }
    else if (op === OPS.beginAnnotation) save();
    else if (op === OPS.endAnnotation) restore();
    else if (op === OPS.clip || op === OPS.eoClip) clips = true;
    else if (op === OPS.constructPath) {
      if (clips && a[2]) {
        const [x0, y0, x1, y1] = box(corners(a[2]).map(([x, y]) => at(s.m, x, y)));
        s.clip = [Math.max(s.clip[0], x0), Math.max(s.clip[1], y0), Math.min(s.clip[2], x1), Math.min(s.clip[3], y1)];
      }
      clips = false;
      const [paint, [data], bounds] = a, fills = FILLS.has(paint);
      if (!data || (!fills && !STROKES.has(paint))) continue;
      const area = bounds ? box(corners(bounds).map(([x, y]) => at(s.m, x, y))) : everything;
      // Most surfaces never meet a text, so their outlines are only worked out when one is asked for.
      const m = s.m, plain = data.length < 4096 && straight(data);
      let drawn;
      // Half the width of a drawn line lies on each side of its path.
      const half = STROKES.has(paint) || STROKED_FILLS.has(paint) ? 0.5 * s.line * Math.sqrt(Math.abs(s.m[0] * s.m[3] - s.m[1] * s.m[2])) : 0;
      surfaces.push({ order, area, half, kind: fills ? 'fill' : 'line', evenOdd: EVEN_ODD.has(paint),
        get lines() { return plain ? drawn ??= outlines(data, m) : null; },
        colour: fills && plain && s.opaque ? s.fill : null });
    } else if (op === OPS.shadingFill) picture(order, everything);
    else if (PICTURES.has(op)) picture(order, box(corners([0, 0, 1, 1]).map(([x, y]) => at(s.m, x, y))));
    else if (op === OPS.beginText) { s.tm = [1, 0, 0, 1, 0, 0]; s.x = s.y = s.lx = s.ly = 0; }
    else if (op === OPS.setFont) { s.font = a[0]; s.size = a[1]; s.named = true; }
    else if (op === OPS.setTextMatrix) { s.tm = a[0]?.length ? Array.from(a[0]) : a; s.x = s.y = s.lx = s.ly = 0; }
    else if (op === OPS.setCharSpacing) s.chars = a[0];
    else if (op === OPS.setWordSpacing) s.words = a[0];
    else if (op === OPS.setHScale) s.h = a[0] / 100;
    else if (op === OPS.setLeading) s.leading = -a[0];
    else if (op === OPS.setTextRise) s.rise = a[0];
    else if (op === OPS.setTextRenderingMode) s.mode = a[0];
    else if (op === OPS.moveText || op === OPS.setLeadingMoveText) {
      if (op === OPS.setLeadingMoveText) s.leading = a[1];
      s.x = s.lx += a[0]; s.y = s.ly += a[1];
    } else if (op === OPS.nextLine) { s.x = s.lx; s.y = s.ly += s.leading; }
    else if (op === OPS.showText) {
      const font = fontOf(s.font), scale = s.size * (font?.fontMatrix?.[0] ?? 0.001), m = multiply(s.m, s.tm);
      const start = at(m, s.x, s.y + s.rise);
      let x = 0;
      for (const glyph of a[0]) {
        if (typeof glyph === 'number') x -= glyph * s.size / 1000;
        else x += glyph.width * scale + (glyph.isSpace ? s.words : 0) + s.chars;
      }
      if (depth === 0) texts.push({ ...s, order, glyphs: a[0], scale, after: s.x + x * s.h });
      s.x += x * s.h;
      pieces.push({ order, x: start[0], y: start[1], end: at(m, s.x, s.y + s.rise), font: s.font,
        colour: s.fill, plain: s.mode === 0 && s.opaque && s.fill !== null });
    }
  }
  return { surfaces, pieces, texts };
}

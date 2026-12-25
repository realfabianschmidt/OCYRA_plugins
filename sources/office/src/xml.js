// A strict, small XML scanner that knows where everything stands. It works on the file's own bytes as
// a string of one character per byte, so an edit replaces exactly the places it means and no other.
import { refuse } from './refusal.js';

const NAME = '[^\\s/>=<"\'&!?]+';
const OPEN = new RegExp(`<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`, 'y');
const CLOSE = new RegExp(`</(${NAME})\\s*>`, 'y');
const ATTRIBUTE = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g');
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const MAX_DEPTH = 256;

export function latin1(bytes) {
  const parts = [];
  for (let at = 0; at < bytes.length; at += 8192) parts.push(String.fromCharCode.apply(null, bytes.subarray(at, at + 8192)));
  return parts.join('');
}

export function toBytes(content) {
  const bytes = new Uint8Array(content.length);
  for (let i = 0; i < content.length; i++) bytes[i] = content.charCodeAt(i);
  return bytes;
}

/** Strict UTF-8: overlong forms, surrogates and cut characters refuse the file. */
export function utf8(raw) {
  if (/^[\0-\x7F]*$/.test(raw)) return raw;
  let out = '';
  for (let at = 0; at < raw.length;) {
    const lead = raw.charCodeAt(at++);
    if (lead < 0x80) { out += String.fromCharCode(lead); continue; }
    const extra = lead >= 0xC2 && lead <= 0xDF ? 1 : lead >= 0xE0 && lead <= 0xEF ? 2 : lead >= 0xF0 && lead <= 0xF4 ? 3 : refuse();
    let point = lead & (0x3F >> extra);
    for (let k = 0; k < extra; k++) {
      const next = raw.charCodeAt(at++);
      if (!(next >= 0x80 && next <= 0xBF)) refuse();
      point = (point << 6) | (next & 0x3F);
    }
    if (point < [0, 0x80, 0x800, 0x10000][extra] || point > 0x10FFFF || (point >= 0xD800 && point <= 0xDFFF)) refuse();
    out += String.fromCodePoint(point);
  }
  return out;
}

/** UTF-8 of a text, one character per byte. */
export function bytesOf(text) {
  let out = '';
  for (const character of text) {
    const point = character.codePointAt(0);
    if (point < 0x80) out += character;
    else if (point < 0x800) out += String.fromCharCode(0xC0 | (point >> 6), 0x80 | (point & 63));
    else if (point < 0x10000) out += String.fromCharCode(0xE0 | (point >> 12), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63));
    else out += String.fromCharCode(0xF0 | (point >> 18), 0x80 | ((point >> 12) & 63), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63));
  }
  return out;
}

const legal = (point) => point === 9 || point === 10 || point === 13 || (point >= 0x20 && point <= 0xD7FF)
  || (point >= 0xE000 && point <= 0xFFFD) || (point >= 0x10000 && point <= 0x10FFFF);
export const legalText = (text) => { for (const c of text) if (!legal(c.codePointAt(0))) return false; return true; };
const expand = (raw) => (raw.includes('&') ? raw.replace(/&(?:(#x[0-9A-Fa-f]{1,6}|#[0-9]{1,7}|[a-z]+);)?/g, (_, body) => {
  if (!body) return refuse();
  if (body[0] !== '#') return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : refuse();
  const point = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
  return legal(point) ? String.fromCodePoint(point) : refuse();
}) : raw);
export const escapeText = (text) => bytesOf(text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;'));

export function attributes(raw) {
  const out = {};
  for (const [, name, double, single] of raw.matchAll(ATTRIBUTE)) {
    if (Object.hasOwn(out, name)) refuse();
    out[name] = utf8(expand(double ?? single));
  }
  return out;
}

/** `prefix:local` with the short name of the prefix's namespace. */
function resolve(name, scope) {
  const colon = name.indexOf(':'), prefix = colon < 0 ? '' : name.slice(0, colon);
  const space = Object.hasOwn(scope, prefix) ? scope[prefix] : prefix === 'xml' ? 'xml' : prefix === '' ? '?' : refuse();
  return `${space}:${name.slice(colon + 1)}`;
}
/** An attribute without a prefix has none here either. */
export function attribute(element, wanted) {
  for (const [name, value] of Object.entries(attributes(element.raw)))
    if (!name.startsWith('xmlns') && (name.includes(':') ? resolve(name, element.scope) : name) === wanted) return value;
  return undefined;
}

/**
 * Walks the elements of `source`. `spaces` gives the short name of a namespace; an element of another
 * one is called `?:local`. `enter(element, parent)` may return true to be told of the text inside.
 * `enter` and `leave` may return a number instead: the place to go on at, over whole elements between.
 * An element has `name`, `raw` (its attributes as written), `start`, `inner`, `close` and `end`.
 */
export function scan(source, spaces, { enter, leave, text }) {
  let at = source.startsWith('\xEF\xBB\xBF') ? 3 : 0, root = false;
  const stack = [];
  if (source.startsWith('<?xml', at)) {
    const end = source.indexOf('?>', at), encoding = /encoding\s*=\s*["']([^"']+)["']/.exec(source.slice(at, end));
    if (end < 0 || (encoding && !/^(?:utf-8|us-ascii)$/i.test(encoding[1]))) refuse();
    at = end + 2;
  }
  while (at < source.length) {
    const parent = stack[stack.length - 1];
    if (source.charCodeAt(at) !== 60) {
      const next = source.indexOf('<', at), end = next < 0 ? source.length : next;
      if (!parent) { if (/[^ \t\r\n]/.test(source.slice(at, end))) refuse(); }
      else if (parent.wants) text(expand(utf8(source.slice(at, end)).replace(/\r\n?/g, '\n')), parent);
      at = end;
    } else if (source.charCodeAt(at + 1) === 47) {
      CLOSE.lastIndex = at;
      const match = CLOSE.exec(source);
      if (!match || !parent || parent.tag !== match[1]) refuse();
      stack.pop();
      parent.close = at;
      at = parent.end = CLOSE.lastIndex;
      at = leave(parent, stack[stack.length - 1]) ?? at;
    } else if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at + 4);
      if (end < 0) refuse();
      at = end + 3;
    } else if (source.startsWith('<![CDATA[', at)) {
      const end = source.indexOf(']]>', at);
      if (end < 0 || !parent) refuse();
      if (parent.wants) text(utf8(source.slice(at + 9, end)), parent);
      at = end + 3;
    } else if (source.startsWith('<?', at)) {
      const end = source.indexOf('?>', at);
      if (end < 0) refuse();
      at = end + 2;
    } else {
      // A document type is refused here, and with it every entity of its own.
      OPEN.lastIndex = at;
      const match = OPEN.exec(source);
      if (!match || (!parent && root) || stack.length >= MAX_DEPTH) refuse();
      root = true;
      let scope = parent?.scope ?? {};
      if (match[2].includes('xmlns')) {
        scope = { ...scope };
        for (const [name, value] of Object.entries(attributes(match[2]))) {
          if (name === 'xmlns') scope[''] = spaces[value] ?? '?';
          else if (name.startsWith('xmlns:')) scope[name.slice(6)] = spaces[value] ?? '?';
        }
      }
      const element = { tag: match[1], name: resolve(match[1], scope), raw: match[2], scope, start: at, inner: OPEN.lastIndex, wants: false };
      at = OPEN.lastIndex;
      const answer = enter(element, parent);
      element.wants = answer === true;
      if (match[3]) {
        element.close = element.end = at;
        element.empty = true;
        at = leave(element, parent) ?? at;
      } else {
        stack.push(element);
        if (typeof answer === 'number') at = answer;
      }
    }
  }
  if (stack.length || !root) refuse();
}

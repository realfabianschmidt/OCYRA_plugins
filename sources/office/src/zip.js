// Reads and patches an Office archive. A member that is not edited keeps its compressed bytes, its
// header and its place, so only the edited part and the numbers that describe it change.
import { deflateSync, inflateSync } from 'fflate';
import { refuse } from './refusal.js';

const MAX_MEMBERS = 4096;
/** Everything the archive says it holds, and one part that is read. */
const MAX_EXPANDED = 256 * 1024 * 1024, MAX_PART = 32 * 1024 * 1024;
const STORED = 0, DEFLATED = 8;

const TABLE = new Int32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xEDB88320 : n >>> 1;
  return n;
});
const crc32 = (bytes) => {
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
};
const u16 = (b, at) => b[at] | (b[at + 1] << 8);
const u32 = (b, at) => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;
const put = (b, at, size, value) => { for (let i = 0; i < size; i++) b[at + i] = (value >>> (8 * i)) & 255; };
const ascii = (b, start, length) => {
  let out = '';
  for (let i = start; i < start + length; i++) out += String.fromCharCode(b[i]);
  return out;
};
/** A member name is one relative path. A name outside ASCII stays as raw bytes: no part has one. */
const safe = (name) => name !== '' && !/[\\:\0]/.test(name)
  && name.replace(/\/$/, '').split('/').every((step) => step !== '' && step !== '.' && step !== '..');

function directory(b) {
  // Only the last record that ends exactly at the end of the file counts, comment included.
  for (let at = b.length - 22; at >= Math.max(0, b.length - 65557); at--) {
    if (u32(b, at) === 0x06054B50 && at + 22 + u16(b, at + 20) === b.length) return at;
  }
  return refuse();
}

export function open(bytes) {
  const end = directory(bytes), count = u16(bytes, end + 10), start = u32(bytes, end + 16);
  // No second disk and no 64-bit records: a file of 8 MiB needs neither.
  if (u32(bytes, end + 4) !== 0 || u16(bytes, end + 8) !== count || !count || start + u32(bytes, end + 12) !== end) refuse();
  if (count > MAX_MEMBERS) refuse('resource_limit');
  const members = new Map(), seen = new Set();
  let at = start, expanded = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || u32(bytes, at) !== 0x02014B50) refuse();
    const flags = u16(bytes, at + 8), method = u16(bytes, at + 10), length = u16(bytes, at + 28);
    const next = at + 46 + length + u16(bytes, at + 30) + u16(bytes, at + 32);
    const name = ascii(bytes, at + 46, length), key = name.toLowerCase();
    const member = { name, central: at, method, crc: u32(bytes, at + 16), packed: u32(bytes, at + 20),
      size: u32(bytes, at + 24), local: u32(bytes, at + 42) };
    if (next > end || flags & 0x2041 || (method !== STORED && method !== DEFLATED) || !safe(name) || seen.has(key)
      || (method === STORED && member.packed !== member.size)) refuse();
    seen.add(key);
    expanded += member.size;
    if (expanded > MAX_EXPANDED) refuse('resource_limit');
    members.set(name, member);
    at = next;
  }
  if (at !== end) refuse();
  // Members lie one after the other, so no bytes are counted twice.
  const order = [...members.values()].sort((a, b) => a.local - b.local);
  order.forEach((member, i) => {
    const { local } = member, limit = order[i + 1]?.local ?? start;
    if (local + 30 > limit || u32(bytes, local) !== 0x04034B50 || (i === 0 && local !== 0)) refuse();
    const length = u16(bytes, local + 26);
    member.data = local + 30 + length + u16(bytes, local + 28);
    member.limit = limit;
    if (u16(bytes, local + 8) !== member.method || member.data + member.packed > limit
      || ascii(bytes, local + 30, length) !== member.name) refuse();
  });
  return { bytes, members, order, start, end };
}

export function part(archive, name) {
  const member = archive.members.get(name);
  if (!member) return undefined;
  if (member.size > MAX_PART) refuse('resource_limit');
  const raw = archive.bytes.subarray(member.data, member.data + member.packed);
  let out = raw;
  if (member.method === DEFLATED) {
    // The room is what the archive declares, so a part that grows beyond it cannot.
    try { out = inflateSync(raw, { out: new Uint8Array(member.size) }); } catch { refuse(); }
  }
  if (out.length !== member.size || crc32(out) !== member.crc) refuse();
  return out;
}

/** The same archive with other content in some parts. */
export function replace(archive, parts) {
  const { bytes, order, start, end } = archive, chunks = [], tail = bytes.slice(start);
  let at = 0;
  for (const member of order) {
    const content = parts.get(member.name), central = member.central - start;
    put(tail, central + 42, 4, at);
    if (!content) chunks.push(bytes.subarray(member.local, member.limit));
    else {
      const head = bytes.slice(member.local, member.data);
      const packed = member.method === DEFLATED ? deflateSync(content, { level: 6 }) : content;
      // The sizes stand in the header, so the record after the data goes.
      const flags = u16(head, 6) & ~8, crc = crc32(content);
      for (const [b, base] of [[head, 6], [tail, central + 8]]) {
        put(b, base, 2, flags);
        put(b, base + 8, 4, crc);
        put(b, base + 12, 4, packed.length);
        put(b, base + 16, 4, content.length);
      }
      chunks.push(head, packed);
    }
    at = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  }
  put(tail, end - start + 16, 4, at);
  const out = new Uint8Array(at + tail.length);
  let to = 0;
  for (const chunk of [...chunks, tail]) { out.set(chunk, to); to += chunk.length; }
  return out;
}

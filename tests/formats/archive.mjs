import assert from 'node:assert/strict';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/** A reader of its own: names, compressed bytes and contents, in file order. */
export function unzip(bytes) {
  const end = bytes.lastIndexOf('PK\x05\x06', undefined, 'latin1'), out = new Map();
  for (let i = 0, at = bytes.readUInt32LE(end + 16); i < bytes.readUInt16LE(end + 10); i++) {
    const [method, crc, packed, size, name, extra, note, local] = [bytes.readUInt16LE(at + 10), bytes.readUInt32LE(at + 16), bytes.readUInt32LE(at + 20),
      bytes.readUInt32LE(at + 24), bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt16LE(at + 32), bytes.readUInt32LE(at + 42)];
    const data = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28), raw = bytes.subarray(data, data + packed);
    const content = method ? inflateRawSync(raw) : raw;
    assert.deepEqual([content.length, crc32(content)], [size, crc]);
    assert.deepEqual([bytes.readUInt32LE(local + 14), bytes.readUInt32LE(local + 18)], bytes.readUInt16LE(local + 6) & 8 ? [0, 0] : [crc, packed]);
    out.set(bytes.toString('utf8', at + 46, at + 46 + name), { raw, content });
    at += 46 + name + extra + note;
  }
  return out;
}
export function zip(entries, { described = false, comment = '' } = {}) {
  const parts = [], central = [];
  let at = 0;
  for (const { name, content, method = 8, flags = 0, size = content.length, crc = crc32(content), local = name } of entries) {
    const raw = method === 8 ? deflateRawSync(content) : content, wide = Buffer.from(name), near = Buffer.from(local);
    const head = Buffer.alloc(30), bits = flags | (described ? 8 : 0);
    head.writeUInt32LE(0x04034B50); head.writeUInt16LE(20, 4); head.writeUInt16LE(bits, 6); head.writeUInt16LE(method, 8);
    if (!described) { head.writeUInt32LE(crc, 14); head.writeUInt32LE(raw.length, 18); head.writeUInt32LE(size, 22); }
    head.writeUInt16LE(near.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014B50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(bits, 8); entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(raw.length, 20); entry.writeUInt32LE(size, 24); entry.writeUInt16LE(wide.length, 28); entry.writeUInt32LE(at, 42);
    const after = Buffer.alloc(described ? 16 : 0);
    if (described) { after.writeUInt32LE(0x08074B50); after.writeUInt32LE(crc, 4); after.writeUInt32LE(raw.length, 8); after.writeUInt32LE(size, 12); }
    parts.push(head, near, raw, after);
    central.push(entry, wide);
    at += 30 + near.length + raw.length + after.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16); end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...parts, directory, end, Buffer.from(comment)]);
}

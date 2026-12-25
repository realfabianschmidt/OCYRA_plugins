const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGIT = new Uint8Array(128).fill(255);
for (let i = 0; i < 64; i++) DIGIT[ALPHABET.charCodeAt(i)] = i;

export function decode(value) {
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0, end = value.length - pad;
  const bytes = new Uint8Array((value.length / 4) * 3 - pad);
  let bits = 0, n = 0, at = 0;
  for (let i = 0; i < end; i++) {
    bits = (bits << 6) | DIGIT[value.charCodeAt(i)];
    n += 6;
    if (n >= 8) { n -= 8; bytes[at++] = bits >> n; bits &= (1 << n) - 1; }
  }
  return bytes;
}

export function encode(bytes) {
  const parts = [];
  for (let start = 0; start < bytes.length; start += 24576) {
    let part = '';
    for (let i = start; i < Math.min(start + 24576, bytes.length); i += 3) {
      const left = bytes.length - i, three = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
      part += ALPHABET[three >> 18] + ALPHABET[(three >> 12) & 63]
        + (left > 1 ? ALPHABET[(three >> 6) & 63] : '=') + (left > 2 ? ALPHABET[three & 63] : '=');
    }
    parts.push(part);
  }
  return parts.join('');
}

// The first bits of the fractional parts of the roots of the first primes (FIPS 180-4).
const K = [], START = [];
for (let n = 2; K.length < 64; n++) {
  let prime = true;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
  if (!prime) continue;
  const part = (root) => Math.floor((root - Math.floor(root)) * 0x100000000) | 0;
  if (START.length < 8) START.push(part(Math.sqrt(n)));
  K.push(part(Math.cbrt(n)));
}

export function sha256(bytes) {
  const k = Int32Array.from(K), h = Int32Array.from(START), w = new Int32Array(64);
  const full = bytes.length - (bytes.length % 64), tail = new Uint8Array(bytes.length % 64 < 56 ? 64 : 128);
  tail.set(bytes.subarray(full));
  tail[bytes.length % 64] = 128;
  const bits = new DataView(tail.buffer);
  bits.setUint32(tail.length - 8, Math.floor(bytes.length / 0x20000000));
  bits.setUint32(tail.length - 4, (bytes.length * 8) >>> 0);
  const block = (data, at) => {
    for (let i = 0; i < 16; i++, at += 4) w[i] = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      w[i] = w[i - 16] + w[i - 7] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3))
        + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10));
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], l = h[7];
    for (let i = 0; i < 64; i++) {
      const s = (l + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + (g ^ (e & (f ^ g))) + k[i] + w[i]) | 0;
      const t = (s + (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) | (c & (a | b)))) | 0;
      l = g; g = f; f = e; e = (d + s) | 0; d = c; c = b; b = a; a = t;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += l;
  };
  for (let at = 0; at < full; at += 64) block(bytes, at);
  for (let at = 0; at < tail.length; at += 64) block(tail, at);
  return Array.from(h, (part) => (part >>> 0).toString(16).padStart(8, '0')).join('');
}

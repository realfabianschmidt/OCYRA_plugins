const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGIT = new Uint8Array(128).fill(255);
for (let i = 0; i < 64; i++) DIGIT[ALPHABET.charCodeAt(i)] = i;

// The app's engine knows this itself, many times faster than a script can do it.
export function decode(value) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0, end = value.length - pad;
  const bytes = new Uint8Array((value.length / 4) * 3 - pad), digit = DIGIT, whole = end - (end % 4);
  let at = 0;
  for (let i = 0; i < whole; i += 4) {
    const four = (digit[value.charCodeAt(i)] << 18) | (digit[value.charCodeAt(i + 1)] << 12)
      | (digit[value.charCodeAt(i + 2)] << 6) | digit[value.charCodeAt(i + 3)];
    bytes[at++] = four >> 16; bytes[at++] = four >> 8; bytes[at++] = four;
  }
  if (whole < end) {
    const last = (digit[value.charCodeAt(whole)] << 18) | (digit[value.charCodeAt(whole + 1)] << 12)
      | (whole + 2 < end ? digit[value.charCodeAt(whole + 2)] << 6 : 0);
    bytes[at++] = last >> 16;
    if (whole + 2 < end) bytes[at++] = last >> 8;
  }
  return bytes;
}

export function encode(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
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
  // One loop over plain local variables: in the app's engine a call or an outer variable costs more than the sum itself.
  let h0 = h[0], h1 = h[1], h2 = h[2], h3 = h[3], h4 = h[4], h5 = h[5], h6 = h[6], h7 = h[7];
  for (const [data, end] of [[bytes, full], [tail, tail.length]]) {
    for (let at = 0; at < end;) {
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, l = h7;
      for (let i = 0; i < 64; i++) {
        let word;
        if (i < 16) { word = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]; at += 4; } else {
          const x = w[i - 15], y = w[i - 2];
          word = (w[i - 16] + w[i - 7] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3))
            + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
        }
        w[i] = word;
        const s = (l + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + (g ^ (e & (f ^ g))) + k[i] + word) | 0;
        const t = (s + (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) | (c & (a | b)))) | 0;
        l = g; g = f; f = e; e = (d + s) | 0; d = c; c = b; b = a; a = t;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + l) | 0;
    }
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((part) => (part >>> 0).toString(16).padStart(8, '0')).join('');
}

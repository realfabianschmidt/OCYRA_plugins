// The smallest stand-ins PDF.js 6.4.299 needs in the API-v1 QuickJS context. None of them gives a
// clock, a timer, network or file access.
const g = globalThis;
const define = (name, value) => {
  if (g[name] === undefined) g[name] = value;
};
define('console', { log() {}, warn() {}, error() {}, info() {}, debug() {} });
define('setTimeout', (callback, _ms, ...args) => {
  Promise.resolve().then(() => callback(...args));
  return 1;
});
define('clearTimeout', () => {});
define('Blob', class {});
define('Response', class {});
// A real copy is needed: PDF.js empties its text chunk right after posting it.
define('structuredClone', (value) => {
  const seen = new Map();
  const copy = (item) => {
    if (typeof item !== 'object' || item === null) return item;
    if (seen.has(item)) return seen.get(item);
    if (ArrayBuffer.isView(item) || item instanceof ArrayBuffer) return item.slice(0);
    let out;
    if (Array.isArray(item)) out = new Array(item.length);
    else if (item instanceof Map) out = new Map();
    else if (item instanceof Set) out = new Set();
    else if (item instanceof Error) {
      out = new Error(item.message);
      out.name = item.name;
    } else out = {};
    seen.set(item, out);
    if (item instanceof Map) for (const [k, v] of item) out.set(k, copy(v));
    else if (item instanceof Set) for (const v of item) out.add(copy(v));
    else for (const key of Object.keys(item)) out[key] = copy(item[key]);
    return out;
  };
  return copy(value);
});
define('atob', () => {
  throw new Error('no_atob');
});
define('queueMicrotask', (callback) => {
  Promise.resolve().then(callback);
});
define(
  'Date',
  class {
    getTime() {
      return 0;
    }
    getTimezoneOffset() {
      return 0;
    }
    static now() {
      return 0;
    }
  },
);
define(
  'TextDecoder',
  class {
    constructor(label = 'utf-8') {
      this.label = String(label).toLowerCase();
    }
    decode(input) {
      if (input === undefined) return '';
      const bytes = ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : new Uint8Array(input);
      let out = '';
      if (this.label.startsWith('utf-16')) {
        const le = this.label !== 'utf-16be';
        for (let i = 0; i + 1 < bytes.length; i += 2)
          out += String.fromCharCode(
            le ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1],
          );
        return out.charCodeAt(0) === 0xfeff ? out.slice(1) : out;
      }
      if (this.label !== 'utf-8' && this.label !== 'utf8') {
        for (const byte of bytes) out += String.fromCharCode(byte);
        return out;
      }
      for (let i = 0; i < bytes.length;) {
        const first = bytes[i++];
        const extra = first >= 0xf0 ? 3 : first >= 0xe0 ? 2 : first >= 0xc0 ? 1 : 0;
        let point = extra ? first & (0x3f >> extra) : first < 0x80 ? first : 0xfffd;
        for (let n = 0; n < extra; n++) point = (point << 6) | (bytes[i++] & 0x3f);
        out += String.fromCodePoint(point > 0x10ffff ? 0xfffd : point);
      }
      return out.charCodeAt(0) === 0xfeff ? out.slice(1) : out;
    }
  },
);
define(
  'TextEncoder',
  class {
    encode(text = '') {
      const out = [];
      for (const char of String(text)) {
        const p = char.codePointAt(0);
        if (p < 0x80) out.push(p);
        else if (p < 0x800) out.push(0xc0 | (p >> 6), 0x80 | (p & 63));
        else if (p < 0x10000) out.push(0xe0 | (p >> 12), 0x80 | ((p >> 6) & 63), 0x80 | (p & 63));
        else
          out.push(
            0xf0 | (p >> 18),
            0x80 | ((p >> 12) & 63),
            0x80 | ((p >> 6) & 63),
            0x80 | (p & 63),
          );
      }
      return Uint8Array.from(out);
    }
  },
);
define(
  'DOMException',
  class extends Error {
    constructor(message, name = 'Error') {
      super(message);
      this.name = name;
    }
  },
);
define(
  'AbortSignal',
  class {
    aborted = false;
    reason = undefined;
    listeners = [];
    addEventListener(_type, listener) {
      this.listeners.push(listener);
    }
    removeEventListener(_type, listener) {
      this.listeners = this.listeners.filter((item) => item !== listener);
    }
    throwIfAborted() {
      if (this.aborted) throw this.reason;
    }
    static any() {
      return new g.AbortSignal();
    }
  },
);
define(
  'AbortController',
  class {
    signal = new g.AbortSignal();
    abort(reason = new g.DOMException('aborted', 'AbortError')) {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this.signal.reason = reason;
      for (const listener of this.signal.listeners) listener({ type: 'abort' });
    }
  },
);
// Pull-based, single reader: what PDF.js's MessageHandler and text stream use.
define(
  'ReadableStream',
  class {
    constructor(source = {}, strategy = {}) {
      const queue = [];
      const waiting = [];
      const high = strategy.highWaterMark ?? 1;
      const size = strategy.size ?? (() => 1);
      let total = 0;
      let done = false;
      let failure;
      let pulling = false;
      const settle = () => {
        while (waiting.length) {
          if (queue.length) {
            const item = queue.shift();
            total -= item.size;
            waiting.shift().resolve({ value: item.value, done: false });
          } else if (failure !== undefined) waiting.shift().reject(failure);
          else if (done) waiting.shift().resolve({ value: undefined, done: true });
          else break;
        }
      };
      const controller = {
        get desiredSize() {
          return high - total;
        },
        enqueue(value) {
          const itemSize = size(value);
          queue.push({ value, size: itemSize });
          total += itemSize;
          settle();
        },
        close() {
          done = true;
          settle();
        },
        error(reason) {
          failure = reason ?? new Error('stream');
          settle();
        },
      };
      const started = Promise.resolve(source.start?.(controller));
      const pull = () => {
        if (pulling || done || failure !== undefined || !source.pull) return;
        pulling = true;
        started
          .then(() => source.pull(controller))
          .then(() => {
            pulling = false;
            if (waiting.length && !queue.length) pull();
          })
          .catch((error) => controller.error(error));
      };
      this.getReader = () => ({
        read: () => {
          const promise = new Promise((resolve, reject) => waiting.push({ resolve, reject }));
          settle();
          if (waiting.length) pull();
          return promise;
        },
        cancel: (reason) => {
          done = true;
          queue.length = 0;
          settle();
          return Promise.resolve(source.cancel?.(reason));
        },
        releaseLock() {},
      });
      this.cancel = (reason) => this.getReader().cancel(reason);
      this[Symbol.asyncIterator] = () => {
        const reader = this.getReader();
        return {
          next: () => reader.read(),
          return: () => reader.cancel().then(() => ({ done: true })),
        };
      };
    }
  },
);
define(
  'URL',
  class {
    constructor(href, base) {
      this.href = base && !/^[a-z]+:/i.test(href) ? String(base) + href : String(href);
      this.protocol = /^[a-z]+:/i.exec(this.href)?.[0] ?? '';
      this.origin = 'null';
    }
    toString() {
      return this.href;
    }
    static canParse(href) {
      return /^[a-z]+:/i.test(href);
    }
    static createObjectURL() {
      throw new Error('no_urls');
    }
  },
);

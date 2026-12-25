// API v1: exact integer ticks, explicit results, no ambient or host access.
// MicroDVD counts in frames: `{start}{end}text`, `|` is a line break, `{y:i}`-style codes stay in
// the text. Import only: an export request carries no frame rate.
const TICKS_PER_SECOND = 254016000000n;
const MAX_TICK = 170141183460469231731687303715884105727n;
const MAX_CUES = 3600;
// Lines are split at \n before; the text may hold any other character, U+2028 too.
const LINE = /^\{(\d{1,15})\}\{(\d{1,15})\}([^]*)$/;
const DEFAULT_STYLE = /^\{DEFAULT\}\{\}/;

class Rejection extends Error {
  constructor(code, location) {
    super();
    this.result = { status: 'error', error: { code, ...(location ? { location } : {}) } };
  }
}
function reject(code = 'invalid_input', location) { throw new Rejection(code, location); }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function shape(value, required, optional = []) {
  return isObject(value) && required.every((key) => Object.hasOwn(value, key))
    && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
}

// Frames per second as the host states it: a ratio between 1 and 240.
function checkRate(rate) {
  if (!shape(rate, ['numerator', 'denominator'])) reject();
  const { numerator, denominator } = rate;
  const part = (value) => Number.isInteger(value) && value > 0 && value <= 4294967295;
  if (!part(numerator) || !part(denominator) || numerator < denominator || numerator > denominator * 240) reject();
  return { numerator: BigInt(numerator), denominator: BigInt(denominator) };
}

// `{1}{1}23.976` states the rate the file was made for. A whole number or one decimal must be the
// chosen rate exactly; two or more decimals may be it rounded, as 23.976 is for 24000/1001.
function agrees(declared, { numerator, denominator }) {
  const [whole, fraction = ''] = declared.split('.');
  const scale = 10n ** BigInt(fraction.length);
  const stated = BigInt(whole + fraction);
  if (stated * denominator === numerator * scale) return true;
  return fraction.length >= 2 && stated === (2n * numerator * scale + denominator) / (2n * denominator);
}

function read(input) {
  const cues = [];
  let declared = null;
  let first = true;
  input.split('\n').forEach((raw, index) => {
    const line = index + 1;
    if (!raw.trim()) return;
    // It may stand before or after the stated rate.
    if (!cues.length && DEFAULT_STYLE.test(raw)) return;
    const match = LINE.exec(raw);
    if (!match) reject('invalid_input', { line });
    const [, start, end, text] = match;
    if (first) {
      first = false;
      if (start === end && (start === '0' || start === '1') && /^\s*\d/.test(text)) {
        if (!/^\d{1,3}(\.\d{1,6})?$/.test(text.trim())) reject('invalid_input', { line });
        declared = { value: text.trim(), line };
        return;
      }
    }
    if (BigInt(end) <= BigInt(start) || !text.replaceAll('|', '').trim()) reject('invalid_input', { line });
    if (cues.length === MAX_CUES) reject('unsupported_input', { line });
    cues.push({ start: BigInt(start), end: BigInt(end), text: text.replaceAll('|', '\n'), line });
  });
  if (!cues.length) reject('empty_input');
  return { cues, declared };
}

// A frame that is not a whole number of ticks is refused, never rounded.
function toTicks(frame, { numerator, denominator }, line) {
  const scaled = frame * denominator * TICKS_PER_SECOND;
  if (scaled % numerator !== 0n) reject('unsupported_input', { line });
  const ticks = scaled / numerator;
  if (ticks > MAX_TICK) reject('invalid_input', { line });
  return String(ticks);
}

function importFile(request) {
  if (request.target !== 'media-subtitle') reject('unsupported_input');
  if (typeof request.sourceLanguage !== 'string' || !request.sourceLanguage) reject();
  const { file } = request;
  if (!shape(file, ['filename', 'mediaType', 'data']) || typeof file.filename !== 'string'
      || typeof file.mediaType !== 'string') reject();
  if (file.data?.encoding !== 'text') reject('unsupported_input');
  if (!shape(file.data, ['encoding', 'content']) || typeof file.data.content !== 'string') reject();
  const rate = Object.hasOwn(request, 'frameRate') ? checkRate(request.frameRate) : null;
  const input = file.data.content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!input.trim()) reject('empty_input');
  // The file is read first, so that nobody is asked for a rate a broken file cannot use.
  const { cues, declared } = read(input);
  if (!rate) reject('frame_rate_required');
  if (declared && !agrees(declared.value, rate)) reject('invalid_input', { line: declared.line });
  const subtitles = cues.map((cue, index) => ({ id: `microdvd-${index + 1}`,
    startTime: toTicks(cue.start, rate, cue.line), endTime: toTicks(cue.end, rate, cue.line), text: cue.text }));
  return { target: 'media-subtitle', track: { subtitles } };
}

export default async function run(request) {
  try {
    if (!shape(request, ['target', 'file', 'sourceLanguage'], ['frameRate'])) {
      if (shape(request, ['language', 'artifact'])) reject('unsupported_input');
      reject();
    }
    return { status: 'ok', artifact: importFile(request) };
  } catch (error) {
    if (error instanceof Rejection) return error.result;
    throw error;
  }
}

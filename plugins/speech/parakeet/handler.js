// API v1: host.program alone, a program on this computer that reaches neither network nor files.
// ---- shared provider prelude (identical in every provider package; a test enforces it) ----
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
const filled = (value) => typeof value === 'string' && value.trim() !== '';
// A status becomes one of the closed codes. Neither the body nor anything sent is ever repeated.
function statusCode(status) {
  if (status === 400 || status === 413 || status === 415 || status === 422) return 'unsupported_input';
  if (status === 408 || status === 429 || status >= 500) return 'provider_unavailable';
  return 'provider_rejected';
}
// The promise rejects when the provider cannot be reached.
async function send(host, request) {
  let response;
  try { response = await host.http(request); } catch { reject('provider_unavailable'); }
  if (!isObject(response) || !Number.isInteger(response.status) || typeof response.body !== 'string') reject('provider_rejected');
  if (request.credential && (response.status === 401 || response.status === 403)) reject('key_refused');
  return response;
}
function parseBody(body) {
  try { return JSON.parse(body); } catch { return null; }
}
// `check` is the plugin's own test: it gets the settings and never a text or a sound.
function answer(work, check) {
  return async function run(request, host) {
    try {
      if (request?.operation === 'test') {
        if (!shape(request, ['operation', 'settings']) || !isObject(request.settings)) reject();
        await check(request.settings, host);
        return { status: 'ok', artifact: {} };
      }
      return { status: 'ok', artifact: await work(request, host) };
    } catch (error) {
      if (error instanceof Rejection) return error.result;
      throw error;
    }
  };
}
// ---- end of shared prelude ----
// ---- shared speech prelude (identical in the speech packages; a test enforces it) ----
const TICKS_PER_MILLISECOND = 254016000n;
function checkRequest(request) {
  if (!shape(request, ['audio', 'terms', 'settings'], ['language'])) reject();
  const { audio, terms, settings, language } = request;
  if (!shape(audio, ['id', 'mediaType', 'byteLength', 'durationTicks']) || !filled(audio.id)
      || audio.mediaType !== 'audio/wav' || typeof audio.durationTicks !== 'string'
      || !/^[1-9]\d{0,38}$/.test(audio.durationTicks)) reject();
  if (!Array.isArray(terms) || !terms.every((term) => typeof term === 'string') || !isObject(settings)
      || (language !== undefined && !filled(language))) reject();
}
// The primary subtag of the override in the settings, else of the request; none lets the provider detect.
function spokenLanguage(request) {
  const chosen = request.settings.language;
  const tag = filled(chosen) ? chosen.trim() : request.language;
  if (tag === undefined) return undefined;
  const primary = tag.split('-')[0].toLowerCase();
  if (['und', 'mul', 'zxx'].includes(primary)) return undefined;
  if (!/^[a-z]{2,3}$/.test(primary)) reject('unsupported_input');
  return primary;
}
// Seconds from a provider, rounded to whole milliseconds so that every format can write them.
function milliseconds(seconds) {
  if (typeof seconds !== 'number' || !(seconds >= 0) || seconds > 1e7) reject('provider_rejected');
  return Math.round(seconds * 1000);
}
function span(item, textKey) {
  if (!isObject(item) || typeof item[textKey] !== 'string') reject('provider_rejected');
  const start = milliseconds(item.start), end = milliseconds(item.end);
  if (end < start) reject('provider_rejected');
  return { start, end, text: item[textKey].trim() };
}
// Order by start, stay inside the audio, words inside their segment. A word belongs to the last
// segment that starts before its middle.
function segmentsOf(request, segments, words = []) {
  const limit = Number(BigInt(request.audio.durationTicks) / TICKS_PER_MILLISECOND);
  const ticks = (value) => String(BigInt(value) * TICKS_PER_MILLISECOND);
  const kept = segments.filter((segment) => segment.text && segment.start < limit)
    .sort((a, b) => a.start - b.start)
    .map((segment) => ({ ...segment, end: Math.max(Math.min(segment.end, limit), segment.start + 1), words: [] }));
  let at = 0;
  for (const word of words.filter((item) => item.text).sort((a, b) => a.start - b.start)) {
    while (at + 1 < kept.length && kept[at + 1].start <= (word.start + word.end) / 2) at++;
    const segment = kept[at];
    if (!segment) break;
    const within = (value) => Math.min(Math.max(value, segment.start), segment.end);
    segment.words.push({ start: within(word.start), end: within(word.end), text: word.text });
  }
  return kept.map((segment) => ({
    startTicks: ticks(segment.start), endTicks: ticks(segment.end), text: segment.text,
    ...(segment.speaker ? { speaker: segment.speaker } : {}),
    ...(segment.words.length ? { words: segment.words.map((word) => (
      { startTicks: ticks(word.start), endTicks: ticks(word.end), text: word.text })) } : {}),
  }));
}
// ---- end of speech prelude ----
// sherpa-onnx with NVIDIA's Parakeet TDT 0.6b v3: one JSON line with tokens and their seconds. The
// model hears the language by itself, so a language it does not know has to be refused here.
const LANGUAGES = 'bg cs da de el en es et fi fr hr hu it lt lv mt nl pl pt ro ru sk sl sv uk'.split(' ');
const MODEL = ['encoder', 'decoder', 'joiner'].map((part) => ({ before: `--${part}=`, model: `${part}.int8.onnx` }));
const PAUSE = 800;
const ENDS = /[.?!\u2026]["'\u201c\u201d\u2019\u00bb]?$/;
// A point after one of these ends no sentence.
const SHORT = /(^|\s)(\p{Lu}|\d{1,2}|[Dd]r|[Mm]r|[Mm]rs|[Mm]s|[Pp]rof|[Ss]t|[Nn]r|[Nn]o|ca|bzw|vs|etc|[zd]\.\s?[Bh]|M|Mme|Sr|Sra)\.$/u;

async function start(host, args) {
  let result;
  try { result = await host.program({ arguments: args }); } catch { reject('provider_unavailable'); }
  if (!isObject(result) || typeof result.stdout !== 'string') reject('provider_rejected');
  return result;
}

// A token that begins with a space begins a word; the others and the punctuation belong to it.
function wordsOf({ tokens, timestamps, durations }) {
  if (![tokens, timestamps, durations].every(Array.isArray) || timestamps.length !== tokens.length
      || durations.length !== tokens.length) reject('provider_rejected');
  const words = [];
  let apart = false;
  for (const [index, token] of tokens.entries()) {
    if (typeof token !== 'string') reject('provider_rejected');
    // Before a number the space is a token of its own.
    if (!token.trim()) {
      apart = true;
      continue;
    }
    const start = milliseconds(timestamps[index]), end = start + milliseconds(durations[index]);
    const last = words[words.length - 1];
    if (last && !apart && !/^\s/.test(token)) {
      last.text += token.trimEnd();
      // Punctuation has a time of its own, and it is not spoken.
      if (/[\p{L}\p{N}]/u.test(token)) last.end = Math.max(last.end, end);
    } else words.push({ start, end, text: token.trim() });
    apart = false;
  }
  return words;
}

// The model gives one text without borders: a sentence or a longer pause ends a segment.
function sentences(words) {
  const segments = [];
  let open = null;
  for (const word of words) {
    if (open && (word.start - open.end >= PAUSE || (ENDS.test(open.text) && !SHORT.test(open.text)))) open = null;
    if (open) {
      open.text += ` ${word.text}`;
      open.end = Math.max(open.end, word.end);
    } else {
      open = { ...word };
      segments.push(open);
    }
  }
  return segments;
}

async function transcribe(request, host) {
  checkRequest(request);
  const language = spokenLanguage(request);
  if (language && !LANGUAGES.includes(language)) reject('unsupported_input');
  const { code, stdout } = await start(host, [
    ...MODEL, { before: '--tokens=', model: 'tokens.txt' }, '--model-type=nemo_transducer', '--num-threads=4',
    '--print-args=false', { audio: request.audio.id },
  ]);
  if (code !== 0) reject('provider_rejected');
  const line = stdout.split('\n').map((item) => item.trim()).filter((item) => item.startsWith('{')).pop();
  const heard = parseBody(line ?? '');
  if (!isObject(heard) || typeof heard.text !== 'string') reject('provider_rejected');
  const words = wordsOf(heard);
  if (!words.length && filled(heard.text)) reject('provider_rejected');
  return { segments: segmentsOf(request, sentences(words), words) };
}

// It starts and says what it is. The model was checked when it was loaded.
async function check(_settings, host) {
  const { stdout, stderr = '' } = await start(host, ['--help']);
  if (!/sherpa-onnx/i.test(stdout + stderr)) reject('provider_rejected');
}

export default answer(transcribe, check);

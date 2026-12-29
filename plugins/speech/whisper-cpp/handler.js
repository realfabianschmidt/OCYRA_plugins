// API v1: the only network access is host.http, here to a program on this computer. Nothing leaves it.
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
// whisper.cpp's server, POST /inference with verbose_json: segments and words in seconds. The model is
// the one the server was started with.
const PORTS = ['8080', '8178'];
const LANGUAGES = ('af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu ha haw he hi hr '
  + 'ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt '
  + 'ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo yue zh').split(' ');
const ALIASES = { nb: 'no', jv: 'jw', fil: 'tl', cmn: 'zh' };
const MAX_PROMPT_CHARS = 600;

// Whisper takes known names and words as text that came before. Too much of it is cut from the front.
function promptOf(terms) {
  let prompt = '';
  for (const term of terms.map((item) => item.trim()).filter(Boolean)) {
    const longer = prompt ? `${prompt}, ${term}` : term;
    if (longer.length > MAX_PROMPT_CHARS) break;
    prompt = longer;
  }
  return prompt;
}

// The server splits words into tokens: only one that begins with a space begins a word. Scripts
// without spaces keep every token, so that a line can still be cut inside a sentence.
const SPACELESS = /^[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;
function wordsOf(segment) {
  if (!Array.isArray(segment.words)) return [];
  const words = [];
  for (const token of segment.words) {
    if (!isObject(token) || typeof token.word !== 'string') reject('provider_rejected');
    if (typeof token.start !== 'number' || typeof token.end !== 'number') return [];
    if (!token.word.trim()) continue;
    const start = milliseconds(token.start), end = Math.max(milliseconds(token.end), start);
    const last = words[words.length - 1];
    if (last && !/^\s/.test(token.word) && !SPACELESS.test(token.word)) {
      last.text += token.word.trimEnd();
      last.end = Math.max(last.end, end);
    } else words.push({ start, end, text: token.word.trim() });
  }
  // A character that spans two tokens arrives broken; then the text alone is right.
  return words.some((word) => word.text.includes('\ufffd')) ? [] : words;
}

async function transcribe(request, host) {
  checkRequest(request);
  const { port = PORTS[0] } = request.settings;
  if (!PORTS.includes(port)) reject();
  const spoken = spokenLanguage(request);
  const language = spoken && (ALIASES[spoken] ?? spoken);
  if (language && !LANGUAGES.includes(language)) reject('unsupported_input');
  const prompt = promptOf(request.terms);
  const response = await send(host, {
    url: `http://127.0.0.1:${port}/inference`, method: 'POST',
    multipart: [
      { name: 'response_format', text: 'verbose_json' },
      { name: 'language', text: language ?? 'auto' },
      ...(prompt ? [{ name: 'prompt', text: prompt }] : []),
      { name: 'file', audio: request.audio.id },
    ],
  });
  if (response.status !== 200) reject(statusCode(response.status));
  const body = parseBody(response.body);
  if (!isObject(body) || !Array.isArray(body.segments) || (!body.segments.length && filled(body.text))) {
    reject('provider_rejected');
  }
  const spans = body.segments.map((item) => span(item, 'text'));
  const words = body.segments.flatMap(wordsOf);
  return { segments: segmentsOf(request, spans, words) };
}

// Something else often listens on 8080, so the server has to say who it is: its page names whisper, and
// newer ones answer /health, with 503 while the model is still loading.
async function check({ port = PORTS[0] }, host) {
  if (!PORTS.includes(port)) reject();
  const ask = (path) => send(host, { url: `http://127.0.0.1:${port}${path}`, method: 'GET' });
  const page = await ask('/');
  if (page.status === 200 && /whisper/i.test(page.body)) return;
  const health = await ask('/health');
  if (health.status === 503) reject('provider_unavailable');
  if (health.status !== 200 || parseBody(health.body)?.status !== 'ok') reject('provider_rejected');
}

export default answer(transcribe, check);

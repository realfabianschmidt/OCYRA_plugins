// API v1: the only network access is host.http; the host adds the key, the plugin never sees it.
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
  return response;
}
function parseBody(body) {
  try { return JSON.parse(body); } catch { return null; }
}
function answer(work) {
  return async function run(request, host) {
    try {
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
// OpenAI, POST /v1/audio/transcriptions with whisper-1: the model that returns word and segment
// times and takes a prompt.
const URL_TRANSCRIPTIONS = 'https://api.openai.com/v1/audio/transcriptions';
const MODELS = ['whisper-1'];
// The prompt limit is 224 tokens. A token is at least one byte, so this many bytes always fit.
const MAX_PROMPT_BYTES = 224;
// 429 is also how OpenAI says that money or a spend limit ran out.
const SPENT = ['insufficient_quota', 'credit_balance_exhausted', 'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded'];

function promptOf(terms) {
  let prompt = '', bytes = 0;
  for (const term of terms) {
    let size = prompt ? 2 : 0;
    for (const character of term.trim()) {
      const point = character.codePointAt(0);
      size += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    }
    if (!term.trim() || bytes + size > MAX_PROMPT_BYTES) continue;
    prompt += `${prompt ? ', ' : ''}${term.trim()}`;
    bytes += size;
  }
  return prompt;
}

async function transcribe(request, host) {
  checkRequest(request);
  const { model = 'whisper-1' } = request.settings;
  if (!MODELS.includes(model)) reject();
  const spoken = spokenLanguage(request);
  const language = spoken === 'nb' ? 'no' : spoken;
  const prompt = promptOf(request.terms);
  const response = await send(host, {
    url: URL_TRANSCRIPTIONS, method: 'POST', credential: 'apiKey',
    multipart: [
      { name: 'model', text: model },
      { name: 'response_format', text: 'verbose_json' },
      { name: 'timestamp_granularities[]', text: 'word' },
      { name: 'timestamp_granularities[]', text: 'segment' },
      ...(language ? [{ name: 'language', text: language }] : []),
      ...(prompt ? [{ name: 'prompt', text: prompt }] : []),
      { name: 'file', audio: request.audio.id },
    ],
  });
  const body = parseBody(response.body);
  if (response.status !== 200) {
    if (response.status === 429 && SPENT.includes(body?.error?.code)) reject('provider_rejected');
    reject(statusCode(response.status));
  }
  if (!isObject(body) || !Array.isArray(body.segments) || (body.words !== undefined && !Array.isArray(body.words))) {
    reject('provider_rejected');
  }
  // `language` in the answer is an English name, not a tag, so none is passed on.
  return { segments: segmentsOf(request, body.segments.map((item) => span(item, 'text')),
    (body.words ?? []).map((item) => span(item, 'word'))) };
}

export default answer(transcribe);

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
// Mistral, POST /v1/audio/transcriptions with Voxtral Transcribe 3: segment times and speaker
// labels, no word times.
const URL_TRANSCRIPTIONS = 'https://api.mistral.ai/v1/audio/transcriptions';
const URL_MODELS = 'https://api.mistral.ai/v1/models';
const MODELS = ['voxtral-mini-transcribe-3', 'voxtral-small-transcribe-3'];
const LANGUAGES = ('ar bn bg my yue ca zh cs da nl en et tl fi fr de el gu hi hu is id it ja kn km ko lv lt lb mk ms '
  + 'ml mt mr no or fa pl pt pa ro ru sr sk sl es sv ta te th tr uk vi').split(' ');
const ALIASES = { nb: 'no', nn: 'no', fil: 'tl' };
const MAX_BIAS = 100;
// Spend limit codes of the error glossary; waiting does not clear them soon.
const SPENT = ['2300', '2309', '2310', '2311', '2312', '2313'];

const label = (value) => (typeof value === 'string' && value.trim() && value.length <= 64
  && !/[\u0000-\u001f\u007f-\u009f]/.test(value) ? value : undefined);

async function transcribe(request, host) {
  checkRequest(request);
  const { model = MODELS[0], diarize = true } = request.settings;
  if (!MODELS.includes(model) || typeof diarize !== 'boolean') reject();
  const spoken = spokenLanguage(request);
  const language = spoken && (ALIASES[spoken] ?? spoken);
  if (language && !LANGUAGES.includes(language)) reject('unsupported_input');
  const bias = request.terms.map((term) => term.trim()).filter(Boolean).slice(0, MAX_BIAS);
  const response = await send(host, {
    url: URL_TRANSCRIPTIONS, method: 'POST', credential: 'apiKey',
    multipart: [
      { name: 'model', text: model },
      { name: 'timestamp_granularities', text: 'segment' },
      ...(diarize ? [{ name: 'diarize', text: 'true' }] : []),
      ...(language ? [{ name: 'language', text: language }] : []),
      ...bias.map((term) => ({ name: 'context_bias', text: term })),
      { name: 'file', audio: request.audio.id },
    ],
  });
  const body = parseBody(response.body);
  if (response.status !== 200) {
    if (SPENT.includes(body?.code)) reject('provider_rejected');
    reject(statusCode(response.status));
  }
  // Text without a single timed segment cannot be placed on the timeline.
  if (!isObject(body) || !Array.isArray(body.segments) || (!body.segments.length && filled(body.text))) {
    reject('provider_rejected');
  }
  const segments = segmentsOf(request, body.segments.map((item) => ({
    ...span(item, 'text'), speaker: label(item.speaker_id),
  })));
  const detected = !language && typeof body.language === 'string' && /^[a-z]{2,3}$/.test(body.language)
    ? body.language : undefined;
  return { ...(detected ? { language: detected } : {}), segments };
}

// The list of models costs nothing. The key has to open it; what it names is not read as a promise.
async function check(settings, host) {
  const response = await send(host, { url: URL_MODELS, method: 'GET', credential: 'apiKey' });
  if (response.status !== 200) reject(statusCode(response.status));
  if (!Array.isArray(parseBody(response.body)?.data)) reject('provider_rejected');
}

export default answer(transcribe, check);

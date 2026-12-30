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
// sherpa-onnx: pyannote's model hears where somebody speaks, WeSpeaker's whether it is the same voice,
// and the program groups them. It prints "0.470 -- 8.401 speaker_00" for every turn.
const TICKS_PER_MILLISECOND = 254016000n;
// Every voice of the program's own four samples is told apart at this distance, and none invented.
const DISTANCE = '0.8';
// The first model hears ten seconds at a time. Moving on by two instead of one halves the time and
// loses few turns, which counts from half an hour on.
const LONG = 30 * 60 * 1000;
const TURN = /^(\d+(?:\.\d+)?) -- (\d+(?:\.\d+)?) (speaker_\d+)$/;

async function start(host, args) {
  let result;
  try { result = await host.program({ arguments: args }); } catch { reject('provider_unavailable'); }
  if (!isObject(result) || typeof result.stdout !== 'string') reject('provider_rejected');
  return result;
}

async function listen(request, host) {
  if (!shape(request, ['audio', 'settings'], ['speakers']) || !isObject(request.settings)) reject();
  const { audio, speakers } = request;
  if (!shape(audio, ['id', 'mediaType', 'byteLength', 'durationTicks']) || !filled(audio.id)
      || audio.mediaType !== 'audio/wav' || typeof audio.durationTicks !== 'string'
      || !/^[1-9]\d{0,38}$/.test(audio.durationTicks)
      || (speakers !== undefined && !(Number.isInteger(speakers) && speakers >= 2))) reject();
  const limit = Number(BigInt(audio.durationTicks) / TICKS_PER_MILLISECOND);
  const { code, stdout } = await start(host, [
    { before: '--segmentation.pyannote-model=', model: 'segmentation.onnx' }, { before: '--embedding.model=', model: 'embedding.onnx' },
    `--segmentation.pyannote-window-shift-ratio=${limit > LONG ? '0.2' : '0.1'}`,
    speakers === undefined ? `--clustering.cluster-threshold=${DISTANCE}` : `--clustering.num-clusters=${speakers}`,
    '--segmentation.num-threads=4', '--embedding.num-threads=4', '--print-args=false', { audio: audio.id },
  ]);
  // It says "Started" before the turns, also when nobody speaks.
  if (code !== 0 || !/^Started\s*$/m.test(stdout)) reject('provider_rejected');
  const ticks = (value) => String(BigInt(value) * TICKS_PER_MILLISECOND);
  const turns = stdout.split('\n').map((line) => TURN.exec(line.trim())).filter(Boolean)
    .map(([, from, to, speaker]) => ({ from: Math.round(from * 1000), to: Math.min(Math.round(to * 1000), limit), speaker }))
    .filter((turn) => turn.to > turn.from)
    .sort((a, b) => a.from - b.from)
    .map(({ from, to, speaker }) => ({ startTicks: ticks(from), endTicks: ticks(to), speaker }));
  return { turns };
}

// It starts and says what it is. The models were checked when they were loaded.
async function check(_settings, host) {
  const { stdout, stderr = '' } = await start(host, ['--help']);
  if (!/sherpa-onnx/i.test(stdout + stderr)) reject('provider_rejected');
}

export default answer(listen, check);

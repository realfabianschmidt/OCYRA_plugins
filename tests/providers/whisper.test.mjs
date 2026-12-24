import assert from 'node:assert/strict';
import test from 'node:test';
import run from '../../plugins/speech/whisper/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const MS = 254016000n;
const at = (ms) => String(BigInt(ms) * MS);
const word = (start, end, text) => ({ startTicks: at(start), endTicks: at(end), text });
const request = (extra = {}) => ({ ...fixture('speech.request.json'), ...extra });
const ok = (body) => ({ status: 200, body });

test('the form carries the audio by name, word and segment times and the terms as prompt', async () => {
  const fake = host([ok(fixture('whisper.response.json'))]);
  const result = await run(request(), fake);
  assert.deepEqual(fake.seen, [{ url: 'https://api.openai.com/v1/audio/transcriptions', method: 'POST', credential: 'apiKey',
    multipart: [{ name: 'model', text: 'whisper-1' }, { name: 'response_format', text: 'verbose_json' },
      { name: 'timestamp_granularities[]', text: 'word' }, { name: 'timestamp_granularities[]', text: 'segment' },
      { name: 'language', text: 'en' }, { name: 'prompt', text: 'Northwind, Alder Creek Design' },
      { name: 'file', audio: 'audio-1' }] }]);
  // The second segment ends after the 10 s of audio and is cut there; a word stays in its segment.
  assert.deepEqual(result, { status: 'ok', artifact: { segments: [
    { startTicks: at(0), endTicks: at(1600), text: 'Hello world.', words: [word(100, 500, 'Hello'), word(500, 1600, 'world')] },
    { startTicks: at(1600), endTicks: at(10000), text: 'Second line.', words: [word(1600, 2000, 'Second'), word(2000, 2000, 'line')] },
  ] } });
});

test('language override, detection and a long list of terms', async () => {
  const body = ok({ text: '', segments: [] });
  const sent = async (extra) => {
    const fake = host([body]);
    assert.deepEqual(await run(request(extra), fake), { status: 'ok', artifact: { segments: [] } });
    return Object.fromEntries(fake.seen[0].multipart.map((part) => [part.name, part.text]));
  };
  assert.equal((await sent({ settings: { language: 'de-CH' } })).language, 'de');
  assert.equal((await sent({ settings: { language: '' }, language: 'nb-NO' })).language, 'no');
  assert.equal((await sent({ language: undefined })).language, undefined);
  assert.equal((await sent({ language: 'und' })).language, undefined);
  const long = await sent({ terms: ['x'.repeat(200), '漢'.repeat(100), 'short'] });
  assert.equal(long.prompt, `${'x'.repeat(200)}, short`);
  assert.ok(Buffer.byteLength(long.prompt) <= 224);
});

test('empty, blank, late and zero-length segments', async () => {
  const result = await run(request(), host([ok({ segments: [
    { start: 3, end: 3, text: 'now' }, { start: 1, end: 2, text: '  ' }, { start: 11, end: 12, text: 'after the end' },
    { start: 9.9999, end: 10, text: 'last' }, { start: 2, end: 2.5, text: 'first' }] })]));
  assert.deepEqual(result.artifact.segments.map((item) => [item.text, item.startTicks, item.endTicks]),
    [['first', at(2000), at(2500)], ['now', at(3000), at(3001)]]);
});

test('HTTP errors, unreachable and malformed answers become closed codes without content', async () => {
  const call = (response) => run(request({ terms: ['SECRET-TEXT'] }), host([response]));
  for (const [status, type, code] of [[401, 'invalid_api_key', 'provider_rejected'], [403, null, 'provider_rejected'],
    [429, 'rate_limit_exceeded', 'provider_unavailable'], [429, 'credit_balance_exhausted', 'provider_rejected'],
    [429, 'project_spend_limit_exceeded', 'provider_rejected'], [413, null, 'unsupported_input'],
    [400, 'unsupported_language', 'unsupported_input'], [500, null, 'provider_unavailable'], [503, null, 'provider_unavailable']]) {
    const result = await call({ status, body: { error: { code: type, message: 'sk-test SECRET-TEXT' } } });
    assert.deepEqual(result, failure(code), `${status} ${type}`);
    assert.doesNotMatch(JSON.stringify(result), SECRETS);
  }
  assert.deepEqual(await call({ status: 429, body: '<html>' }), failure('provider_unavailable'));
  assert.deepEqual(await call(new Error('cancelled sk-test')), failure('provider_unavailable'));
  for (const body of ['', 'null', '[]', {}, { segments: 1 }, { segments: [], words: 'x' }, { segments: [null] },
    { segments: [{ start: '0', end: 1, text: 'x' }] }, { segments: [{ start: -1, end: 1, text: 'x' }] },
    { segments: [{ start: 2, end: 1, text: 'x' }] }, { segments: [{ start: 0, end: 1e300, text: 'x' }] },
    { segments: [{ start: 0, end: 1 }] }, { segments: [], words: [{ start: 0, end: 1 }] }])
    assert.deepEqual(await call(ok(body)), failure('provider_rejected'), JSON.stringify(body));
});

test('hostile requests and settings are refused before any call', async () => {
  const good = request();
  for (const [hostile, code] of [[null, 'invalid_input'], [{ operation: 'test' }, 'invalid_input'],
    [request({ extra: 1 }), 'invalid_input'], [request({ terms: [1] }), 'invalid_input'],
    [request({ audio: { ...good.audio, mediaType: 'audio/mp3' } }), 'invalid_input'],
    [request({ audio: { ...good.audio, durationTicks: '-1' } }), 'invalid_input'],
    [request({ settings: { model: 'evil' } }), 'invalid_input'],
    [request({ settings: { language: 'english' } }), 'unsupported_input']]) {
    const fake = host([ok({ segments: [] })]);
    assert.deepEqual(await run(hostile, fake), failure(code), JSON.stringify(hostile));
    assert.equal(fake.seen.length, 0);
  }
});

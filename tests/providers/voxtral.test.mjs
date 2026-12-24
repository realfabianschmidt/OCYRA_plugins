import assert from 'node:assert/strict';
import test from 'node:test';
import run from '../../plugins/speech/voxtral/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const MS = 254016000n;
const at = (ms) => String(BigInt(ms) * MS);
const request = (extra = {}) => ({ ...fixture('speech.request.json'), ...extra });
const ok = (body) => ({ status: 200, body });
const parts = (sent, name) => sent.multipart.filter((part) => part.name === name).map((part) => part.text);

test('the form asks for segments and speakers and biases by the terms; labels come back', async () => {
  const fake = host([ok(fixture('voxtral.response.json'))]);
  const result = await run(request(), fake);
  assert.deepEqual(fake.seen, [{ url: 'https://api.mistral.ai/v1/audio/transcriptions', method: 'POST', credential: 'apiKey',
    multipart: [{ name: 'model', text: 'voxtral-mini-transcribe-3' }, { name: 'timestamp_granularities', text: 'segment' },
      { name: 'diarize', text: 'true' }, { name: 'language', text: 'en' }, { name: 'context_bias', text: 'Northwind' },
      { name: 'context_bias', text: 'Alder Creek Design' }, { name: 'file', audio: 'audio-1' }] }]);
  assert.deepEqual(result, { status: 'ok', artifact: { segments: [
    { startTicks: at(0), endTicks: at(1600), text: 'Hello world.', speaker: 'speaker_1' },
    { startTicks: at(1400), endTicks: at(3200), text: 'Hi there.', speaker: 'speaker_2' },
  ] } });
});

test('small model, no diarization, detection, aliases and at most 100 terms', async () => {
  const fake = host([ok({ text: 'x', language: 'fr', segments: [{ text: 'x', start: 0, end: 1, speaker_id: null }] })]);
  const result = await run(request({ language: undefined, terms: Array.from({ length: 150 }, (_, i) => `t${i}`),
    settings: { model: 'voxtral-small-transcribe-3', diarize: false } }), fake);
  assert.deepEqual(parts(fake.seen[0], 'model'), ['voxtral-small-transcribe-3']);
  assert.deepEqual([parts(fake.seen[0], 'diarize'), parts(fake.seen[0], 'language')], [[], []]);
  assert.equal(parts(fake.seen[0], 'context_bias').length, 100);
  assert.deepEqual(result.artifact, { language: 'fr', segments: [{ startTicks: at(0), endTicks: at(1000), text: 'x' }] });
  const norwegian = host([ok({ text: '', language: 'en', segments: [] })]);
  assert.deepEqual(await run(request({ language: 'nn' }), norwegian), { status: 'ok', artifact: { segments: [] } });
  assert.deepEqual(parts(norwegian.seen[0], 'language'), ['no']);
});

test('HTTP errors, unreachable and malformed answers become closed codes without content', async () => {
  const call = (response) => run(request({ terms: ['SECRET-TEXT'] }), host([response]));
  for (const [status, code, expected] of [[401, null, 'provider_rejected'], [402, '2300', 'provider_rejected'],
    [429, '1300', 'provider_unavailable'], [429, '2313', 'provider_rejected'], [400, null, 'unsupported_input'],
    [413, null, 'unsupported_input'], [422, null, 'unsupported_input'], [500, null, 'provider_unavailable'],
    [504, null, 'provider_unavailable']]) {
    const result = await call({ status, body: { code, detail: 'sk-test SECRET-TEXT' } });
    assert.deepEqual(result, failure(expected), `${status} ${code}`);
    assert.doesNotMatch(JSON.stringify(result), SECRETS);
  }
  assert.deepEqual(await call(new Error('sk-test')), failure('provider_unavailable'));
  for (const body of ['', 'null', {}, { segments: 'x' }, { text: 'words', segments: [] }, { segments: [null] },
    { segments: [{ text: 'x', start: null, end: null }] }, { segments: [{ text: 'x', start: 1, end: 0 }] }])
    assert.deepEqual(await call(ok(body)), failure('provider_rejected'), JSON.stringify(body));
  const odd = await call(ok({ segments: [{ text: 'x', start: 0, end: 1, speaker_id: 'a\nb' }] }));
  assert.equal(odd.artifact.segments[0].speaker, undefined);
});

test('unsupported languages and hostile requests are refused before any call', async () => {
  for (const [hostile, code] of [[null, 'invalid_input'], [request({ language: 'he' }), 'unsupported_input'],
    [request({ settings: { language: 'xx-YY' } }), 'unsupported_input'], [request({ settings: { model: 'other' } }), 'invalid_input'],
    [request({ settings: { diarize: 'true' } }), 'invalid_input'], [request({ audio: {} }), 'invalid_input']]) {
    const fake = host([ok({ segments: [] })]);
    assert.deepEqual(await run(hostile, fake), failure(code), JSON.stringify(hostile));
    assert.equal(fake.seen.length, 0);
  }
});

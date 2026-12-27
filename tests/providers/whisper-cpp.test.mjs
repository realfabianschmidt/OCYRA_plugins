import assert from 'node:assert/strict';
import test from 'node:test';
import run from '../../plugins/speech/whisper-cpp/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const MS = 254016000n;
const at = (ms) => String(BigInt(ms) * MS);
const request = (extra = {}) => ({ ...fixture('speech.request.json'), ...extra });
const ok = (body) => ({ status: 200, body });
const part = (sent, name) => sent.multipart.find((item) => item.name === name)?.text;
const answer = (words, text = words.map((word) => word.word).join('')) => ok({ text, segments: [{ text, start: 0, end: 2, words }] });
const word = (text, start, end) => ({ word: text, start, end, probability: 1 });

test('a real answer of the server becomes segments with whole words', async () => {
  const fake = host([ok(fixture('whisper-cpp.response.json'))]);
  const { status, artifact } = await run(request(), fake);
  assert.equal(status, 'ok');
  assert.deepEqual(fake.seen, [{ url: 'http://127.0.0.1:8080/inference', method: 'POST', multipart: [
    { name: 'response_format', text: 'verbose_json' }, { name: 'language', text: 'en' },
    { name: 'prompt', text: 'Northwind, Alder Creek Design' }, { name: 'file', audio: 'audio-1' }] }]);
  assert.equal(artifact.segments[0].text, 'Welcome to the harbor of Hamburg. Every morning, the');
  for (const segment of artifact.segments) {
    assert.equal(segment.words.map((item) => item.text).join(' '), segment.text);
    assert.ok(segment.words.every((item) => BigInt(item.startTicks) >= BigInt(segment.startTicks)
      && BigInt(item.endTicks) <= BigInt(segment.endTicks) && BigInt(item.startTicks) <= BigInt(item.endTicks)));
  }
});

test('the other port, detection, aliases and a bounded prompt', async () => {
  const fake = host([ok({ text: '', segments: [] })]);
  assert.deepEqual(await run(request({ language: undefined, terms: Array.from({ length: 200 }, (_, i) => `term number ${i}`),
    settings: { port: '8178' } }), fake), { status: 'ok', artifact: { segments: [] } });
  assert.equal(fake.seen[0].url, 'http://127.0.0.1:8178/inference');
  assert.equal(part(fake.seen[0], 'language'), 'auto');
  assert.ok(part(fake.seen[0], 'prompt').length <= 600 && part(fake.seen[0], 'prompt').startsWith('term number 0, '));
  const norwegian = host([ok({ text: '', segments: [] })]);
  await run(request({ language: 'nb-NO', terms: [] }), norwegian);
  assert.deepEqual([part(norwegian.seen[0], 'language'), part(norwegian.seen[0], 'prompt')], ['no', undefined]);
});

test('scripts without spaces keep each token but punctuation, and broken or untimed words are left out', async () => {
  const words = async (list) => (await run(request(), host([answer(list)]))).artifact.segments[0].words;
  assert.deepEqual((await words([word('今日', 0, 0.5), word('は', 0.5, 0.7), word('。', 0.7, 0.8)])).map((item) => item.text), ['今日', 'は。']);
  assert.deepEqual(await words([word(' Fahr', 0, 0.5), word('rad', 0.5, 0.9), word('.', 0.9, 1)]),
    [{ startTicks: at(0), endTicks: at(1000), text: 'Fahrrad.' }]);
  assert.equal(await words([word(' a', 0, 0.5), word('\ufffd', 0.5, 0.9)]), undefined);
  assert.equal(await words([{ word: ' a', probability: 1 }]), undefined);
});

test('a server that is away, errors and malformed answers become closed codes without content', async () => {
  const call = (response) => run(request({ terms: ['SECRET-TEXT'] }), host([response]));
  assert.deepEqual(await call(new Error('sk-test')), failure('provider_unavailable'));
  for (const [status, code] of [[400, 'unsupported_input'], [404, 'provider_rejected'], [500, 'provider_unavailable'], [503, 'provider_unavailable']]) {
    const result = await call({ status, body: { error: 'SECRET-TEXT' } });
    assert.deepEqual(result, failure(code));
    assert.doesNotMatch(JSON.stringify(result), SECRETS);
  }
  for (const body of ['no json', {}, { text: 'x', segments: [] }, { text: 'x', segments: [{ text: 'x', start: 2, end: 1 }] },
    { text: 'x', segments: [{ text: 'x', start: 0, end: 1, words: [7] }] }])
    assert.deepEqual(await call(ok(body)), failure('provider_rejected'), JSON.stringify(body));
  for (const [hostile, code] of [[null, 'invalid_input'], [request({ settings: { port: '22' } }), 'invalid_input'],
    [request({ language: 'tlh' }), 'unsupported_input']]) {
    const fake = host([]);
    assert.deepEqual(await run(hostile, fake), failure(code));
    assert.equal(fake.seen.length, 0);
  }
});

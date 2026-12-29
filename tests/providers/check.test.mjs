// The plugins' own test, asked by the button "Test": settings go in, never a text, a sound or a key.
import assert from 'node:assert/strict';
import test from 'node:test';
import deepl from '../../plugins/translation/deepl/handler.js';
import ollama from '../../plugins/translation/ollama/handler.js';
import voxtral from '../../plugins/speech/voxtral/handler.js';
import whisper from '../../plugins/speech/whisper-cpp/handler.js';
import { failure, host } from './host.mjs';

const works = { status: 'ok', artifact: {} };
const check = async (run, settings, ...responses) => {
  const fake = host(responses);
  const result = await run({ operation: 'test', settings }, fake);
  return { result, sent: fake.seen.map(({ url, method, credential, body, multipart }) => {
    assert.ok(method === 'GET' && body === undefined && multipart === undefined);
    return credential ? `${credential} ${url}` : url;
  }) };
};
const answer = async (...given) => (await check(...given)).result;

test('nobody there, a refused key and a missing model are told apart', async () => {
  for (const run of [deepl, ollama, voxtral, whisper]) assert.deepEqual(await answer(run, {}), failure('provider_unavailable'));
  for (const run of [deepl, voxtral]) for (const status of [401, 403]) {
    assert.deepEqual(await answer(run, {}, { status, body: {} }), failure('key_refused'));
  }
  const models = { status: 200, body: { models: [{ name: 'qwen3:8b' }] } };
  assert.deepEqual(await answer(ollama, { model: 'qwen3:8b' }, models), works);
  assert.deepEqual(await answer(ollama, { model: '' }, models), works);
  assert.deepEqual(await answer(ollama, { model: 'other' }, models), failure('model_missing'));
  assert.deepEqual(await answer(ollama, {}, { status: 200, body: { models: [] } }), failure('model_missing'));
});

test('DeepL asks the chosen plan what is left, Voxtral only opens its list', async () => {
  const usage = (used) => ({ status: 200, body: { character_count: used, character_limit: 500 } });
  assert.deepEqual(await check(deepl, { plan: 'pro' }, usage(10)), { result: works, sent: ['apiKey https://api.deepl.com/v2/usage'] });
  assert.deepEqual(await answer(deepl, {}, usage(500)), failure('provider_rejected'));
  assert.deepEqual(await check(voxtral, {}, { status: 200, body: { data: [] } }),
    { result: works, sent: ['apiKey https://api.mistral.ai/v1/models'] });
});

test('whisper.cpp says who it is, by its page or its health; another program on the port does not pass', async () => {
  const page = { status: 200, body: '<title>Whisper.cpp Server</title>' }, other = { status: 200, body: '<title>Jenkins</title>' };
  assert.deepEqual(await check(whisper, { port: '8178' }, page), { result: works, sent: ['http://127.0.0.1:8178/'] });
  assert.deepEqual(await answer(whisper, {}, other, { status: 200, body: { status: 'ok' } }), works);
  assert.deepEqual(await answer(whisper, {}, other, { status: 503, body: {} }), failure('provider_unavailable'));
  assert.deepEqual(await answer(whisper, {}, other, { status: 404, body: '' }), failure('provider_rejected'));
});

test('a test with anything else in it is refused', async () => {
  for (const run of [deepl, ollama, voxtral, whisper]) {
    assert.deepEqual(await run({ operation: 'test', settings: {}, units: [] }, host([])), failure('invalid_input'));
    assert.deepEqual(await run({ operation: 'test' }, host([])), failure('invalid_input'));
  }
});

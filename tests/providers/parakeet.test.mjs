import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import run from '../../plugins/speech/parakeet/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const MS = 254016000n;
const at = (ms) => String(BigInt(ms) * MS);
const real = readFileSync(new URL('../fixtures/providers/parakeet.stdout.txt', import.meta.url), 'utf8');
const request = (extra = {}) => ({ ...fixture('speech.request.json'), ...extra });
const ran = (stdout, code = 0) => ({ code, stdout, stderr: '' });
// One token each 100 ms, unless it says when.
const said = (...tokens) => ran(JSON.stringify({ text: tokens.map((one) => [one].flat()[0]).join('').trim(),
  tokens: tokens.map((one) => [one].flat()[0]), timestamps: tokens.map((one, index) => [one].flat()[1] ?? index / 10),
  durations: tokens.map(() => 0.1) }));
const texts = async (...tokens) => (await run(request(), host([], [], [said(...tokens)]))).artifact.segments.map((item) => item.text);

test('a real answer becomes one sentence with whole words, and no path is ever named', async () => {
  const fake = host([], [], [ran(real)]);
  const { status, artifact } = await run(request({ language: 'de-AT' }), fake);
  assert.equal(status, 'ok');
  assert.deepEqual(fake.ran, [{ arguments: [
    { before: '--encoder=', model: 'encoder.int8.onnx' }, { before: '--decoder=', model: 'decoder.int8.onnx' },
    { before: '--joiner=', model: 'joiner.int8.onnx' }, { before: '--tokens=', model: 'tokens.txt' },
    '--model-type=nemo_transducer', '--num-threads=4', '--print-args=false', { audio: 'audio-1' }] }]);
  assert.deepEqual(artifact.segments.map((item) => item.text), ['Alles hat ein Ende, nur die Wurst hat zwei.']);
  const [{ words, startTicks, endTicks }] = artifact.segments;
  assert.equal(words.map((item) => item.text).join(' '), artifact.segments[0].text);
  // "Ende," is spoken until its last letter, not until the comma.
  assert.deepEqual(words[3], { startTicks: at(800), endTicks: at(1120), text: 'Ende,' });
  assert.deepEqual([startTicks, endTicks], [at(0), at(2560)]);
});

test('sentences and long pauses part the text; numbers, names and abbreviations do not', async () => {
  assert.deepEqual(await texts(' Yes', '.', ' No', '?', ' Well'), ['Yes.', 'No?', 'Well']);
  assert.deepEqual(await texts(' for', ' ', '2', '0', ' years', ' in', ' ', '1', '9', '6', '2', '.', ' Then'), ['for 20 years in 1962.', 'Then']);
  assert.deepEqual(await texts(' Dr', '.', ' Meyer', ' am', ' ', '3', '.', ' Mai'), ['Dr. Meyer am 3. Mai']);
  assert.deepEqual(await texts([' one', 0], [' two', 0.2], [' three', 1.2]), ['one two', 'three']);
  assert.deepEqual(await texts(), []);
});

test('a language the model does not know is refused before anything starts', async () => {
  for (const [hostile, code] of [[null, 'invalid_input'], [request({ language: 'ja' }), 'unsupported_input'],
    [request({ settings: { language: 'zh' } }), 'unsupported_input']]) {
    const fake = host([]);
    assert.deepEqual(await run(hostile, fake), failure(code));
    assert.equal(fake.ran.length, 0);
  }
  const free = host([], [], [said(' a')]);
  assert.equal((await run(request({ language: undefined }), free)).status, 'ok');
});

test('a program that fails or prints something else ends with a closed code without content', async () => {
  const call = (result) => run(request(), host([], [], [result]));
  assert.deepEqual(await call(new Error('sk-test')), failure('provider_unavailable'));
  const broken = JSON.parse(real);
  for (const result of [ran(real, 1), ran(''), ran('SECRET-TEXT'), ran('{"text":"SECRET-TEXT"}'), ran('{"text":7}'),
    ran(JSON.stringify({ ...broken, durations: [] })), ran(JSON.stringify({ ...broken, tokens: broken.tokens.map(() => 1) })),
    ran(JSON.stringify({ text: 'SECRET-TEXT', tokens: [], timestamps: [], durations: [] }))]) {
    const answer = await call(result);
    assert.deepEqual(answer, failure('provider_rejected'), result.stdout.slice(0, 40));
    assert.doesNotMatch(JSON.stringify(answer), SECRETS);
  }
});

test('its test starts the program without a sound', async () => {
  const fake = host([], [], [{ code: 1, stdout: '', stderr: 'Speech recognition with sherpa-onnx' }]);
  assert.deepEqual(await run({ operation: 'test', settings: {} }, fake), { status: 'ok', artifact: {} });
  assert.deepEqual(fake.ran, [{ arguments: ['--help'] }]);
  assert.deepEqual(await run({ operation: 'test', settings: {} }, host([], [], [ran('x')])), failure('provider_rejected'));
});

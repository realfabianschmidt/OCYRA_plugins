import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import run from '../../plugins/speech/speakers/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const MS = 254016000n;
const at = (ms) => String(BigInt(ms) * MS);
const real = readFileSync(new URL('../fixtures/providers/speakers.stdout.txt', import.meta.url), 'utf8').replaceAll('\r', '');
const request = (extra = {}) => ({ ...fixture('speakers.request.json'), ...extra });
const ran = (stdout, code = 0) => ({ code, stdout, stderr: '' });

test('a real answer becomes turns in order, inside the sound', async () => {
  const { status, artifact } = await run(request(), host([], [], [ran(real)]));
  assert.equal(status, 'ok');
  assert.equal(new Set(artifact.turns.map((turn) => turn.speaker)).size, 2);
  const { turns } = (await run(request(), host([], [], [ran('settings\nStarted\n2.5 -- 99.000 speaker_01\r\n0.100 -- 3.000 speaker_00\r\n4.000 -- 4.000 speaker_00\n')]))).artifact;
  assert.deepEqual(turns, [{ startTicks: at(100), endTicks: at(3000), speaker: 'speaker_00' },
    { startTicks: at(2500), endTicks: at(16000), speaker: 'speaker_01' }]);
  assert.deepEqual((await run(request(), host([], [], [ran('Started\n')]))).artifact, { turns: [] });
});

test('a known number of people replaces the distance, and a long recording moves on faster', async () => {
  const asked = async (extra) => {
    const fake = host([], [], [ran(real)]);
    await run(request(extra), fake);
    return fake.ran[0].arguments.filter((one) => /ratio|clustering/.test(one));
  };
  assert.deepEqual(await asked({}), ['--segmentation.pyannote-window-shift-ratio=0.1', '--clustering.cluster-threshold=0.8']);
  const long = { ...request().audio, durationTicks: at(31 * 60 * 1000) };
  assert.deepEqual(await asked({ speakers: 3, audio: long }), ['--segmentation.pyannote-window-shift-ratio=0.2', '--clustering.num-clusters=3']);
});

test('a wrong request starts nothing, and a program that fails ends with a closed code', async () => {
  for (const hostile of [null, request({ speakers: 1 }), request({ speakers: '--help' }), request({ audio: { id: 'a' } }), request({ terms: [] })]) {
    const fake = host([]);
    assert.deepEqual(await run(hostile, fake), failure('invalid_input'));
    assert.equal(fake.ran.length, 0);
  }
  const call = (result) => run(request(), host([], [], [result]));
  assert.deepEqual(await call(new Error('sk-test')), failure('provider_unavailable'));
  for (const result of [ran(real, 1), {}, { code: 0 }, ran(''), ran('SECRET-TEXT')]) {
    const answer = await call(result);
    assert.deepEqual(answer, failure('provider_rejected'));
    assert.doesNotMatch(JSON.stringify(answer), SECRETS);
  }
});

test('its test starts the program without a sound', async () => {
  const fake = host([], [], [{ code: 1, stdout: '', stderr: 'speaker diarization with sherpa-onnx' }]);
  assert.deepEqual(await run({ operation: 'test', settings: {} }, fake), { status: 'ok', artifact: {} });
  assert.deepEqual(fake.ran, [{ arguments: ['--help'] }]);
});

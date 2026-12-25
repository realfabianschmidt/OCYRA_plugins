import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import run from '../../plugins/format/microdvd/handler.js';

const sample = readFileSync(new URL('../fixtures/subtitles/sample.sub', import.meta.url), 'utf8');
const request = (content, rate) => ({ target: 'media-subtitle', sourceLanguage: 'en', file: {
  filename: 'sample.sub', mediaType: 'text/plain', data: { encoding: 'text', content } },
  ...(rate ? { frameRate: rate } : {}) });
const NTSC_FILM = { numerator: 24000, denominator: 1001 };
const PAL = { numerator: 25, denominator: 1 };
const error = (code, line) => ({ status: 'error', error: { code, ...(line ? { location: { line } } : {}) } });

test('frames become exact ticks; line breaks and style codes stay', async () => {
  const result = await run(request(sample, NTSC_FILM));
  assert.equal(result.status, 'ok');
  // One frame at 24000/1001 is 10594584000 ticks.
  assert.deepEqual(result.artifact.track.subtitles, [
    { id: 'microdvd-1', startTime: String(24n * 10594584000n), endTime: String(60n * 10594584000n), text: '{y:i}Hello\nworld' },
    { id: 'microdvd-2', startTime: String(72n * 10594584000n), endTime: String(96n * 10594584000n), text: 'Second {c:$0000FF}cue' },
  ]);
});

test('a missing frame rate is asked for, after the file itself was read', async () => {
  assert.deepEqual(await run(request(sample)), error('frame_rate_required'));
  assert.deepEqual(await run(request('{1}{2}x\nnot a cue\n')), error('invalid_input', 2));
  assert.deepEqual(await run(request(' \n')), error('empty_input'));
  assert.deepEqual(await run(request('{1}{1}25\n', PAL)), error('empty_input'));
});

test('a declared rate that contradicts the chosen one is refused', async () => {
  const file = (declared) => request(`{1}{1}${declared}\n{0}{25}x\n`, PAL);
  for (const declared of ['25', '25.0', '25.000']) assert.equal((await run(file(declared))).status, 'ok', declared);
  for (const declared of ['24', '23.976', '29.97', '25.5', '25,000', '1e1', '0'])
    assert.deepEqual(await run(file(declared)), error('invalid_input', 1), declared);
  const ntsc = (declared) => run(request(`{0}{0}${declared}\n{0}{24}x\n`, NTSC_FILM));
  for (const declared of ['23.976', '23.98']) assert.equal((await ntsc(declared)).status, 'ok', declared);
  for (const declared of ['24', '23.9', '23.97', '25']) assert.equal((await ntsc(declared)).status, 'error', declared);
});

test('a default style line is dropped, and BOM and CRLF are read', async () => {
  const result = await run(request('\uFEFF{DEFAULT}{}{c:$0000FF}\r\n{0}{25}a\r\n', PAL));
  assert.deepEqual(result.artifact.track.subtitles.map((cue) => cue.text), ['a']);
  const both = await run(request('{1}{1}25\n{DEFAULT}{}{f:Arial}\n{0}{25}a\u2028b\n', PAL));
  assert.deepEqual(both.artifact.track.subtitles.map((cue) => cue.text), ['a\u2028b']);
  assert.deepEqual(await run(request('{0}{25}a\n{DEFAULT}{}{f:Arial}\n', PAL)), error('invalid_input', 2));
});

test('ambiguous and malformed lines are refused with their line', async () => {
  for (const [content, line] of [
    ['{10}{}x\n', 1], ['{10}{5}x\n', 1], ['{10}{10}x\n', 1], ['{1}{2}\n', 1], ['{1}{2}| |\n', 1],
    ['{-1}{2}x\n', 1], ['{1.5}{2}x\n', 1], [' {1}{2}x\n', 1], ['{1}{2}x\n{3}{4}y\nloose text\n', 3],
    ['{1}{2}x\n{1}{1}25\n', 2], ['1\n00:00:01,000 --> 00:00:02,000\nx\n', 1], [`{${'9'.repeat(16)}}{2}x\n`, 1],
  ]) assert.deepEqual(await run(request(content, PAL)), error('invalid_input', line), content);
});

test('a rate that gives no whole ticks, an export and hostile requests are coded', async () => {
  assert.deepEqual(await run(request('{1}{2}x\n', { numerator: 23976, denominator: 1000 })), error('unsupported_input', 1));
  for (const rate of [{ numerator: 0, denominator: 1 }, { numerator: 1, denominator: 0 }, { numerator: 241, denominator: 1 },
    { numerator: 25.5, denominator: 1 }, { numerator: '25', denominator: 1 }, { numerator: 25 }, [25, 1]])
    assert.deepEqual(await run(request('{1}{2}x\n', rate)), error('invalid_input'), JSON.stringify(rate));
  assert.deepEqual(await run({ language: 'en', artifact: { target: 'media-subtitle', track: { subtitles: [] } } }), error('unsupported_input'));
  for (const hostile of [null, [], 'x', { operation: 'test' }]) assert.deepEqual(await run(hostile), error('invalid_input'));
  assert.deepEqual(await run(request(`${'{1}{2}x\n'.repeat(3601)}`, PAL)), error('unsupported_input', 3601));
  for (let at = 0; at < sample.length; at++) {
    const result = await run(request(sample.slice(0, at), NTSC_FILM));
    assert.ok(result.status === 'ok' || ['invalid_input', 'empty_input'].includes(result.error.code));
  }
});

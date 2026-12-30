import assert from 'node:assert/strict';
import test from 'node:test';
import run from '../../plugins/translation/llama-cpp/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const said = (...texts) => ({ code: 0, stderr: '', stdout: `${JSON.stringify(
  Object.fromEntries(texts.map((text, index) => [String(index + 1), text])))} [end of text]\n\n\n` });
const printed = (stdout) => ({ code: 0, stderr: '', stdout });
const ask = (units, extra = {}) => ({ sourceLanguage: 'en-US', targetLanguage: 'de', settings: {}, units, ...extra });
const plain = [{ id: 'a', source: 'One' }];
const after = (request, name) => request.arguments[request.arguments.indexOf(name) + 1];
const call = (runs, units = plain, terms = []) => {
  const fake = host([], terms, runs);
  return run(ask(units), fake).then((result) => ({ result, fake }));
};

test('one start with the model, three texts of its own and a schema with one key per text', async () => {
  const { result, fake } = await call([said('Konto öffnen', ' Datei ')],
    [{ id: 'a', source: 'Open the account' }, { id: 'b', source: ' File\n', context: 'A menu' }],
    [{ term: 'account', translation: 'Konto', forbidden: ['Account'], caseSensitive: false }]);
  assert.deepEqual(result, { status: 'ok', artifact: { targets: [
    { unitId: 'a', text: 'Konto öffnen' }, { unitId: 'b', text: ' Datei\n' }] } });
  assert.equal(fake.ran.length, 1);
  const [sent] = fake.ran;
  assert.deepEqual(after(sent, '-m'), { model: 'model.gguf' });
  assert.ok(after(sent, '-sysf').input.includes('"account" must be "Konto", never "Account"'));
  assert.deepEqual(JSON.parse(after(sent, '-f').input), { 1: 'Open the account', 2: ' File\n' });
  assert.deepEqual(JSON.parse(after(sent, '-jf').input).required, ['1', '2']);
  // Nothing of the project stands in an argument itself.
  assert.ok(sent.arguments.every((item) => typeof item !== 'string' || !/account|File|menu/i.test(item)));
});

test('the answer is found behind thoughts and other output', async () => {
  for (const stdout of ['{"1":"Eins"}', '<think>{"1": maybe {x}</think>\n\n{ "1": "Eins" }\n [end of text]',
    'llama {"a"} {"1":"Eins"}', '{"1":"Eins"}\r\n\r\n']) {
    const { result } = await call([printed(stdout)]);
    assert.equal(result.artifact?.targets[0].text, 'Eins', stdout);
  }
  const { result } = await call([said('Ein {"Zitat"} und {Rest}')]);
  assert.equal(result.artifact.targets[0].text, 'Ein {"Zitat"} und {Rest}');
});

test('marks come back whole after a second start alone, and an answer that was cut off is asked again', async () => {
  const unit = fixture('deepl.request.json').units[1];
  const text = 'Drücke <x1/>Speichern<x2/> <x3/>';
  const good = await call([said(text)], [unit]);
  for (const bad of [said('Drücke Speichern'), printed('{"1":"Drü')]) {
    const { result, fake } = await call([bad, said(text)], [unit]);
    assert.deepEqual(result, good.result);
    assert.equal(fake.ran.length, 2);
  }
  const { result } = await call([printed('SECRET-TEXT'), printed('')]);
  assert.deepEqual(result, failure('provider_rejected', 1));
});

test('the room grows with the text, and a text too long for it is refused before anything starts', async () => {
  const size = async (source) => {
    const { result, fake } = await call([said('x')], [{ id: 'a', source }]);
    return result.status === 'ok' ? after(fake.ran[0], '-c') : result.error.code;
  };
  assert.equal(await size('One'), '4096');
  assert.equal(await size('word '.repeat(2000)), '16384');
  assert.equal(await size('字'.repeat(12000)), 'unsupported_input');
});

test('a program that is stopped or fails ends with a closed code without content', async () => {
  assert.deepEqual((await call([new Error('sk-test')])).result, failure('provider_unavailable'));
  const { result } = await call([{ code: 1, stdout: 'SECRET-TEXT', stderr: 'SECRET-TEXT' }]);
  assert.deepEqual(result, failure('provider_rejected'));
  assert.doesNotMatch(JSON.stringify(result), SECRETS);
  const bad = await run(ask(plain, { settings: { formality: 'rude' } }), host([]));
  assert.deepEqual(bad, failure('invalid_input'));
});

test('its test asks the chosen model for one short text, and a model that cannot answer fails it', async () => {
  const check = async (ran) => {
    const fake = host([], [], [ran]);
    return { result: await run({ operation: 'test', settings: {} }, fake), fake };
  };
  const { result, fake } = await check(said('Guten Morgen.'));
  assert.deepEqual(result, { status: 'ok', artifact: {} });
  assert.equal(fake.ran.length, 1);
  assert.deepEqual(after(fake.ran[0], '-m'), { model: 'model.gguf' });
  for (const bad of [{ code: 1, stdout: '', stderr: 'failed to load model' }, printed(''), printed('{"1":""}')]) {
    assert.deepEqual((await check(bad)).result, failure('provider_rejected'));
  }
});

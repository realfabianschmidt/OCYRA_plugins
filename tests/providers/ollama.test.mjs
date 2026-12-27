import assert from 'node:assert/strict';
import test from 'node:test';
import run from '../../plugins/translation/ollama/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const installed = (...models) => ({ status: 200, body: { models: models.map((model) => (
  typeof model === 'string' ? { name: model, capabilities: ['completion'] } : model)) } });
const said = (...texts) => ({ status: 200, body: { done: true, message: { role: 'assistant',
  content: JSON.stringify(Object.fromEntries(texts.map((text, index) => [String(index + 1), text]))) } } });
const ask = (units, extra = {}) => ({ sourceLanguage: 'en-US', targetLanguage: 'de', settings: {}, units, ...extra });
const plain = [{ id: 'a', source: 'One' }];
const bodies = (fake) => fake.seen.slice(1).map((sent) => JSON.parse(sent.body));

test('texts go to this computer only, one key each, with terms, notes and form of address', async () => {
  const fake = host([installed('qwen2.5:7b'), said('Konto öffnen', ' Datei ')],
    [{ term: 'account', translation: 'Konto', forbidden: ['Account'], caseSensitive: false },
      { term: 'harbour', translation: 'Hafen', forbidden: [], caseSensitive: false }]);
  const result = await run(ask([{ id: 'a', source: 'Open the account' },
    { id: 'b', source: ' File\n', context: 'A menu', maxLength: 12 }], { settings: { formality: 'informal' } }), fake);
  assert.deepEqual(result, { status: 'ok', artifact: { targets: [
    { unitId: 'a', text: 'Konto öffnen' }, { unitId: 'b', text: ' Datei\n' }] } });
  assert.deepEqual(fake.seen.map(({ url, method, credential }) => [url, method, credential]),
    [['http://127.0.0.1:11434/api/tags', 'GET', undefined], ['http://127.0.0.1:11434/api/chat', 'POST', undefined]]);
  const [body] = bodies(fake);
  assert.deepEqual([body.model, body.stream, body.think, body.format.required], ['qwen2.5:7b', false, false, ['1', '2']]);
  assert.deepEqual(JSON.parse(body.messages[1].content), { 1: 'Open the account', 2: ' File\n' });
  const system = body.messages[0].content;
  for (const part of ['English (en-US) to German (de)', '"account" must be "Konto", never "Account"', '- 2: "A menu"',
    '- 2: at most 12 characters', 'informally']) assert.ok(system.includes(part), part);
  assert.ok(!system.includes('harbour') && !system.includes('<x1/>'));
});

test('a model of the cloud is never used, a chosen one is taken as it is, else the best known family', async () => {
  const used = async (models, model) => {
    const fake = host([installed(...models), said('Eins')]);
    const result = await run(ask(plain, { settings: model === undefined ? {} : { model } }), fake);
    return result.status === 'ok' ? bodies(fake)[0].model : result.error.code;
  };
  const cloud = { name: 'qwen3-coder:480b-cloud', capabilities: ['completion'] };
  const passed = { name: 'mine', remote_host: 'https://ollama.com' };
  const embedding = { name: 'nomic-embed-text:latest', capabilities: ['embedding'] };
  assert.equal(await used([cloud, passed, embedding, 'zeta:1b', 'llama3.2:3b', 'qwen2.5:7b']), 'qwen2.5:7b');
  assert.equal(await used(['zeta:1b']), 'zeta:1b');
  assert.equal(await used(['zeta:latest', 'qwen3:8b'], ' zeta '), 'zeta:latest');
  assert.equal(await used([cloud, passed, embedding]), 'provider_rejected');
  for (const name of ['mine', cloud.name, 'missing', embedding.name])
    assert.equal(await used([cloud, passed, embedding, 'qwen3:8b'], name), 'provider_rejected', name);
});

test('codes and placeholders come back whole, after a second try alone, and never foreign', async () => {
  const unit = fixture('deepl.request.json').units[1];
  const text = 'Drücke <x1/>Speichern<x2/> <x3/>';
  const good = await run(ask([unit]), host([installed('qwen3'), said(text)]));
  assert.deepEqual(good.artifact.targets[0].markup.filter((token) => token.kind === 'code'),
    unit.markup.filter((token) => token.kind === 'code'));
  for (const bad of ['Drücke Speichern', `${text}<x1/>`, `${text}<x9/>`]) {
    const fake = host([installed('qwen3'), said(bad), said(text)]);
    assert.deepEqual(await run(ask([unit]), fake), good, bad);
    assert.equal(fake.seen.length, 3);
  }
  const lost = await run(ask([unit]), host([installed('qwen3'), said('<x1/>a<x9/><x1/>'), said('<x1/>b')]));
  assert.deepEqual(lost.artifact.targets[0].markup.map((token) => token.kind), ['code', 'text']);
  const fake = host([installed('qwen3'), said('<x1/> Artikel'), said('<x1/> Artikel, <x2/>')]);
  const count = await run(ask([{ id: 'a', source: '{count} items, %s' }]), fake);
  assert.deepEqual(count.artifact.targets, [{ unitId: 'a', text: '{count} Artikel, %s' }]);
});

test('what looks like a mark in the text stays, and a percent sign before a word is no placeholder', async () => {
  const fake = host([installed('qwen3'), said('Gib <x1/> ein', '100 %discount')]);
  const result = await run(ask([{ id: 'a', source: 'Type <x7/>' }, { id: 'b', source: '100 %discount' }]), fake);
  assert.deepEqual(result.artifact.targets.map((target) => target.text), ['Gib <x7/> ein', '100 %discount']);
  assert.deepEqual(JSON.parse(bodies(fake)[0].messages[1].content), { 1: 'Type <x1/>', 2: '100 %discount' });
});

test('the context grows with the text, so nothing is cut unseen', async () => {
  const size = async (source) => {
    const fake = host([installed('qwen3'), said('x')]);
    const result = await run(ask([{ id: 'a', source }]), fake);
    return result.status === 'ok' ? bodies(fake)[0].options.num_ctx : result.error;
  };
  assert.deepEqual([await size('a'), await size('a'.repeat(12000)), await size('語'.repeat(6000))], [8192, 16384, 32768]);
  assert.deepEqual(await size('語'.repeat(12000)), { code: 'unsupported_input', location: { item: 1 } });
  const cut = { status: 200, body: { done_reason: 'length', message: { content: '{"1": "half"}' } } };
  assert.deepEqual(await run(ask(plain), host([installed('qwen3'), cut, cut])), failure('provider_rejected', 1));
});

test('long texts are split over requests and one that is too long is refused before any call', async () => {
  const units = Array.from({ length: 5 }, (_, index) => ({ id: `u${index}`, source: 'a'.repeat(2500) }));
  const fake = host((sent, at) => (at ? said(...Object.values(JSON.parse(JSON.parse(sent.body).messages[1].content))) : installed('qwen3')));
  assert.equal((await run(ask(units), fake)).artifact.targets.length, 5);
  assert.deepEqual(bodies(fake).map((body) => body.format.required.length), [2, 2, 1]);
  const none = host([]);
  assert.deepEqual(await run(ask([{ id: 'a', source: 'a'.repeat(12001) }]), none), failure('unsupported_input', 1));
  assert.equal(none.seen.length, 0);
});

test('a program that is away, errors and cut answers become closed codes without content', async () => {
  const secret = [{ id: 'a', source: 'SECRET-TEXT' }];
  assert.deepEqual(await run(ask(secret), host([new Error('sk-test')])), failure('provider_unavailable'));
  for (const [status, code] of [[404, 'provider_rejected'], [500, 'provider_unavailable'], [400, 'unsupported_input']]) {
    const result = await run(ask(secret), host([installed('qwen3'), { status, body: { error: 'SECRET-TEXT' } }]));
    assert.deepEqual(result, failure(code));
    assert.doesNotMatch(JSON.stringify(result), SECRETS);
  }
  for (const content of ['{"1": "cut', '{}', '{"1": 7}', '{"1": " "}', 'null'])
    assert.deepEqual(await run(ask(secret), host((_, at) => (at
      ? { status: 200, body: { message: { content } } } : installed('qwen3')))), failure('provider_rejected', 1), content);
  assert.deepEqual(await run(ask(secret), host([{ status: 200, body: 'no json' }])), failure('provider_rejected'));
  for (const hostile of [null, {}, ask([]), ask(plain, { extra: 1 }), ask([{ id: 'a', source: ' ' }]),
    ask(plain, { settings: { formality: 'rude' } }), ask(plain, { settings: { model: 7 } })]) {
    const fake = host([]);
    assert.equal((await run(hostile, fake)).error.code, 'invalid_input');
    assert.equal(fake.seen.length, 0);
  }
});

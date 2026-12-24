import assert from 'node:assert/strict';
import test from 'node:test';
import run from '../../plugins/translation/deepl/handler.js';
import { failure, fixture, host, SECRETS } from './host.mjs';

const request = () => fixture('deepl.request.json');
const ok = (body) => ({ status: 200, body });
const answers = () => [ok(fixture('deepl.response.plain.json')), ok(fixture('deepl.response.markup.json')),
  ok(fixture('deepl.response.context.json'))];
const one = (unit, extra = {}) => ({ ...request(), units: [unit], ...extra });
const said = (...texts) => ok({ translations: texts.map((text) => ({ text })) });
const terms = [{ term: 'account', translation: 'Konto', forbidden: ['Account'], caseSensitive: false }];

test('one request per context and tag handling, with key name, plan host and formality', async () => {
  const fake = host(answers(), terms);
  const result = await run(request(), fake);
  const [plain, coded, menu] = fake.seen.map((sent) => JSON.parse(sent.body));
  assert.deepEqual(fake.seen.map(({ url, method, credential }) => [url, method, credential]),
    Array(3).fill(['https://api-free.deepl.com/v2/translate', 'POST', 'apiKey']));
  assert.deepEqual(plain, { text: ['Open the account & <settings>.'], source_lang: 'EN', target_lang: 'DE',
    formality: 'prefer_more', split_sentences: 'nonewlines', preserve_formatting: true,
    custom_instructions: ['Translate "account" as "Konto". Never write "Account".'] });
  assert.deepEqual(coded.text, ['Press <g i="0">Save</g> <x i="2"/>']);
  assert.deepEqual([coded.tag_handling, coded.tag_handling_version, coded.custom_instructions], ['xml', 'v2', undefined]);
  assert.deepEqual([menu.context, menu.text], ['Menu entry of a text editor', ['File']]);
  assert.deepEqual(fake.asked, [{ sourceLanguage: 'en-US', targetLanguage: 'de' }]);
  const source = request().units[1].markup;
  assert.deepEqual(result, { status: 'ok', artifact: { targets: [
    { unitId: 'plain', text: 'Öffnen Sie das Konto & die <Einstellungen>.' },
    { unitId: 'paired', text: '{0} Auf <1>Speichern & so</1> drücken', markup: [
      source[5], { kind: 'text', text: ' Auf ' }, source[1], { kind: 'text', text: 'Speichern & so' }, source[3],
      { kind: 'text', text: ' drücken' }] },
    { unitId: 'menu', text: 'Datei' }] } });
});

test('the paid plan, variants and targets without instructions', async () => {
  for (const [tag, code] of [['en-GB', 'EN-GB'], ['pt-BR', 'PT-BR'], ['zh-Hant-TW', 'ZH-HANT'], ['zh-CN', 'ZH-HANS'],
    ['de-AT', 'DE'], ['no', 'NB'], ['pl', 'PL']]) {
    const fake = host([said('x')], terms);
    await run(one({ id: 'a', source: 'account' }, { targetLanguage: tag, settings: { plan: 'pro' } }), fake);
    const body = JSON.parse(fake.seen[0].body);
    assert.equal(body.target_lang, code, tag);
    assert.equal(fake.seen[0].url, 'https://api.deepl.com/v2/translate');
    assert.equal(body.formality, undefined);
    assert.equal(Boolean(body.custom_instructions), !['NB', 'PL', 'PT-BR'].includes(code), tag);
  }
});

test('50 texts and 128 KiB bound a request', async () => {
  const units = Array.from({ length: 120 }, (_, index) => ({ id: `u${index}`, source: 'a' }));
  const echo = (sent) => said(...JSON.parse(sent.body).text);
  const fake = host(echo);
  assert.equal((await run({ ...request(), units }, fake)).artifact.targets.length, 120);
  assert.deepEqual(fake.seen.map((sent) => JSON.parse(sent.body).text.length), [50, 50, 20]);
  const large = Array.from({ length: 4 }, (_, index) => ({ id: `u${index}`, source: 'é'.repeat(30000) }));
  const second = host(echo);
  assert.equal((await run({ ...request(), units: large }, second)).status, 'ok');
  assert.deepEqual(second.seen.map((sent) => JSON.parse(sent.body).text.length), [2, 2]);
  assert.ok(second.seen.every((sent) => Buffer.byteLength(sent.body) <= 128 * 1024));
  const huge = host(echo);
  assert.deepEqual(await run(one({ id: 'a', source: 'é'.repeat(70000) }), huge), failure('unsupported_input', 1));
  assert.equal(huge.seen.length, 0);
});

test('a lost, doubled, foreign or badly nested code fails the call and names the unit', async () => {
  const unit = request().units[1];
  for (const text of ['Speichern <x i="2"/>', '<g i="0">a</g>', '<g i="0">a</g><x i="2"/><x i="2"/>',
    '<g i="0">a<x i="2"/>', '</g><g i="0">a<x i="2"/>', '<g i="0">a</g><x i="7"/>', '<g i="2">a</g><x i="0"/>',
    '<g i="0">a</g><x i="2"/><b>', '<x i="0"/><x i="1"/><x i="2"/>', '<g i="0"></g> ']) {
    assert.deepEqual(await run(one(unit), host([said(text)])), failure('provider_rejected', 1), text);
  }
  const self = await run(one(unit), host([said('<g i="0"/>a<x i=\'2\'></x>')]));
  assert.equal(self.artifact.targets[0].text, '<1></1>a{0}');
});

test('HTTP errors, unreachable and malformed answers become closed codes without content', async () => {
  const unit = { id: 'a', source: 'SECRET-TEXT' };
  const run1 = (response) => run(one(unit), host([response]));
  for (const [status, code] of [[400, 'unsupported_input'], [403, 'provider_rejected'], [404, 'provider_rejected'],
    [413, 'unsupported_input'], [429, 'provider_unavailable'], [456, 'provider_rejected'], [500, 'provider_unavailable'],
    [529, 'provider_unavailable'], [302, 'provider_rejected']]) {
    const result = await run1({ status, body: { message: 'sk-test SECRET-TEXT' } });
    assert.deepEqual(result, failure(code), String(status));
    assert.doesNotMatch(JSON.stringify(result), SECRETS);
  }
  assert.deepEqual(await run1(new Error('sk-test')), failure('provider_unavailable'));
  for (const body of ['not json', 'null', '{}', { translations: [] }, { translations: [{ text: 'a' }, { text: 'b' }] }])
    assert.deepEqual(await run1(ok(body)), failure('provider_rejected'), JSON.stringify(body));
  for (const body of [{ translations: [{ text: '  ' }] }, { translations: [{ text: 7 }] }, { translations: [null] }])
    assert.deepEqual(await run1(ok(body)), failure('provider_rejected', 1), JSON.stringify(body));
  await assert.rejects(run(one(unit), { http: async () => ok(''), terminology: async () => { throw null; } }));
});

test('hostile requests and settings are refused before any call', async () => {
  const unit = { id: 'a', source: 'x' };
  for (const hostile of [null, [], {}, { operation: 'test' }, one(unit, { extra: 1 }), one(unit, { units: [] }),
    one({ id: 'a', source: ' ' }), one({ ...unit, secret: 1 }), one({ ...unit, markup: [{ kind: 'code' }] }),
    one(unit, { settings: { plan: 'evil.example' } }), one(unit, { settings: { plan: '__proto__' } }),
    one(unit, { settings: { formality: 'rude' } })]) {
    const fake = host([said('y')]);
    assert.equal((await run(hostile, fake)).error.code, 'invalid_input', JSON.stringify(hostile));
    assert.equal(fake.seen.length, 0);
  }
});

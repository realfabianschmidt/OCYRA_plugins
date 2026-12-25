import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import run from '../../plugins/audit/foundation-adapter/handler.js';

const manifest = JSON.parse(readFileSync('plugins/audit/foundation-adapter/manifest.json', 'utf8'));
const ask = (texts, extra = {}) => run({ profileId: 'foundation-tidy', language: 'en',
  items: texts.map((text, index) => ({ id: `i${index}`, text })), ...extra });
const answer = async (texts) => (await ask(texts)).artifact.suggestions;

test('the manifest names its role and exactly the profile it answers for', async () => {
  assert.equal(manifest.role, 'accessibility.text-adapter');
  assert.equal(manifest.family, 'accessibility');
  assert.deepEqual(manifest.capabilities, []);
  assert.equal(manifest.adaptationProfiles.length, 1);
  const { status, artifact } = await run({ profileId: manifest.adaptationProfiles[0].id,
    language: 'de', items: [{ id: 'a', text: 'Gut', durationTicks: '1', maxLength: 3 }] });
  assert.equal(status, 'ok');
  assert.deepEqual(artifact, { profileId: manifest.adaptationProfiles[0].id, suggestions: [] });
});

test('spaces are safe to take, a repeated mark is for a person to decide', async () => {
  const [spaces, marks, both, ...rest] = await answer(['one  two', 'What??', 'So   what!!!', 'fine.']);
  assert.deepEqual([spaces.itemId, spaces.text, spaces.safe, spaces.confidence], ['i0', 'one two', true, 10000]);
  assert.deepEqual([marks.itemId, marks.text, marks.safe], ['i1', 'What?', false]);
  assert.deepEqual([both.text, both.safe], ['So what!', false]);
  assert.equal(both.reason, 'Several spaces in a row. A repeated punctuation mark.');
  assert.deepEqual(rest, []);
});

test('line breaks, indents, no-break spaces, dots and mixed marks stay as they are', async () => {
  assert.deepEqual(await answer(['a\n  b', '  a', 'a  ', 'a\u00a0\u00a0b', 'wait...', 'what?!', '  ']), []);
  const [kept] = await answer(['a  b\n\u{1F600}  c']);
  assert.equal(kept.text, 'a b\n\u{1F600} c');
});

test('a request outside the contract is refused as a whole', async () => {
  const items = [{ id: 'a', text: 'b  c' }];
  const good = { profileId: 'foundation-tidy', language: 'en', items };
  for (const request of [null, [], {}, { ...good, profileId: 'other' }, { ...good, more: 1 },
    { ...good, items: [] }, { ...good, items: {} }, { ...good, language: undefined },
    { ...good, items: [null] }, { ...good, items: [{ id: 'a' }] },
    { ...good, items: [{ ...items[0], name: 'x' }] }, { ...good, items: [{ id: 1, text: 'x' }] },
    { ...good, items: Array(3601).fill(items[0]) }]) {
    assert.deepEqual(await run(request), { status: 'error', error: { code: 'invalid_input' } });
  }
});

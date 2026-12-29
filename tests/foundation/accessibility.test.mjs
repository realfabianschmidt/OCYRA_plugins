import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import runDocuments from '../../plugins/audit/documents/handler.js';
import runAct from '../../plugins/audit/eaa/handler.js';

const file = (name, path) => readFileSync(`plugins/audit/${name}/${path}`, 'utf8');
const json = (name, path) => JSON.parse(file(name, path));
const PACKAGES = { documents: runDocuments, eaa: runAct };
const ask = async (name, request) => {
  const profileId = json(name, 'manifest.json').auditProfiles[0].id;
  const { status, artifact } = await PACKAGES[name]({ profileId, ...request });
  assert.equal(status, 'ok');
  return artifact;
};
const evaluate = async (name, facts) => {
  const { report } = await ask(name, { requestKind: 'evaluate-audit', facts });
  return { ...report, status: Object.fromEntries(report.checklist.map(({ id, status }) => [id, status])) };
};
const unit = (id, hasTarget) => ({ id, key: '', documentId: '', sourceLength: 1, targetLength: 1, hasTarget, reviewed: false, approved: false });
const paged = (document, units = [unit('a', true)]) => ({ scope: 'localization-units', locale: 'de-AT', units, document });
const GOOD = { titled: true, titleShown: true, language: 'de', tagged: true, outline: true, pictures: 2, picturesWithoutText: 0, originalTextRemains: false };
const cue = (id, text) => ({ id, index: 1, startTime: '0', endTime: '9', text, charCount: 1, lineCount: 1, maxLineLength: 1, gapToNext: null });
const spoken = (texts, hasVideo = true) => ({ scope: 'subtitle-segments', language: 'de', hasVideo, segments: texts.map((text, i) => cue(`c${i}`, text)) });

test('both packages judge by the same code', () => {
  const [documents, eaa] = ['documents', 'eaa'].map((name) => file(name, 'handler.js').split('// From here on')[1]);
  assert.ok(documents.length > 1000);
  assert.equal(documents, eaa);
});

for (const name of Object.keys(PACKAGES)) {
  test(`${name}: the profile, its rules and their words in three languages belong together`, async () => {
    const { policy } = await ask(name, { requestKind: 'resolve-policy' });
    const manifest = json(name, 'manifest.json');
    assert.deepEqual(manifest.auditProfiles, [{ id: policy.profileId, name: policy.profileName }]);
    // It asks for no right, so it can come with the app.
    assert.deepEqual(manifest.capabilities, []);
    const keys = ['title', 'description', `profile.${policy.profileId}`, ...policy.checklist.map(({ id }) => `rule.${id}`)].sort();
    for (const language of ['en', 'de', 'fr']) {
      const words = json(name, `locales/${language}.json`);
      assert.deepEqual(Object.keys(words).sort(), keys);
      for (const [key, text] of Object.entries(words)) assert.ok(key === 'description' || Buffer.byteLength(text) <= 256, key);
    }
    const english = json(name, 'locales/en.json');
    for (const { id, title } of policy.checklist) assert.equal(english[`rule.${id}`], title);
  });

  test(`${name}: what a file lacks fails, and what only a person can see is never passed`, async () => {
    const good = await evaluate(name, paged(GOOD));
    assert.deepEqual(Object.values(good.status).filter((status) => status === 'fail' || status === 'warn'), []);
    assert.equal(good.status.language, 'pass');
    for (const rule of ['text', 'structure', 'title', 'pictures', 'contrast', 'order', 'parts']) assert.equal(good.status[rule], 'manual', rule);
    const bad = await evaluate(name, paged({ titled: false, titleShown: false, language: 'en', tagged: false, outline: false,
      pictures: 2, picturesWithoutText: 1, originalTextRemains: true }));
    for (const rule of ['text', 'structure', 'title', 'language', 'pictures']) assert.equal(bad.status[rule], 'fail', rule);
    assert.equal(bad.failCount, 0);
    assert.equal((await evaluate(name, paged({ ...GOOD, language: '' }))).status.language, 'fail');
  });

  test(`${name}: an unread file, an open question and a table leave the answer to a person`, async () => {
    const open = Object.fromEntries(Object.keys(GOOD).map((key) => [key, null]));
    for (const document of [undefined, null, open]) {
      const { status } = await evaluate(name, paged(document));
      for (const rule of ['text', 'structure', 'title', 'language', 'pictures']) assert.equal(status[rule], 'manual', rule);
    }
  });

  test(`${name}: a text without a translation is named once`, async () => {
    const { issues, failCount, totalItems } = await evaluate(name, paged(GOOD, [unit('a', true), unit('b', false)]));
    assert.deepEqual(issues, [{ itemId: 'b', ruleId: 'parts', status: 'warn' }]);
    assert.deepEqual([failCount, totalItems], [1, 2]);
  });

  test(`${name}: another profile or scope is not supported`, async () => {
    const refused = { status: 'error', error: { code: 'unsupported_input' } };
    assert.deepEqual(await PACKAGES[name]({ requestKind: 'resolve-policy', profileId: 'other' }), refused);
    const { profileId } = (await ask(name, { requestKind: 'resolve-policy' })).policy;
    assert.deepEqual(await PACKAGES[name]({ requestKind: 'evaluate-audit', profileId, facts: { scope: 'later' } }), refused);
  });
}

test('the act looks at subtitles too, and documents says that it does not', async () => {
  const plain = await evaluate('eaa', spoken(['Hello', 'There']));
  assert.deepEqual([plain.status.captions, plain.status.sounds, plain.status.description, plain.status.title], ['manual', 'warn', 'manual', 'na']);
  for (const text of ['[door slams]', '(sighs)', '\u266A la la \u266A'])
    assert.equal((await evaluate('eaa', spoken([text]))).status.sounds, 'manual', text);
  assert.equal((await evaluate('eaa', spoken(['Hello'], false))).status.description, 'na');
  const empty = await evaluate('eaa', spoken(['Hello', ' ']));
  assert.deepEqual(empty.issues, [{ itemId: 'c1', ruleId: 'captions', status: 'fail' }]);
  assert.equal((await evaluate('eaa', spoken([]))).status.captions, 'fail');
  const other = await evaluate('documents', spoken(['Hello', ' ']));
  assert.deepEqual([other.failCount, new Set(Object.values(other.status))], [0, new Set(['na'])]);
});

test('a title nobody gave is not shown either', async () => {
  assert.equal((await evaluate('documents', paged(GOOD))).status.shown, 'pass');
  assert.equal((await evaluate('documents', paged({ ...GOOD, titled: false }))).status.shown, 'fail');
});

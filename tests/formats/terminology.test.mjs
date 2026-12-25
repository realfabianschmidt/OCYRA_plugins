import assert from 'node:assert/strict';
import test from 'node:test';
import tmx from '../../plugins/format/tmx/handler.js';
import glossary from '../../plugins/format/glossary-csv/handler.js';

const request = (content, data = { encoding: 'text', content }) => ({ target: 'terminology',
  file: { filename: 'file', mediaType: 'application/octet-stream', data } });
const fail = (code, location) => ({ status: 'error', error: { code, ...(location ? { location } : {}) } });
const write = (run, items) => run({ target: 'terminology', items });
const entry = (sourceLanguage, targetLanguage, sourceText, targetText) => ({ sourceLanguage, targetLanguage, sourceText, targetText });
const memory = async (content) => (await tmx(request(content))).artifact;
const body = (units, header = 'srclang="en"', head = '') => `${head}<tmx version="1.4"><header ${header}/><body>${units}</body></tmx>`;
const tuv = (language, text) => `<tuv xml:lang="${language}"><seg>${text}</seg></tuv>`;

// ---------------------------------------------------------------- TMX

test('tmx: entries come back exactly, with one source language named in the header', async () => {
  const entries = [entry('en', 'de', 'A & B <i>', ' two\nlines\t'), entry('EN', 'zh-Hant-TW', 'a\r\nb ]]> "q"', '𝄞 &amp;')];
  const { artifact } = await write(tmx, { resource: 'memory', entries });
  assert.deepEqual(artifact.skipped, []);
  assert.match(artifact.file.data.content, /<tmx version="1\.4">\n  <header [^>]*srclang="en"/);
  assert.deepEqual(await memory(artifact.file.data.content), { items: { resource: 'memory', entries }, skipped: [] });
  const mixed = await write(tmx, { resource: 'memory', entries: [...entries, entry('fr', 'de', 'x', 'y')] });
  assert.match(mixed.artifact.file.data.content, /srclang="\*all\*"/);
  assert.equal((await memory(mixed.artifact.file.data.content)).items.entries.length, 3);
});

test('tmx: a file from another tool, with its DOCTYPE, codes, notes and several targets', async () => {
  const { items, skipped } = await memory(`\uFEFF<?xml version="1.0" encoding="UTF-8"?>\r\n<!DOCTYPE tmx SYSTEM "tmx14.dtd">\r\n<!-- x -->
<tmx version="1.4"><header srclang="EN-US" segtype="sentence"><prop type="a">p &unknown; q</prop></header><body>
<tu tuid="1" creationdate="20200101T000000Z"><note>n</note><prop type="x">y</prop>
<tuv lang="de_DE"><prop>z</prop><seg>Klick <bpt i="1">&lt;b&gt;<sub>no</sub></bpt><hi type="t">hier</hi><ept i="1"/>!</seg></tuv>
<tuv xml:lang="en-us"><seg>Click <bpt i="1">x</bpt>here<ept i="1">y</ept>!</seg></tuv>
<tuv xml:lang="fr"><seg><![CDATA[Ici <b>]]></seg></tuv></tu></body></tmx>`);
  assert.deepEqual(items.entries, [entry('en-us', 'de-DE', 'Click here!', 'Klick hier!'), entry('en-us', 'fr', 'Click here!', 'Ici <b>')]);
  assert.deepEqual(skipped, []);
});

test('tmx: the source is the unit language, then the header one, then the first variant', async () => {
  const both = tuv('de', 'zwei') + tuv('en-US', 'two');
  const source = async (units, header) => (await memory(body(units, header))).items.entries[0]?.sourceText;
  assert.equal(await source(`<tu>${both}</tu>`), 'two');
  assert.equal(await source(`<tu srclang="de">${both}</tu>`), 'zwei');
  assert.equal(await source(`<tu srclang="*all*">${both}</tu>`), 'zwei');
  assert.equal(await source(`<tu>${both}</tu>`, 'srclang="*all*"'), 'zwei');
  assert.equal(await source(`<tu srclang="">${both}</tu>`, 'srclang="*ALL*"'), 'zwei');
  assert.equal(await source(`<tu>${both}</tu>`, 'segtype="block"'), 'zwei');
  // Two regional variants: which one is meant is not guessed.
  assert.deepEqual((await memory(body(`<tu>${both}${tuv('en-GB', 'two')}</tu>`))).skipped, [{ reason: 'languages', count: 1 }]);
});

test('tmx: what cannot be used is counted and the rest is read', async () => {
  const { items, skipped } = await memory(body([
    tuv('en', 'only'), '', tuv('en', 'blank') + tuv('de', ' \u00A0\n'), tuv('en', 'a') + '<tuv xml:lang="de"/>',
    tuv('en', 'a') + tuv('not a tag', 'b'), tuv('en', 'a') + '<tuv><seg>b</seg></tuv>', tuv('en', 'a') + tuv('EN', 'b'),
    tuv('en', 'a') + tuv('de', 'ä'.repeat(32769)), tuv('en', 'a') + tuv('de', 'ä'.repeat(32768)),
  ].map((unit) => `<tu>${unit}</tu>`).join('')));
  assert.equal(items.entries.length, 1);
  assert.deepEqual(skipped, [{ reason: 'incomplete', count: 4 }, { reason: 'languages', count: 3 }, { reason: 'unsupported', count: 1 }]);
});

test('tmx: language tags follow the structure the app accepts', async () => {
  const accepted = async (tag) => (await memory(body(`<tu>${tuv('en', 'a')}${tuv(tag, 'b')}</tu>`))).items.entries.length === 1;
  for (const tag of ['de', 'zh-cmn-Hans-CN', 'es-419', 'sl-rozaj-biske', 'de-1996', 'de-DE-u-co-phonebk', 'x-own', 'en-a-bb-x-a', 'gsw']) assert.ok(await accepted(tag), tag);
  for (const tag of ['', 'd', 'de-', 'de-DE-DE', 'de-1996-1996', 'de-a-bb-a-cc', 'de-u', 'de-x', 'abcd-efg', 'toolongtag', 'dé', '\u212Ao']) assert.ok(!(await accepted(tag)), tag);
});

test('tmx: another region, script or private language is not taken for the source', async () => {
  for (const [named, other] of [['en-US', 'en-GB'], ['zh-Hans', 'zh-Hant'], ['sr-Latn', 'sr-Cyrl'], ['x-one', 'x-two'], ['x-one', 'x-one-b']]) {
    const read = await memory(body(`<tu srclang="${named}">${tuv('de', 'zwei')}${tuv(other, 'two')}</tu>`));
    assert.deepEqual(read, { items: { resource: 'memory', entries: [] }, skipped: [{ reason: 'languages', count: 1 }] }, named);
  }
  const wider = await memory(body(`<tu srclang="en-US">${tuv('de', 'zwei')}${tuv('en', 'two')}</tu>`));
  assert.equal(wider.items.entries[0].sourceText, 'two');
});

test('tmx: unknown entities and characters XML forbids are refused where they stand', async () => {
  const seg = (text) => body(`<tu>\n<tuv xml:lang="en"><seg>one\n${text}</seg></tuv>${tuv('de', 'b')}</tu>`);
  for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'nope'])
    assert.deepEqual(await tmx(request(seg(`ab&${name};`))), fail('invalid_input', { line: 3, column: 3 }), name);
  assert.deepEqual(await tmx(request(seg('ab&nope;').replace(/\n/g, '\r'))), fail('invalid_input', { line: 3, column: 3 }));
  assert.deepEqual(await tmx(request(seg('ab&nope;').replace(/\n/g, '\r\n'))), fail('invalid_input', { line: 3, column: 3 }));
  assert.deepEqual(await tmx(request(seg('a\u0001'))), fail('invalid_input', { line: 3, column: 2 }));
  assert.deepEqual(await tmx(request(seg('<![CDATA[\u0000]]>'))), fail('invalid_input', { line: 3, column: 10 }));
  assert.equal((await memory(seg('a&#13;\r\nb'))).items.entries[0].sourceText, 'one\na\r\nb');
});

test('tmx: a unit outside the body is refused, not dropped', async () => {
  const unit = `<tu>${tuv('en', 'a')}${tuv('de', 'b')}</tu>`;
  const file = `<tmx version="1.4">${unit}<header srclang="en"/><body>${unit}</body></tmx>`;
  assert.deepEqual(await tmx(request(file)), fail('invalid_input', { line: 1, column: 20 }));
});

test('both: the old registered language tags come back', async () => {
  const entries = ['i-klingon', 'i-default', 'en-GB-oed', 'sgn-BE-FR'].map((tag) => entry('en', tag, 'a', 'b'));
  const { artifact } = await write(tmx, { resource: 'memory', entries });
  assert.deepEqual(await memory(artifact.file.data.content), { items: { resource: 'memory', entries }, skipped: [] });
  const row = await glossary(request('sourceLanguage,targetLanguage,term,approvedTranslation,forbiddenVariants,caseSensitive,domainTags\nen,i-klingon,a,b,,,'));
  assert.equal(row.artifact.items.terms[0].targetLanguage, 'i-klingon');
});

test('glossary csv: every delimiter is quoted, and the header alone decides which one it is', async () => {
  const term = { sourceLanguage: 'en', targetLanguage: 'de', term: 'x;=HYPERLINK(A1)', approvedTranslation: 'y\t=1+1', forbiddenVariants: [],
    caseSensitive: false, status: 'approved', domainTags: [] };
  const { artifact } = await write(glossary, { resource: 'glossary', terms: [term] });
  assert.ok(artifact.file.data.content.includes('en,de,"x;=HYPERLINK(A1)","y\t=1+1",'));
  assert.deepEqual((await glossary(request(artifact.file.data.content))).artifact.items.terms, [term]);
  const old = await glossary(request(`sourceLanguage,targetLanguage,term,approvedTranslation,forbiddenVariants,caseSensitive,domainTags\ren,de,t,${'a;'.repeat(20)},,,\r`));
  assert.equal(old.artifact.items.terms[0].approvedTranslation, 'a;'.repeat(20));
});

test('tmx: an entry XML cannot carry stays out of the export', async () => {
  const { artifact } = await write(tmx, { resource: 'memory', entries: [entry('en', 'de', 'a\u0001', 'b'), entry('en', 'de', 'c', 'd')] });
  assert.deepEqual(artifact.skipped, [{ reason: 'unsupported', count: 1 }]);
  assert.equal((await memory(artifact.file.data.content)).items.entries.length, 1);
});

test('tmx: broken and foreign files are refused', async () => {
  const unit = `<tu>${tuv('en', 'a')}${tuv('de', 'b')}</tu>`;
  for (const [content, code] of [
    ['', 'empty_input'], [body(''), 'empty_input'], ['no xml', 'invalid_input'], ['<xliff version="1.2"/>', 'invalid_input'],
    ['<tmx><body/></tmx>', 'invalid_input'], ['<tmx version="2.0"/>', 'unsupported_version'],
    [body(unit).replace('</body>', ''), 'invalid_input'], [body(unit).slice(0, -3), 'invalid_input'], [body(unit) + '<tmx version="1.4"/>', 'invalid_input'],
    [body(unit) + 'tail', 'invalid_input'], [body(`<tu>${tuv('en', '&nope;')}</tu>`), 'invalid_input'], [body(`<tu>${tuv('en', '&#0;')}</tu>`), 'invalid_input'],
    [body(unit, undefined, '<!DOCTYPE tmx [<!ENTITY a "b">]>'), 'unsupported_input'], [body(unit, undefined, '<?xml version="1.0" encoding="ISO-8859-1"?>'), 'unsupported_input'],
  ]) assert.equal((await tmx(request(content))).error?.code, code, content.slice(0, 90));
  assert.deepEqual(await tmx(request(`<tmx version="1.4">\n<body></tmx>`)), fail('invalid_input', { line: 2, column: 7 }));
  assert.deepEqual(await tmx(request('', { encoding: 'base64', bytes_base64: '/w==' })), fail('unsupported_input'));
});

// ---------------------------------------------------------------- glossary CSV

const HEADER = 'sourceLanguage,targetLanguage,term,approvedTranslation,forbiddenVariants,caseSensitive,domainTags';
const term = (changes = {}) => ({ sourceLanguage: 'en', targetLanguage: 'de', term: 'invoice', approvedTranslation: 'Rechnung',
  forbiddenVariants: [], caseSensitive: false, status: 'approved', domainTags: [], ...changes });
const terms = async (content) => (await glossary(request(content))).artifact;

test('glossary csv: terms come back exactly and drafts stay out', async () => {
  const kept = [term(), term({ term: 'a, "b"\nc', forbiddenVariants: ['Faktura', 'Beleg; alt'], caseSensitive: true, domainTags: ['finance', 'law'] })];
  const { artifact } = await write(glossary, { resource: 'glossary', terms: [...kept, term({ status: 'draft' }),
    term({ forbiddenVariants: ['a|b'] }), term({ term: ' padded' })] });
  assert.deepEqual(artifact.skipped, [{ reason: 'draft', count: 1 }, { reason: 'unsupported', count: 2 }]);
  assert.ok(artifact.file.data.content.startsWith(`\uFEFF${HEADER}\r\nen,de,invoice,Rechnung,,false,\r\n`));
  assert.deepEqual(await terms(artifact.file.data.content), { items: { resource: 'glossary', terms: kept }, skipped: [] });
});

test('glossary csv: a hand-made file, any column order, delimiter and spacing', async () => {
  const { items, skipped } = await terms('Term;ApprovedTranslation;sourcelanguage;targetLanguage;ForbiddenVariants;caseSensitive;domainTags;\n'
    + ' invoice ;Rechnung;en_US;de; Faktura | Beleg ||Beleg;TRUE;;\n;;;;;;;\nshort;kurz;en;de;;;\n;x;en;de;;;\nx;y;en;en-;;;\nx;y;en;de;;maybe;\n');
  assert.deepEqual(items.terms, [term({ sourceLanguage: 'en-US', forbiddenVariants: ['Faktura', 'Beleg'], caseSensitive: true }),
    term({ term: 'short', approvedTranslation: 'kurz' })]);
  assert.deepEqual(skipped, [{ reason: 'incomplete', count: 1 }, { reason: 'languages', count: 1 }, { reason: 'unsupported', count: 1 }]);
});

test('glossary csv: no value starts a formula, and each comes back', async () => {
  const kept = ['=1+1', "'=1+1", '-ing', '@home', "'tis"].map((name) => term({ term: name, forbiddenVariants: [`${name}x`] }));
  const { artifact } = await write(glossary, { resource: 'glossary', terms: kept });
  assert.doesNotMatch(artifact.file.data.content, /(?:^|,)"?[=+\-@]/m);
  assert.deepEqual((await terms(artifact.file.data.content)).items.terms, kept);
});

test('glossary csv: limits of the app are kept', async () => {
  const row = (variants, tags) => `en,de,t,u,${variants},,${tags}`;
  const many = (count) => Array.from({ length: count }, (_, index) => `v${index}`).join('|');
  const { items, skipped } = await terms([HEADER, row(many(256), many(16)), row(many(257), ''), row('', many(17)), row('', 'ä'.repeat(33)), row('', 'a\u0007')].join('\n'));
  assert.equal(items.terms.length, 1);
  assert.deepEqual(skipped, [{ reason: 'unsupported', count: 4 }]);
});

test('glossary csv: a file with other columns or broken rows is refused', async () => {
  for (const [content, expected] of [
    ['key,source,de\na,b,c\n', fail('invalid_input', { line: 1 })], [`${HEADER},notes\n`, fail('invalid_input', { line: 1 })],
    [`${HEADER},term\n`, fail('invalid_input', { line: 1 })], [HEADER.replace(',forbiddenVariants', ''), fail('invalid_input', { line: 1 })], [`${HEADER}\nen,de,a,b\n`, fail('invalid_input', { line: 2 })],
    [HEADER, fail('empty_input')], [' \n', fail('empty_input')],
    [`${HEADER}\nen,de,"a,b\n`, fail('invalid_input', { line: 2 })], [`${HEADER}\nen,de,a,b,,,,extra\n`, fail('invalid_input', { line: 2 })],
  ]) assert.deepEqual(await glossary(request(content)), expected, content);
});

test('terminology packages answer only their own target', async () => {
  for (const run of [tmx, glossary]) {
    assert.deepEqual(await run({ target: 'document-tabular', file: {}, sourceLanguage: 'en' }), fail('unsupported_input'));
    assert.deepEqual(await run({ target: 'terminology' }), fail('invalid_input'));
  }
});

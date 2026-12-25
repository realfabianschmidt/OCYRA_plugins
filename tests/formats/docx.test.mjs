import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unzip, zip } from './archive.mjs';
import docx from '../../plugins/format/docx/handler.js';

const MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const read = (name) => readFileSync(new URL(`../fixtures/docx/${name}`, import.meta.url));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const file = (bytes) => ({ filename: 'file.docx', mediaType: MEDIA_TYPE, data: { encoding: 'base64', bytes_base64: Buffer.from(bytes).toString('base64') } });
const load = (bytes) => docx({ target: 'document-paged', file: file(bytes), sourceLanguage: 'en' });
const track = async (bytes) => {
  const result = await load(bytes);
  assert.equal(result.status, 'ok', JSON.stringify(result.error));
  return result.artifact.track;
};
const write = (bytes, source, translations) => docx({ language: 'de', artifact: { target: 'document-paged', track: source },
  write: { revision: 3, original: file(bytes), translations } });
const code = async (result) => (await result).error?.code;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TYPES = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="${MEDIA_TYPE}.main+xml"/></Types>`;
const RELS = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="a" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
const wrap = (body) => `<w:document xmlns:w="${W}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:v="urn:v"><w:body>${body}<w:sectPr/></w:body></w:document>`;
const members = (xml, more = []) => [['[Content_Types].xml', TYPES], ['_rels/.rels', RELS], ['word/document.xml', xml], ...more]
  .map(([name, content]) => ({ name, content: Buffer.from(content) }));
const doc = (body, more) => zip(members(wrap(body), more));
const r = (text, style = '') => `<w:r>${style && `<w:rPr>${style}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (...runs) => `<w:p>${runs.join('')}</w:p>`;
const bodyOf = (bytes) => {
  const xml = unzip(bytes).get('word/document.xml').content.toString('utf8');
  return xml.slice(xml.indexOf('<w:body>') + 8, xml.indexOf('<w:sectPr/>'));
};
/** The body after one paragraph got another text. */
async function edit(body, text, index = 0) {
  const bytes = doc(body), source = await track(bytes), result = await write(bytes, source, [{ id: source.units[index].id, text }]);
  assert.equal(result.status, 'ok', JSON.stringify(result.error));
  return bodyOf(Buffer.from(result.artifact.file.data.bytes_base64, 'base64'));
}
const kinds = async (body) => (await track(doc(body))).units.map((unit) => `${unit.anchor.runs[0].kind}:${unit.source}`);

test('every paragraph of the body is a unit, in cells too, and equal texts stay two', async () => {
  const bytes = read('docx-source.docx'), { units, sourceSha256 } = await track(bytes);
  assert.equal(sourceSha256, sha(bytes));
  assert.deepEqual(units.map((unit) => unit.source.slice(0, 13)), ['North coast', 'Pier', 'Meeting point', 'Porto Nord · B', 'South coast', 'Pier', '01 Follow the'].map((text) => text.slice(0, 13)));
  assert.equal(new Set(units.map((unit) => unit.id)).size, 7);
  const route = units.at(-1);
  assert.equal(route.source.split('\n').length, 44);
  assert.equal(route.anchor.runs.length, 88);
  assert.ok(units.every((unit) => unit.anchor.runs.every((run) => run.kind === 'editable')));
});

test('unchanged text gives the very same file', async () => {
  for (const name of ['docx-source.docx', 'docx-full.docx', 'docx-language.docx']) {
    const bytes = read(name), source = await track(bytes);
    const { artifact } = await write(bytes, source, source.units.map(({ id, source: text }) => ({ id, text })));
    assert.equal(artifact.outputSha256, sha(bytes), name);
    assert.deepEqual(artifact.ranges.map(({ start, end }) => [start, end]), source.units.flatMap((unit) => unit.anchor.runs.map(({ start, end }) => [start, end])));
  }
});

test('one of two equal phrases changes, and every other part keeps its compressed bytes', async () => {
  const bytes = read('docx-source.docx'), source = await track(bytes), pier = source.units.filter((unit) => unit.source === 'Pier')[1];
  const { artifact } = await write(bytes, source, [{ id: pier.id, text: 'Schiffsanleger' }]);
  const output = Buffer.from(artifact.file.data.bytes_base64, 'base64'), [before, after] = [unzip(bytes), unzip(output)];
  assert.equal(artifact.outputSha256, sha(output));
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [name, member] of before) if (name !== 'word/document.xml') assert.ok(member.raw.equals(after.get(name).raw), name);
  const text = before.get('word/document.xml').content.toString(), at = text.lastIndexOf('>Pier<') + 1;
  assert.equal(after.get('word/document.xml').content.toString(), `${text.slice(0, at)}Schiffsanleger${text.slice(at + 4)}`);
  assert.deepEqual(artifact, (await write(bytes, source, [{ id: pier.id, text: 'Schiffsanleger' }])).artifact);
});

test('all paragraphs change and read back in their places', async () => {
  const bytes = read('docx-source.docx'), source = await track(bytes);
  const texts = source.units.map(({ id, source: text }) => ({ id, text: text.split('\n').map((line) => `Über & <${line}> – länger`).join('\n') }));
  const { artifact } = await write(bytes, source, texts);
  const again = await track(Buffer.from(artifact.file.data.bytes_base64, 'base64'));
  assert.deepEqual(again.units.map(({ id, source: text }) => ({ id, text })), texts);
  assert.deepEqual(again.units.map((unit) => unit.anchor.story), source.units.map((unit) => unit.anchor.story));
});

test('what stays the same keeps its formatting, the rest takes that of the text it replaces', async () => {
  const body = p(r('Read the '), r('whole manual', '<w:b/>'), r(' before use.'));
  assert.equal(await edit(body, 'Read the full guide before use.'), p(r('Read the '), r('full guide', '<w:b/>'), r(' before use.')));
  assert.equal(await edit(body, 'Read the whole manual twice before use.'), p(r('Read the '), r('whole manual', '<w:b/>'), r(' twice before use.')));
  // The new word begins like the old one, and is still set as one word.
  assert.equal(await edit(p(r('Pier'), r('!', '<w:b/>')), 'Pierre!'), p(r('Pierre'), r('!', '<w:b/>')));
  assert.equal(await edit(body, 'Lies das Handbuch.'), p('<w:r></w:r>', '<w:r><w:rPr><w:b/></w:rPr></w:r>', r('Lies das Handbuch.')));
});

test('a sentence Word cut into pieces of one formatting is one run', async () => {
  const body = p(r('Har', '<w:b/><w:lang w:val="en-US"/>'), '<w:proofErr w:type="spellStart"/>', r('bour ', '<w:b/>'), '<w:bookmarkStart w:id="1" w:name="x"/><w:bookmarkEnd w:id="1"/>', r('report', '<w:b/><w:noProof/>'));
  const [unit] = (await track(doc(body))).units;
  assert.deepEqual([unit.source, unit.anchor.runs], ['Harbour report', [{ start: 0, end: 14, kind: 'editable' }]]);
  const next = await edit(body, 'Hafenbericht');
  assert.ok(next.includes('<w:bookmarkStart w:id="1" w:name="x"/><w:bookmarkEnd w:id="1"/>') && next.includes('>Hafenbericht<') && !/bour|report/.test(next));
});

test('text stays on its side of a picture and in the formatting words had', async () => {
  const mark = '<w:r><w:footnoteReference w:id="2"/></w:r>', image = picture('inline'), tab = '<w:r><w:tab/></w:r>';
  assert.equal(await edit(p(tab, image, r('Caption')), '\tLegende'), p(tab, image, r('Legende')));
  assert.equal(await edit(p(r(' '), mark, r('Caption')), 'Eine Legende'), p('<w:r></w:r>', mark, r('Eine Legende')));
  assert.equal(await edit(p(tab, r('Caption')), 'A\tCaption'), p('<w:r><w:t xml:space="preserve">A</w:t><w:tab/><w:t xml:space="preserve">Caption</w:t></w:r>', '<w:r></w:r>'));
  assert.equal(await edit(p(tab, r('Title', '<w:b/>')), '\tTitel'), p(tab, r('Titel', '<w:b/>')));
  // What is left of a space between two words stays where it was.
  assert.equal(await edit(p(r('One'), r('  ', '<w:u/>'), r('two', '<w:b/>')), 'One two'), p(r('One'), r(' ', '<w:u/>'), r('two', '<w:b/>')));
});

test('words never land in a space of their own formatting', async () => {
  assert.equal(await edit(p(r('One'), r('  ', '<w:u/>'), r('two', '<w:b/>')), 'One, two'), p(r('One,'), r(' ', '<w:u/>'), r('two', '<w:b/>')));
  assert.equal(await edit(p(r('  ', '<w:u/>'), r('two', '<w:b/>')), 'Nur zwei'), p('<w:r><w:rPr><w:u/></w:rPr></w:r>', r('Nur zwei', '<w:b/>')));
});

test('a comment or bookmark keeps words, and one a field repeats locks the paragraph', async () => {
  const comment = (inner) => `<w:commentRangeStart w:id="1"/>${inner}<w:commentRangeEnd w:id="1"/>`, named = (inner) => `<w:bookmarkStart w:id="4" w:name="Fig"/>${inner}<w:bookmarkEnd w:id="4"/>`;
  assert.equal(await edit(p(r('The '), comment(r('harbour')), r(' is closed')), 'Zu'), p('<w:r></w:r>', comment(r('Zu')), '<w:r></w:r>'));
  assert.equal(await edit(p(r('The '), comment(r('harbour')), r(' is closed')), 'The port is closed'), p(r('The '), comment(r('port')), r(' is closed')));
  const repeat = p(field('begin'), '<w:r><w:instrText> REF F</w:instrText></w:r><w:r><w:instrText>ig \\h</w:instrText></w:r>', field('end'), r('x'));
  const partly = p(r('See '), named(r('Figure')), r(' now')), whole = p(named(r('Figure')));
  assert.deepEqual(await kinds(partly + whole), ['editable:See Figure now', 'editable:Figure']);
  assert.deepEqual(await kinds(partly + whole.replaceAll('Fig"', 'Other"') + repeat), ['protected:See Figure now', 'editable:Figure', 'protected:x']);
});

test('only the present formatting hides a text', async () => {
  const old = '<w:rPrChange w:id="5" w:author="a"><w:rPr><w:vanish/></w:rPr></w:rPrChange>';
  assert.deepEqual(await kinds(p(r('Shown '), r('again', old), r(' gone', '<w:vanish></w:vanish>'))), ['editable:Shown again']);
  assert.equal(await edit(p(r('Shown '), r('again', old)), 'Neu'), p(r('Neu'), `<w:r><w:rPr>${old}</w:rPr></w:r>`));
});

test('breaks, tabs, hyphens and spaces are characters of the text', async () => {
  const body = p('<w:r><w:tab/><w:t> one </w:t><w:br/><w:t xml:space="preserve"> two</w:t><w:noBreakHyphen/><w:t>x</w:t><w:softHyphen/><w:cr/><w:t><![CDATA[a&b]]>&amp;&#x41;</w:t></w:r>');
  assert.equal((await track(doc(body))).units[0].source, '\tone\n two\u2011x\u00AD\na&b&A');
  assert.equal(await edit(body, 'a\tb\r\nc\u2011d <&> "ä𝄞'), p('<w:r><w:t xml:space="preserve">a</w:t><w:tab/><w:t xml:space="preserve">b</w:t><w:br/><w:t xml:space="preserve">c</w:t>'
    + '<w:noBreakHyphen/><w:t xml:space="preserve">d &lt;&amp;&gt; "ä𝄞</w:t></w:r>'));
});

const picture = (kind) => `<w:r><w:drawing><wp:${kind}><w:txbxContent>${p(r('Inside'))}</w:txbxContent></wp:${kind}></w:drawing></w:r>`;
const field = (step) => `<w:r><w:fldChar w:fldCharType="${step}"/></w:r>`;
test('a paragraph plain text cannot describe is shown and locked', async () => {
  assert.deepEqual(await kinds([
    p(picture('inline'), r('Beside'), '<w:r><w:footnoteReference w:id="2"/></w:r>'), p(r('Around '), picture('anchor'), r('it')), p(r('Before '), picture('inline'), r('after')),
    p(r('Note'), '<w:r><w:footnoteReference w:id="2"/></w:r>', r(' inside')), p(r('Page '), '<w:fldSimple w:instr="PAGE">', r('3'), '</w:fldSimple>'),
    p('<w:hyperlink w:anchor="a">', r('All of '), r('a link'), '</w:hyperlink>'), p(r('Part of '), '<w:hyperlink w:anchor="a">', r('a link'), '</w:hyperlink>'),
    p(r('Old'), '<w:del w:id="1"><w:r><w:delText>gone</w:delText></w:r></w:del>', '<w:ins w:id="2">', r(' new'), '</w:ins>'),
    p('<w:pPr><w:rPr><w:del w:id="3"/></w:rPr></w:pPr>', r('Joined')), p(r('Column'), '<w:r><w:br w:type="page"/></w:r>'), p(r('  ')), p(r('Seen'), r('hidden', '<w:vanish/>'), r(' too', '<w:vanish w:val="0"/>')),
  ].join('')), ['editable:Beside', 'editable:Around it', 'protected:Before after', 'protected:Note inside', 'protected:Page 3', 'editable:All of a link',
    'protected:Part of a link', 'protected:Old new', 'protected:Joined', 'editable:Column', 'editable:Seen too']);
  // A table of contents is one field over many paragraphs, and Word writes a bound control itself.
  const control = (bound) => `<w:sdt><w:sdtPr>${bound}</w:sdtPr><w:sdtContent>${p(r('Title'))}</w:sdtContent></w:sdt>`;
  assert.deepEqual(await kinds(p(field('begin'), '<w:r><w:instrText>TOC</w:instrText></w:r>', field('separate'), r('One')) + p(r('Two')) + p(field('end')) + p(r('Three'))
    + control('<w:dataBinding w:xpath="/a"/>') + control('')), ['protected:One', 'protected:Two', 'editable:Three', 'protected:Title', 'editable:Title']);
  assert.deepEqual((await track(doc(p(r('Signed')), [['_xmlsignatures/sig1.xml', '<a/>']]))).units[0].anchor.runs, [{ start: 0, end: 6, kind: 'protected' }]);
});

test('sizes after the data, a comment, stored parts and another prefix are read and written', async () => {
  const xml = `\uFEFF<?xml version="1.0" encoding="UTF-8"?><document xmlns="http://purl.oclc.org/ooxml/wordprocessingml/main"><body><p><r><t>Pier</t></r></p></body></document>`;
  for (const method of [0, 8]) {
    const bytes = zip(members(xml).map((member) => ({ ...member, method })), { described: true, comment: 'made by hand' }), source = await track(bytes);
    const { artifact } = await write(bytes, source, [{ id: 'p1', text: 'Mole' }]);
    const output = Buffer.from(artifact.file.data.bytes_base64, 'base64');
    assert.equal(unzip(output).get('word/document.xml').content.toString(), xml.replace('<t>Pier', '<t xml:space="preserve">Mole'));
    assert.ok(output.toString('latin1').endsWith('made by hand'));
  }
});

test('hostile and unknown files are refused with a code', async () => {
  const good = members(wrap(p(r('Text')))), refused = async (entries, options, expected = 'unsupported_input') => assert.equal(await code(load(zip(entries, options))), expected);
  const extra = (entry) => [...good, { content: Buffer.from('x'), ...entry }];
  for (const name of ['../evil', '/evil', 'a\\b', 'c:evil', 'a//b', 'WORD/document.xml', 'word/vbaProject.bin', 'word/activeX/activeX1.xml']) await refused(extra({ name }));
  await refused(extra({ name: 'a', local: 'b' }));
  await refused(extra({ name: 'a', flags: 1 }));
  await refused(extra({ name: 'a', method: 12 }));
  await refused(extra({ name: 'bomb', size: 300 * 1024 * 1024 }), {}, 'resource_limit');
  const with_ = (xml, change = {}) => members(xml).map((member) => (member.name === 'word/document.xml' ? { ...member, ...change } : member));
  await refused(with_(wrap(p(r('Text'))), { size: 20 }));
  await refused(with_(wrap(p(r('Text'))), { crc: 1 }));
  await refused(with_(wrap(p(r('Text'))), { size: 40 * 1024 * 1024 }), {}, 'resource_limit');
  for (const xml of [`<!DOCTYPE a [<!ENTITY x "y">]>${wrap(p(r('&x;')))}`, wrap(p(r('&nbsp;'))), wrap(p(r('&#0;'))), wrap('<w:p>'), wrap('') + wrap(''), '<a/>', '', `<?xml version="1.0" encoding="UTF-16"?>${wrap(p(r('a')))}`,
    wrap('<q:p/>'), wrap(`${'<w:sdt>'.repeat(300)}${'</w:sdt>'.repeat(300)}`), wrap(p(field('end')))]) await refused(with_(xml));
  await refused(with_(Buffer.from(wrap(p(r('\xFF'))), 'latin1')));
  await refused(good.map((member) => (member.name[0] === '[' ? { ...member, content: Buffer.from(TYPES.replace('document.main', 'document.macroEnabled.main')) } : member)));
  await refused(good.map((member) => (member.name === '_rels/.rels' ? { ...member, content: Buffer.from(RELS.replace('Target=', 'TargetMode="External" Target=')) } : member)));
  await refused(with_(wrap(p(r(' ')))), {}, 'empty_input');
  await refused(with_(wrap(p(r('a')).repeat(4097))), {}, 'resource_limit');
  for (const bytes of [Buffer.from('no archive'), Buffer.from('D0CF11E0A1B11AE1', 'hex'), read('docx-source.docx').subarray(0, 4000), Buffer.concat([Buffer.from('x'), zip(good)]), Buffer.concat([zip(good), Buffer.from('x')])])
    assert.equal(await code(load(bytes)), 'unsupported_input');
});

test('a translation of another reading or of locked text is refused with its place', async () => {
  const bytes = doc(p(r('Free')) + p(r('Page '), '<w:fldSimple w:instr="PAGE">', r('3'), '</w:fldSimple>')), source = await track(bytes);
  assert.deepEqual((await write(bytes, source, [{ id: 'p1', text: 'Frei' }, { id: 'p2', text: 'Seite 3' }])).error, { code: 'unsupported_input', location: { item: 1 } });
  assert.deepEqual((await write(bytes, source, [{ id: 'p1', text: 'a\0' }])).error, { code: 'invalid_input', location: { item: 0 } });
  const other = structuredClone(source);
  other.units[0].source = 'Changed';
  assert.equal(await code(write(bytes, other, [{ id: 'p1', text: 'x' }])), 'unsupported_version');
});

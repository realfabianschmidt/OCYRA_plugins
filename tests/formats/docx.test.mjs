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
const wholeOf = (bytes) => {
  const xml = unzip(bytes).get('word/document.xml').content.toString('utf8');
  return xml.slice(xml.indexOf('<w:body>') + 8, xml.indexOf('<w:sectPr/>'));
};
/** Without the language new words name, which has a test of its own. */
const bodyOf = (bytes) => wholeOf(bytes).replace(/<w:lang w:val="de"\/>/g, '').replace(/<w:rPr><\/w:rPr>/g, '');
/** `Read <b>this</b>` with the codes the unit has, each by its label and in its order; `<b#2>` is the second of them. */
function coded(unit, written) {
  const codes = unit.markup.filter((token) => token.kind === 'code');
  const markup = written.split(/(<[^<>]+>)/).filter(Boolean).map((part) => {
    if (part[0] !== '<') return { kind: 'text', text: part };
    const [label, nth = '1'] = part.slice(1, -1).split('#');
    return codes.filter((code) => code.label === `<${label}>`)[nth - 1] ?? assert.fail(part);
  });
  return { id: unit.id, text: markup.map((token) => token.text ?? token.label).join(''), markup };
}
const place = async (body, written, index = 0) => {
  const bytes = doc(body), source = await track(bytes), result = await write(bytes, source, [coded(source.units[index], written)]);
  return result.status === 'ok' ? bodyOf(Buffer.from(result.artifact.file.data.bytes_base64, 'base64')) : result.error.code;
};
/** The body after one paragraph got another text. */
async function edit(body, text, index = 0) {
  const bytes = doc(body), source = await track(bytes), result = await write(bytes, source, [{ id: source.units[index].id, text }]);
  assert.equal(result.status, 'ok', JSON.stringify(result.error));
  return bodyOf(Buffer.from(result.artifact.file.data.bytes_base64, 'base64'));
}
const kinds = async (body) => (await track(doc(body))).units.map((unit) => `${unit.anchor.runs.some((run) => run.kind === 'editable') ? 'editable' : 'protected'}:${unit.source}`);

test('every paragraph of the body is a unit, in cells too, and equal texts stay two', async () => {
  const bytes = read('docx-source.docx'), { units, sourceSha256 } = await track(bytes);
  assert.equal(sourceSha256, sha(bytes));
  assert.deepEqual(units.map((unit) => unit.source.slice(0, 13)), ['North coast', 'Pier', 'Meeting point', 'Porto Nord · B', 'South coast', 'Pier', '01 Follow the'].map((text) => text.slice(0, 13)));
  assert.equal(new Set(units.map((unit) => unit.id)).size, 7);
  const route = units.at(-1);
  assert.equal(route.source.split('\n').length, 44);
  assert.equal(route.markup.filter((token) => token.kind === 'code').length, 88);
  assert.deepEqual(route.anchor.runs, [{ start: 0, end: route.source.length, kind: 'editable' }]);
  assert.ok(units.every((unit) => unit.anchor.runs.some((run) => run.kind === 'editable')));
});

test('unchanged text gives the very same file', async () => {
  for (const name of ['docx-source.docx', 'docx-full.docx', 'docx-language.docx']) {
    const bytes = read(name), source = await track(bytes);
    const { artifact } = await write(bytes, source, source.units.map(({ id, source: text, markup }) => ({ id, text, ...(markup && { markup }) })));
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
  assert.equal(after.get('word/document.xml').content.toString(), `${text.slice(0, at)}Schiffsanleger${text.slice(at + 4)}`.replace(/(?=<\/w:rPr><w:t[^>]*>Schiffsanleger)/, '<w:lang w:val="de"/>'));
  assert.deepEqual(artifact, (await write(bytes, source, [{ id: pier.id, text: 'Schiffsanleger' }])).artifact);
});

test('all paragraphs change and read back in their places', async () => {
  const bytes = read('docx-source.docx'), source = await track(bytes);
  const change = (text) => text.split('\n').map((line) => (line ? `Über & <${line}> – länger` : line)).join('\n');
  const texts = source.units.map(({ id, source: text, markup: old }) => {
    const markup = old?.map((token) => (token.kind === 'text' ? { ...token, text: change(token.text) } : token));
    return markup ? { id, text: markup.map((token) => token.text ?? token.label).join(''), markup } : { id, text: change(text) };
  });
  const { artifact } = await write(bytes, source, texts);
  const again = await track(Buffer.from(artifact.file.data.bytes_base64, 'base64'));
  assert.deepEqual(again.units.map(({ id, source: text }) => ({ id, text })), texts.map(({ id, text }) => ({ id, text })));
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
  const body = p(r('Har', '<w:b/><w:lang w:val="en-US"/>'), '<w:proofErr w:type="spellStart"/>', r('bour ', '<w:b/>'), '<w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/>', r('report', '<w:b/><w:noProof/>'));
  const [unit] = (await track(doc(body))).units;
  assert.deepEqual([unit.source, unit.anchor.runs], ['Harbour report', [{ start: 0, end: 14, kind: 'editable' }]]);
  const next = await edit(body, 'Hafenbericht');
  assert.ok(next.includes('<w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/>') && next.includes('>Hafenbericht<') && !/bour|report/.test(next));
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
  assert.deepEqual(await kinds(partly + whole), ['editable:See <bookmark>Figure</bookmark> now', 'editable:Figure']);
  assert.deepEqual(await kinds(partly + whole.replaceAll('Fig"', 'Other"') + repeat), ['editable:See <bookmark>Figure</bookmark> now', 'editable:Figure', 'editable:<field>x']);
  // Without the codes nobody knows which words the field shall repeat.
  const bytes = doc(partly + whole.replaceAll('Fig"', 'Other"') + repeat);
  assert.equal(await code(write(bytes, await track(bytes), [{ id: 'p1', text: 'Siehe Bild' }])), 'unsupported_input');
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
const NOTE = '<w:r><w:footnoteReference w:id="2"/></w:r>';
const field = (step) => `<w:r><w:fldChar w:fldCharType="${step}"/></w:r>`;
test('what stands between words is a code, and a tracked change locks', async () => {
  assert.deepEqual(await kinds([
    p(picture('inline'), r('Beside'), '<w:r><w:footnoteReference w:id="2"/></w:r>'), p(r('Around '), picture('anchor'), r('it')), p(r('Before '), picture('inline'), r('after')),
    p(r('Note'), '<w:r><w:footnoteReference w:id="2"/></w:r>', r(' inside')), p(r('Page '), '<w:fldSimple w:instr="PAGE">', r('3'), '</w:fldSimple>'),
    p('<w:hyperlink w:anchor="a">', r('All of '), r('a link'), '</w:hyperlink>'), p(r('Part of '), '<w:hyperlink w:anchor="a">', r('a link'), '</w:hyperlink>'),
    p(r('Old'), '<w:del w:id="1"><w:r><w:delText>gone</w:delText></w:r></w:del>', '<w:ins w:id="2">', r(' new'), '</w:ins>'),
    p('<w:pPr><w:rPr><w:del w:id="3"/></w:rPr></w:pPr>', r('Joined')), p(r('Column'), '<w:r><w:br w:type="page"/></w:r>'), p(r('  ')), p(r('Seen'), r('hidden', '<w:vanish/>'), r(' too', '<w:vanish w:val="0"/>')),
  ].join('')), ['editable:Beside', 'editable:Around <image>it', 'editable:Before <image>after', 'editable:Note<footnote> inside', 'editable:Page <field>', 'editable:All of a link',
    'editable:Part of <link>a link</link>', 'protected:Old new', 'protected:Joined', 'editable:Column', 'editable:Seen<hidden><font> too</font>']);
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
    assert.equal(unzip(output).get('word/document.xml').content.toString(), xml.replace('<t>Pier', '<rPr><lang val="de"/></rPr><t xml:space="preserve">Mole'));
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
  const bytes = doc(p(r('Free')) + p(r('Page '), '<w:ins w:id="2">', r('3'), '</w:ins>')), source = await track(bytes);
  assert.deepEqual((await write(bytes, source, [{ id: 'p1', text: 'Frei' }, { id: 'p2', text: 'Seite 3' }])).error, { code: 'unsupported_input', location: { item: 1 } });
  assert.deepEqual((await write(bytes, source, [{ id: 'p1', text: 'a\0' }])).error, { code: 'invalid_input', location: { item: 0 } });
  const other = structuredClone(source);
  other.units[0].source = 'Changed';
  assert.equal(await code(write(bytes, other, [{ id: 'p1', text: 'x' }])), 'unsupported_version');
});

test('formatting goes where the translator puts its codes', async () => {
  const body = p('<w:pPr><w:jc w:val="left"/></w:pPr>', r('Read the '), r('whole manual', '<w:b/>'), r(' and '), r('all notes', '<w:b/>'), r(' before use.'));
  const [unit] = (await track(doc(body))).units;
  assert.equal(unit.source, 'Read the <b>whole manual</b> and <b>all notes</b> before use.');
  assert.deepEqual(unit.markup.filter((token) => token.kind === 'code').map((token) => token.id), ['f1', '/f1', 'f2', '/f2']);
  assert.equal(await place(body, 'Vor Gebrauch <b#2>alle Hinweise</b#2> und das <b>ganze Handbuch</b> lesen.'),
    p('<w:pPr><w:jc w:val="left"/></w:pPr>', r('Vor Gebrauch '), r('alle Hinweise', '<w:b/>'), r(' und das '), r('ganze Handbuch', '<w:b/>'), r(' lesen.')));
  // A formatting may go, or come twice. Half of it says nothing.
  assert.equal(await place(body, 'Alles <b>lesen</b>'), p('<w:pPr><w:jc w:val="left"/></w:pPr>', r('Alles '), r('lesen', '<w:b/>')));
  assert.equal(await place(body, '<b>A</b> b <b>C</b>'), p('<w:pPr><w:jc w:val="left"/></w:pPr>', r('A', '<w:b/>'), r(' b '), r('C', '<w:b/>')));
  const small = p(r('A long beginning '), r('a', '<w:b/>'), r('b', '<w:i/>'));
  for (const lost of ['<b>a <i>b</i></b>', '<b>a <i>b</b></i>']) assert.equal(await place(small, lost), 'unsupported_input', lost);
  for (const half of ['<b>A', 'A</b>', '</b>A<b>', '<b><b>A</b></b>']) assert.equal(await place(body, half), 'unsupported_input', half);
  const labels = async (...runs) => (await track(doc(p(r('A long beginning '), ...runs)))).units[0].source;
  assert.equal(await labels(r('a', '<w:i/><w:iCs/>'), r('b', '<w:vertAlign w:val="superscript"/>'), r('c', '<w:b/><w:i/>'), r(' ', '<w:b/>'), r('_', '<w:u/>'), r(' ', '<w:u/>')),
    'A long beginning <i>a</i><sup>b</sup><font>c </font><u>_ </u>');
  assert.equal(await labels(r('a', '<w:b/>'), r(' '), r('b', '<w:b/>'), r(' '), r('c')), 'A long beginning <b>a b</b> c');
  assert.equal((await track(doc(p(r('Mostly bold here', '<w:b/>'), r(' not'))))).units[0].source, 'Mostly bold here<font> not</font>');
});

test('a link, a note, a picture and a field move with the words', async () => {
  const link = (inner) => `<w:hyperlink w:anchor="a">${inner}</w:hyperlink>`, note = '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r>';
  const page = [field('begin'), '<w:r><w:instrText> PAGE </w:instrText></w:r>', field('separate'), r('3', '<w:b/>'), field('end')].join('');
  const body = p(r('See '), link(r('the ', '<w:u/>') + r('map', '<w:u/><w:b/>')), note, r(' on page '), page);
  assert.deepEqual(await kinds(body), ['editable:See <link>the <b>map</b></link><footnote> on page <field>']);
  assert.equal(await place(body, 'Auf Seite <field> zeigt<footnote> <link>die <b>Karte</b></link> es'),
    p(r('Auf Seite '), page, r(' zeigt'), note, r(' '), link(r('die ', '<w:u/>') + r('Karte', '<w:u/><w:b/>')), r(' es')));
  for (const wrong of ['Ohne <link>alles</link>', 'Auf <field> <field> <link>x</link><footnote>', '<field><footnote></link>x<link>', '<field><footnote><link>x', 'Karte<link></link><footnote><field>']) assert.equal(await place(body, wrong), 'unsupported_input', wrong);
  // One run may hold all of it, and a picture in a link is one thing.
  const mixed = p('<w:r><w:rPr><w:i/></w:rPr><w:t>One</w:t><w:footnoteReference w:id="1"/><w:t>two</w:t><w:lastRenderedPageBreak/><w:br w:type="page"/><w:t>three</w:t></w:r>', '<w:hyperlink w:anchor="b">', picture('inline'), '</w:hyperlink>', r('!', '<w:i/>'));
  assert.deepEqual(await kinds(mixed), ['editable:One<footnote>two<break>three<link/>!']);
  const i = (inner) => `<w:r><w:rPr><w:i/></w:rPr>${inner}</w:r>`;
  assert.equal(await place(mixed, '<link/>Drei<break>eins<footnote>'), p(`<w:hyperlink w:anchor="b">${picture('inline')}</w:hyperlink>`, r('Drei', '<w:i/>'), i('<w:br w:type="page"/>'), r('eins', '<w:i/>'), i('<w:footnoteReference w:id="1"/>')));
});

test('a comment on some words moves with them and never ends before it begins', async () => {
  const body = p(r('The '), '<w:commentRangeStart w:id="1"/>', r('harbour'), '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>', r(' is closed'));
  assert.deepEqual(await kinds(body), ['editable:The <comment>harbour</comment> is closed']);
  assert.equal(await place(body, '<comment>Hafen</comment> zu'), p('<w:commentRangeStart w:id="1"/>', r('Hafen'), '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>', r(' zu')));
  assert.equal(await place(body, 'Zu</comment> der <comment>Hafen'), 'unsupported_input');
  // It may begin before the first word or end after the last, also around a link.
  const [begin, end] = ['<w:commentRangeStart w:id="1"/>', '<w:commentRangeEnd w:id="1"/>'];
  assert.deepEqual(await kinds(p(begin, r('One'), end, r(' two')) + p(r('one '), begin, r('two'), end) + p(begin, r('one two'), end)
    + p(begin, `<w:hyperlink w:anchor="a">${r('one')}${end}${r(' two')}</w:hyperlink>`)),
    ['editable:<comment>One</comment> two', 'editable:one <comment>two</comment>', 'editable:one two', 'editable:<comment><link>one</comment> two</link>']);
});

test('a field over paragraphs, a link made of a field and containers inside a sentence stay as they were', async () => {
  const old = (command) => p(r('See '), field('begin'), `<w:r><w:instrText> ${command}</w:instrText></w:r>`, field('separate'), r('the map'), field('end'));
  assert.deepEqual(await kinds(old('HYPERLINK "a"') + old('REF a')), ['protected:See the map', 'editable:See <field>']);
  assert.deepEqual(await kinds(p(r('A '), '<w:smartTag>', r('name', '<w:b/>'), '</w:smartTag>') + p(r('A '), '<w:sdt><w:sdtContent>', r('b'), '</w:sdtContent></w:sdt>')), ['editable:A name', 'protected:A b']);
});

test('a project that read the file before there were codes can still write it', async () => {
  const body = p(r('Read '), r('this', '<w:b/>')), bytes = doc(body), source = await track(bytes);
  const before = { ...source, units: [{ id: 'p1', source: 'Read this', anchor: { story: 'p1', runs: [{ start: 0, end: 5, kind: 'editable' }, { start: 5, end: 9, kind: 'editable' }] } }] };
  const result = await write(bytes, before, [{ id: 'p1', text: 'Read that' }]);
  assert.equal(bodyOf(Buffer.from(result.artifact.file.data.bytes_base64, 'base64')), p(r('Read '), r('that', '<w:b/>')));
  source.units[0].markup[1].id = 'f9';
  assert.equal(await code(write(bytes, source, [{ id: 'p1', text: 'x' }])), 'unsupported_version');
});

test('nothing hidden in a thing is torn, and no link lands in a link', async () => {
  const link = (inner) => `<w:hyperlink w:anchor="a">${inner}</w:hyperlink>`, sign = (id = 1) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
  const [begin, end] = ['<w:commentRangeStart w:id="1"/>', '<w:commentRangeEnd w:id="1"/>'];
  assert.equal(await place(p(r('See '), link(picture('inline')), r(' and '), link(r('here'))), 'Hier <link>dort <link/></link>'), 'unsupported_input');
  // Half a range inside a field or a picture's link cannot be placed, so there are no codes.
  const ref = (inner) => field('begin') + '<w:r><w:instrText> REF a</w:instrText></w:r>' + field('separate') + inner + r('3') + field('end');
  assert.deepEqual(await kinds(p(r('A '), ref(begin), r(' b'), end, r(' c')) + p(r('A '), link(begin + picture('inline')), r(' b'), end, r(' c')) + p(r('A '), ref(begin + end), r(' b'))),
    ['protected:A 3 b c', 'protected:A  b c', 'editable:A <field> b']);
  // A sign goes with the end of its own comment, also at a single point, and never before it.
  assert.deepEqual(await kinds(p(r('A '), begin, end, sign(), r(' b')) + p(r('A '), begin, r('b'), end, NOTE, sign(), r(' c')) + p(r('A '), link(picture('inline')), sign(), r(' b'))),
    ['editable:A <comment/> b', 'editable:A <comment>b</comment><footnote><comment/> c', 'editable:A <link/><comment/> b']);
  assert.equal(await place(p(r('A '), begin, r('b'), end, NOTE, sign(), r(' c')), 'A <comment/><comment>b</comment><footnote>'), 'unsupported_input');
});

test('a link made of a field is locked however it is written, and tracked formatting gets no codes', async () => {
  const split = p(r('See '), field('begin'), '<w:r><w:instrText> HYPER</w:instrText></w:r><w:r><w:instrText>LINK "x"</w:instrText></w:r>', field('separate'), r('the map'), field('end'));
  assert.deepEqual(await kinds(split + p(r('See '), `<w:fldSimple w:instr=' HYPERLINK "x" '>`, r('the map'), '</w:fldSimple>')), ['protected:See the map', 'protected:See the map']);
  const changed = (id) => `<w:rPrChange w:id="${id}" w:author="a"><w:rPr/></w:rPrChange>`;
  assert.deepEqual(await kinds(p(r('Alpha ', changed(1)), r('b', '<w:b/>'), r(' c', changed(2)), NOTE, r('d'))), ['protected:Alpha b cd']);
});

test('a break that clears a picture keeps doing so, and a typed code is refused', async () => {
  const body = p(r('One'), '<w:r><w:br w:clear="all"/></w:r>', r('two '), r('three', '<w:b/>'));
  assert.equal(await place(body, 'Eins<break>zwei <b>drei</b>'), p(r('Eins'), '<w:r><w:br w:clear="all"/></w:r>', r('zwei '), r('drei', '<w:b/>')));
  // Without codes it may not be lost, and at the end of a text it stays where it is.
  assert.equal(await code(write(doc(body), await track(doc(body)), [{ id: 'p1', text: 'Eins zwei drei' }])), 'unsupported_input');
  const clear = '<w:r><w:br w:clear="all"/></w:r>';
  assert.equal(await edit(p(clear, r('Hello'), clear), 'Hallo'), p(clear, r('Hallo'), clear));
  // The words a field shows are not the translator's, even when they are typed as they were.
  const numbered = doc(p(r('Page ', '<w:b/>'), field('begin'), '<w:r><w:instrText> PAGE </w:instrText></w:r>', field('separate'), r('3'), field('end'), r(' of the book')));
  assert.equal(await code(write(numbered, await track(numbered), [{ id: 'p1', text: 'Page 3 of the book' }])), 'unsupported_input');
  const bytes = doc(p(r('Read '), r('this', '<w:b/>'))), source = await track(bytes);
  assert.equal(await code(write(bytes, source, [{ id: 'p1', text: 'Lies <b>das</b>' }])), 'unsupported_input');
});

test('new words name their language, and nothing else does', async () => {
  const spoken = async (runs, text, language = 'de') => {
    const bytes = doc(p(...runs) + p(r('Stays'))), source = await track(bytes);
    const result = await docx({ language, artifact: { target: 'document-paged', track: source },
      write: { revision: 3, original: file(bytes), translations: [{ id: 'p1', text }] } });
    const body = wholeOf(Buffer.from(result.artifact.file.data.bytes_base64, 'base64'));
    assert.ok(body.endsWith(p(r('Stays'))), body);
    return body.slice(0, -p(r('Stays')).length);
  };
  const de = '<w:lang w:val="de"/>';
  assert.equal(await spoken([r('Old')], 'Neu'), p(r('Neu', de)));
  assert.equal(await spoken([r('Old', '<w:b/>')], 'Neu'), p(r('Neu', `<w:b/>${de}`)));
  assert.equal(await spoken(['<w:r><w:rPr/><w:t>Old</w:t></w:r>'], 'Neu'), p(r('Neu', de)));
  // In the order Word wants, before what another program added.
  assert.equal(await spoken([r('Old', '<w:b/><w:specVanish w:val="0"/><v:x/>')], 'Neu'), p(r('Neu', `<w:b/>${de}<w:specVanish w:val="0"/><v:x/>`)));
  // Only the letters of the new language get another name.
  const both = (val, east) => `<w:lang w:val="${val}" w:eastAsia="${east}"/>`;
  assert.equal(await spoken([r('Old', both('en-GB', 'ja-JP'))], 'Neu'), p(r('Neu', both('de', 'ja-JP'))));
  assert.equal(await spoken([r('Old', both('en-GB', 'ja-JP'))], '\u65B0', 'zh-CN'), p(r('\u65B0', both('en-GB', 'zh-CN'))));
  assert.equal(await spoken([r('Old', '')], '\u0E17', 'th'), p(r('\u0E17', '<w:lang w:bidi="th"/>')));
  assert.equal(await spoken([r('Old', '<w:lang w:val="en-GB"/>')], '\u05D7', 'he'), p(r('\u05D7', '<w:lang w:val="en-GB" w:bidi="he"/>')));
  // Words that stay the same belong to the translation too; a tab and a hidden word do not.
  const hidden = r('no', '<w:vanish/>'), tab = '<w:r><w:tab/></w:r>';
  assert.equal(await spoken([r('Berlin ', '<w:b/>'), tab, r('is old'), hidden], 'Berlin \tist alt'),
    p(r('Berlin ', `<w:b/>${de}`), tab, r('ist alt', de), hidden));
  assert.equal(await spoken([r('Old')], 'Neu', '"/><x'), p(r('Neu')));
});

test('words with codes name their language, and a field keeps its own', async () => {
  const body = p(r('See '), r('this', '<w:b/>'), r(' on '), field('begin'), '<w:r><w:instrText>PAGE</w:instrText></w:r>', field('separate'), r('three'), field('end'));
  const bytes = doc(body), source = await track(bytes);
  const result = await write(bytes, source, [coded(source.units[0], 'Siehe <b>dies</b> auf <field>')]);
  const whole = wholeOf(Buffer.from(result.artifact.file.data.bytes_base64, 'base64')), de = '<w:lang w:val="de"/>';
  assert.ok(whole.startsWith(`<w:p>${r('Siehe ', de)}${r('dies', `<w:b/>${de}`)}${r(' auf ', de)}`), whole);
  assert.ok(whole.includes(r('three')), whole);
});

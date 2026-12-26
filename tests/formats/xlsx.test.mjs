import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { unzip, zip } from './archive.mjs';
import xlsx from '../../plugins/format/xlsx/handler.js';

const MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const sample = readFileSync(new URL('../fixtures/xlsx/xlsx-source.xlsx', import.meta.url));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const file = (bytes) => ({ filename: 'file.xlsx', mediaType: MEDIA_TYPE, data: { encoding: 'base64', bytes_base64: Buffer.from(bytes).toString('base64') } });
const load = (bytes) => xlsx({ target: 'document-paged', file: file(bytes), sourceLanguage: 'en' });
const track = async (bytes) => {
  const result = await load(bytes);
  assert.equal(result.status, 'ok', JSON.stringify(result.error));
  return result.artifact.track;
};
const write = (bytes, source, translations) => xlsx({ language: 'de', artifact: { target: 'document-paged', track: source },
  write: { revision: 3, original: file(bytes), translations } });
const written = async (bytes, texts) => {
  const result = await write(bytes, await track(bytes), Object.entries(texts).map(([id, text]) => ({ id, text })));
  assert.equal(result.status, 'ok', JSON.stringify(result.error));
  return Buffer.from(result.artifact.file.data.bytes_base64, 'base64');
};
const code = async (result) => (await result).error?.code;
const texts = async (bytes) => Object.fromEntries((await track(bytes)).units.map((unit) => [unit.id, unit.source]));

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (list) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
/** A workbook of these sheets: [attributes, body, relationships]. */
function book(sheets, { shared = '', more = [], after = '', type = 'sheet' } = {}) {
  return zip([
    ['[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="${MEDIA_TYPE}.main+xml"/>${type === 'sheet' ? '' : `<Override PartName="/x" ContentType="${type}"/>`}</Types>`],
    ['_rels/.rels', rels([['a', 'officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', `<workbook xmlns="${NS}"><sheets>${sheets.map(([state], i) => `<sheet xmlns:r="${OFFICE}" name="S${i}" sheetId="${i + 1}" ${state} r:id="s${i}"/>`).join('')}</sheets>${after}</workbook>`],
    ['xl/_rels/workbook.xml.rels', rels([...sheets.map((_, i) => [`s${i}`, 'worksheet', `worksheets/sheet${i}.xml`]), ['t', 'sharedStrings', '/xl/sharedStrings.xml']])],
    ['xl/sharedStrings.xml', `<sst xmlns="${NS}">${shared}</sst>`],
    ...sheets.map(([, body], i) => [`xl/worksheets/sheet${i}.xml`, `<worksheet xmlns="${NS}">${body}</worksheet>`]),
    ...sheets.flatMap(([, , links], i) => (links ? [[`xl/worksheets/_rels/sheet${i}.xml.rels`, rels(links)]] : [])), ...more,
  ].map(([name, content]) => ({ name, content: Buffer.from(content) })));
}
const data = (...rows) => `<sheetData>${rows.map((cells, i) => `<row r="${i + 1}">${cells}</row>`).join('')}</sheetData>`;
const cell = (ref, text) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
const part = (bytes, name) => unzip(bytes).get(name).content.toString('utf8');

test('texts of visible sheets are units, numbers, formulas and hidden sheets are not', async () => {
  const { units, sourceSha256 } = await track(sample);
  assert.equal(sourceSha256, sha(sample));
  assert.deepEqual(units.map(({ id, source, anchor }) => [id, source, anchor.story, anchor.runs]), [
    ['s1.A1', 'Ferry timetable', 's1.A1', [{ start: 0, end: 15, kind: 'editable' }]], ['s1.A3', 'Pier', 's1.A3', [{ start: 0, end: 4, kind: 'editable' }]], ['s1.A4', 'Pier', 's1.A4', [{ start: 0, end: 4, kind: 'editable' }]]]);
});

test('one of two cells that share a text changes, and all else stays', async () => {
  const output = await written(sample, { 's1.A4': 'Anleger' }), [before, after] = [unzip(sample), unzip(output)];
  assert.deepEqual([...after.keys()], [...before.keys()]);
  for (const [name, member] of before) if (!/sheet1|workbook\.xml$/.test(name)) assert.ok(member.raw.equals(after.get(name).raw), name);
  assert.equal(part(output, 'xl/worksheets/sheet1.xml'), part(sample, 'xl/worksheets/sheet1.xml')
    .replace('<c r="A4" s="0" t="s"><v>0</v></c>', '<c r="A4" s="0" t="inlineStr"><is><t xml:space="preserve">Anleger</t></is></c>'));
  // A formula may repeat the text, so Excel works all of them out when it opens the file.
  assert.equal(part(output, 'xl/workbook.xml'), part(sample, 'xl/workbook.xml').replace('</definedNames>', '</definedNames><calcPr fullCalcOnLoad="1"/>'));
  assert.deepEqual(await texts(output), { 's1.A1': 'Ferry timetable', 's1.A3': 'Pier', 's1.A4': 'Anleger' });
  const all = { 's1.A1': 'Fahrplan', 's1.A3': 'Mole', 's1.A4': 'Anleger' };
  assert.deepEqual(await texts(await written(sample, all)), all);
});

test('unchanged texts give the very same file', async () => {
  assert.equal(sha(await written(sample, await texts(sample))), sha(sample));
});

test('a text is never a formula, and odd characters survive', async () => {
  const bytes = book([['', data(cell('A1', 'One') + cell('B1', 'a_x0041_b _x005F_x0041_'))]]);
  assert.deepEqual(await texts(bytes), { 's1.A1': 'One', 's1.B1': 'aAb _x0041_' });
  const wild = { 's1.A1': '=SUM(A1:A9)\n<b>&\r\u0007 _x0041_ 𝄞', 's1.B1': ' _x0041\r_xD800_x0041_ ' }, output = await written(bytes, wild);
  assert.deepEqual(await texts(output), wild);
  assert.ok(!part(output, 'xl/worksheets/sheet0.xml').includes('<f>'));
  assert.equal(part(output, 'xl/workbook.xml'), part(bytes, 'xl/workbook.xml'));
  assert.deepEqual((await write(bytes, await track(bytes), [{ id: 's1.B1', text: 'x'.repeat(32768) }])).error, { code: 'resource_limit', location: { item: 0 } });
});

test('formatted words of a shared text keep their formatting', async () => {
  const run = (text, bold) => `<r>${bold ? '<rPr><b/></rPr>' : ''}<t xml:space="preserve">${text}</t></r>`;
  const shared = `<si>${run('Read the ')}${run('manual', true)}${run(' first')}<rPh sb="0" eb="1"><t>aid</t></rPh></si><si><t>x</t></si>`;
  const bytes = book([['', data('<c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>0</v></c>')]], { shared });
  const [unit] = (await track(bytes)).units;
  assert.deepEqual([unit.source, unit.anchor.runs.length], ['Read the <b>manual</b> first', 1]);
  const [start, end] = unit.markup.filter((token) => token.kind === 'code'), text = (value) => ({ kind: 'text', text: value });
  const place = async (markup) => write(bytes, await track(bytes), [{ id: 's1.A1', text: markup.map((token) => token.text ?? token.label).join(''), markup }]);
  const placed = await place([start, text('Handbuch'), end, text(' zuerst\r\nlesen')]);
  assert.ok(part(Buffer.from(placed.artifact.file.data.bytes_base64, 'base64'), 'xl/worksheets/sheet0.xml')
    .includes(`<is>${run('Handbuch', true)}${run(' zuerst_x000D_\nlesen')}</is>`));
  assert.deepEqual((await place([start, text('Handbuch')])).error, { code: 'unsupported_input', location: { item: 0 } });
  assert.deepEqual((await place([start, end])).error, { code: 'unsupported_input', location: { item: 0 } });
  // The same words without their codes keep the formatting they have.
  assert.deepEqual(await written(bytes, { 's1.A1': 'Read the manual first' }), bytes);
  const output = await written(bytes, { 's1.A1': 'Read the guide first' });
  assert.ok(part(output, 'xl/worksheets/sheet0.xml').includes(`<is>${run('Read the ')}${run('guide', true)}${run(' first')}</is>`));
  // A run without a text is no run, and how the old text is read aloud goes with it.
  assert.ok(part(await written(bytes, { 's1.A1': 'Zuerst lesen' }), 'xl/worksheets/sheet0.xml').includes(`<is>${run('Zuerst lesen')}</is>`));
  const guided = book([['', data('<c r="A1" t="inlineStr"><is><t>東京都</t><rPh sb="0" eb="3"><t>トウキョウト</t></rPh><phoneticPr fontId="1"/></is></c>')]]);
  assert.ok(part(await written(guided, { 's1.A1': 'Tokio' }), 'xl/worksheets/sheet0.xml').includes('<is><t xml:space="preserve">Tokio</t></is>'));
  assert.equal(part(output, 'xl/sharedStrings.xml'), part(bytes, 'xl/sharedStrings.xml'));
});

test('hidden rows and columns are left alone; headers of a table and pivot results are locked', async () => {
  const bytes = book([['', `<cols><col min="2" max="3" hidden="1"/></cols><sheetData><row r="1">${cell('A1', 'Name')}${cell('B1', 'Secret')}${cell('D1', 'Free')}</row><row r="2">${cell('A2', 'Ferry')}</row>`
    + `<row r="3" hidden="1">${cell('A3', 'Hidden')}</row><row r="4">${cell('A4', 'Total')}</row><row r="9">${cell('H9', 'Pivot')}</row></sheetData><mergeCells count="1"><mergeCell ref="D1:E1"/></mergeCells>`,
  [['a', 'table', '../tables/table1.xml'], ['b', 'pivotTable', '../pivotTables/p.xml']]], ['state="veryHidden"', data(cell('A1', 'No'))]],
  { more: [['xl/tables/table1.xml', `<table xmlns="${NS}" ref="A1:C4" totalsRowCount="1"/>`], ['xl/pivotTables/p.xml', `<pivotTableDefinition xmlns="${NS}"><location ref="H8:I12"/></pivotTableDefinition>`]] });
  assert.deepEqual((await track(bytes)).units.map((unit) => `${unit.id}:${unit.anchor.runs[0].kind}`), ['s1.A1:protected', 's1.D1:editable', 's1.A2:editable', 's1.A4:protected', 's1.H9:protected']);
  assert.deepEqual((await write(bytes, await track(bytes), [{ id: 's1.A1', text: 'Titel' }])).error, { code: 'unsupported_input', location: { item: 0 } });
});

test('formulas of any sheet are worked out again, whatever the workbook said before', async () => {
  const sheets = [['', data(cell('A1', 'One'))], ['state="hidden"', data('<c r="A1" t="str"><f>S0!A1</f><v>One</v></c>')]];
  for (const [old, next] of [['<calcPr calcId="1"/>', '<calcPr calcId="1" fullCalcOnLoad="1"/>'], ['<calcPr fullCalcOnLoad="0" calcId="1"></calcPr>', '<calcPr calcId="1" fullCalcOnLoad="1"></calcPr>']])
    assert.ok(part(await written(book(sheets, { after: old }), { 's1.A1': 'Eins' }), 'xl/workbook.xml').includes(next));
});

test('a sheet at the edge costs nothing, and cells may leave out their place', async () => {
  const bytes = book([['', `<sheetData><row>${'<c t="inlineStr"><is><t>a</t></is></c>'}<c t="str"><v>b</v></c><c t="s"/></row><row r="1048576">${cell('XFD1048576', 'end')}</row></sheetData>`]]);
  assert.deepEqual(await texts(bytes), { 's1.A1': 'a', 's1.B1': 'b', 's1.XFD1048576': 'end' });
  assert.deepEqual(await texts(await written(bytes, { 's1.A1': 'x', 's1.B1': 'y' })), { 's1.A1': 'x', 's1.B1': 'y', 's1.XFD1048576': 'end' });
});

test('numbers are passed over without losing a text between them', async () => {
  const numbers = (row, from) => [...'ABCDEF'].slice(from).map((x) => `<c r="${x}${row}" t="n"><v>${row}</v></c>`).join('');
  const rows = Array.from({ length: 400 }, (_, i) => `<row r="${i + 1}">${i % 7 === 3 ? `${numbers(i + 1, 5)}<c r="G${i + 1}" t="s"><v>${i}</v></c><c r="H${i + 1}"><v>1</v></c>` : numbers(i + 1, 0)}</row>`);
  rows[20] = `<row r="21">${cell('A21', ' t="s" &lt;c t="str"')}<c r="B21" t="str"><f>A1</f><v>x</v></c>${cell('C21', 'after')}</row>`;
  const shared = Array.from({ length: 400 }, (_, i) => `<si><t>text ${i}</t></si>`).join(''), body = `<sheetData>${rows.join('')}</sheetData>`;
  const expected = Object.fromEntries(rows.flatMap((_, i) => (i === 20 ? [['s1.A21', ' t="s" <c t="str"'], ['s1.C21', 'after']] : i % 7 === 3 ? [[`s1.G${i + 1}`, `text ${i}`]] : [])));
  assert.deepEqual(await texts(book([['', body]], { shared })), expected);
  for (const [from, to] of [['A21" t=', 'A21"\nt='], ['</row>', '</row >'], ['<c r="A21', '<c\tr="A21']]) assert.deepEqual(await texts(book([['', body.replaceAll(from, to)]], { shared })), expected, to);
  // The same sheet with a comment is read cell by cell.
  assert.deepEqual(await texts(book([['', `<!-- x -->${body}`]], { shared: `<!-- x -->${shared}` })), expected);
});

test('hostile and unknown workbooks are refused with a code', async () => {
  const refused = async (bytes, expected = 'unsupported_input') => assert.equal(await code(load(bytes)), expected);
  const one = (row) => book([['', `<sheetData>${row}</sheetData>`]], { shared: '<si><t>a</t></si>' });
  for (const row of ['<row r="1"><c r="A1" t="s"><v>1</v></c></row>', '<row r="1"><c r="A1" t="s"><v>-1</v></c></row>', '<row r="1"><c r="A1" t="s"><v>99999999999</v></c></row>', `<row r="1">${cell('A2', 'x')}</row>`,
    `<row r="1">${cell('B1', 'x')}${cell('A1', 'x')}</row>`, `<row r="1">${cell('A1', 'x')}${cell('A1', 'x')}</row>`, `<row r="1048577">${cell('A1048577', 'x')}</row>`, `<row r="1">${cell('XFE1', 'x')}</row>`, `<row r="2">${cell('A2', 'x')}</row><row r="1">${cell('A1', 'x')}</row>`]) await refused(one(row));
  await refused(book([['', data(cell('A1', 'x'))]], { more: [['xl/macrosheets/sheet1.xml', '<a/>']] }));
  await refused(book([['', data(cell('A1', 'x'))]], { type: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml' }));
  await refused(book([['', data(cell('A1', 'x')), [['a', 'table', '../../../../table1.xml']]]]));
  await refused(book([['', data('<c r="A1"><v>1</v></c>')]]), 'empty_input');
  await refused(book([['', data(...Array.from({ length: 4097 }, (_, i) => cell(`A${i + 1}`, 'x')))]]), 'resource_limit');
  await refused(readFileSync(new URL('../fixtures/docx/docx-source.docx', import.meta.url)));
});

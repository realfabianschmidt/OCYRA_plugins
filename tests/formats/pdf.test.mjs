import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pdf from '../../plugins/format/pdf/handler.js';

const read = (name) => readFileSync(new URL(`../fixtures/pdf/${name}`, import.meta.url));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const file = (bytes, filename = 'file.pdf') => ({ filename, mediaType: 'application/pdf',
  data: { encoding: 'base64', bytes_base64: Buffer.from(bytes).toString('base64') } });
const load = async (bytes) => pdf({ target: 'document-paged', file: file(bytes), sourceLanguage: 'en' });
const track = async (name) => {
  const result = await load(read(name));
  assert.equal(result.status, 'ok', name);
  return result.artifact.track;
};
const fonts = [{ name: 'DINish-Regular', file: file(read('DINish-Regular.otf'), 'font') }];
const write = (bytes, source, translations, more = {}) => pdf({ language: 'de', artifact: { target: 'document-paged', track: source },
  write: { revision: 3, original: file(bytes), translations, fonts, ...more } });
const kind = (unit) => unit.anchor.runs[0].kind;

test('lines that wrap are one unit, and headings, cells and list points stay apart', async () => {
  const { units, sourceSha256 } = await track('report.pdf');
  assert.equal(sourceSha256, sha(read('report.pdf')));
  const texts = units.map((unit) => unit.source);
  assert.deepEqual([texts[0], ...texts.slice(3, 10)], ['Harbour report', 'First point of the list', 'Second point of the list',
    'Pier', 'Boats', 'North pier', 'South pier', 'Underlined words here']);
  assert.match(texts[1], /^The harbour opens .* northern pier and return .* Children travel free\.$/);
  assert.equal(units[1].anchor.regions.length, 3);
  assert.deepEqual(units.map(kind), units.map(() => 'editable'));
  assert.equal(units[0].anchor.font, 'DINish-SemiBold');
  assert.equal(units.at(-1).anchor.regions[0].page, 1);
  assert.equal(new Set(units.map((unit) => unit.anchor.story)).size, units.length);
});

test('text that cannot be set again cleanly is protected', async () => {
  const magazine = Object.fromEntries((await track('magazine.pdf')).units.map((unit) => [unit.source.slice(0, 13), kind(unit)]));
  assert.equal(magazine['On a gradient'], 'protected');
  assert.equal(magazine['Slanted label'], 'protected');
  assert.equal(magazine['Turned label'], 'editable');
  assert.equal(magazine['A rounded car'], 'editable');
  assert.ok((await track('pdf-form.pdf')).units.every((unit) => kind(unit) === 'protected'));
});

test('places follow the page as displayed', async () => {
  const [upright, turned] = [await track('report.pdf'), await track('turned.pdf')];
  const [a, b] = [upright.units[0].anchor.regions[0], turned.units[0].anchor.regions[0]];
  assert.deepEqual([b.width, b.height, b.y], [a.height, a.width, a.x]);
});

test('an export keeps the original first, answers for its bytes and reads back', async () => {
  const bytes = read('report.pdf'), source = await track('report.pdf');
  const translations = source.units.map((unit) => ({ id: unit.id, font: 0, text: unit.source.toUpperCase().slice(0, unit.source.length - 2) }));
  const result = await write(bytes, source, translations);
  assert.equal(result.status, 'ok');
  const { artifact } = result, output = Buffer.from(artifact.file.data.bytes_base64, 'base64');
  assert.equal(artifact.outputSha256, sha(output));
  assert.deepEqual([artifact.revision, artifact.sourceSha256, artifact.ranges.length], [3, sha(bytes), translations.length]);
  assert.deepEqual(artifact, (await write(bytes, source, translations)).artifact);
  const again = await load(output);
  const texts = again.artifact.track.units.map((unit) => unit.source).join(' ');
  for (const text of ['HARBOUR REPO', 'NORTH PI', 'Harbour report']) assert.ok(texts.includes(text), text);
});

test('an unchanged text needs no overlay', async () => {
  const bytes = read('pdf-source.pdf'), source = await track('pdf-source.pdf');
  const result = await write(bytes, source, [{ id: source.units[0].id, font: 0, text: source.units[0].source }]);
  assert.equal(result.artifact.outputSha256, sha(bytes));
});

test('what cannot be done is refused with a code', async () => {
  const code = async (result) => (await result).error?.code;
  assert.equal(await code(load(read('pdf-scan.pdf'))), 'empty_input');
  assert.equal(await code(load(Buffer.from('no pdf at all'))), 'unsupported_input');
  assert.equal(await code(load(read('report.pdf').subarray(0, 9000))), 'unsupported_input');
  const script = read('pdf-source.pdf').toString('latin1').replace('/Type /Catalog', '/Type /Catalog /OpenAction << /S /JavaScript /JS (1) >>');
  assert.equal(await code(load(Buffer.from(script, 'latin1'))), 'unsupported_input');
  const locked = read('pdf-source.pdf').toString('latin1').replace('/Root 1 0 R', '/Root 1 0 R /Encrypt << /Filter /Standard /V 1 /R 2 >>');
  assert.equal(await code(load(Buffer.from(locked, 'latin1'))), 'unsupported_input');
  const bytes = read('pdf-form.pdf'), source = await track('pdf-form.pdf'), [{ id }] = source.units;
  assert.deepEqual((await write(bytes, source, [{ id, font: 0, text: 'Abfahrt' }])).error, { code: 'unsupported_input', location: { item: 0 } });
  const other = structuredClone(source);
  other.units[0].source = 'Changed';
  assert.equal(await code(write(bytes, other, [{ id, font: 0, text: 'x' }])), 'unsupported_version');
});

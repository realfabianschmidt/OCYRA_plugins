import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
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

// One page of Helvetica lines: [x, y, size, text].
function page(lines, { before = '', extra = '', objects = [] } = {}) {
  const content = before + lines.map(([x, y, size, text]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET\n`).join('');
  const all = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R ${extra}>>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', ...objects];
  let text = '%PDF-1.7\n';
  const places = all.map((object, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(at).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(`${text}xref\n0 ${all.length + 1}\n0000000000 65535 f \n${places.join('')}trailer\n`
    + `<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`, 'latin1');
}
const texts = async (bytes) => (await load(bytes)).artifact.track.units.map((unit) => unit.source);

test('columns drawn row by row and cells stay apart, and small raised letters stay in their line', async () => {
  assert.deepEqual(await texts(page([[40, 500, 10, 'the harbour opens early and the'], [232, 500, 10, 'boats leave from the northern'],
    [40, 488, 10, 'pier at nine in the morning for'], [232, 488, 10, 'a trip around the three islands']])),
  ['the harbour opens early and the pier at nine in the morning for', 'boats leave from the northern a trip around the three islands']);
  assert.deepEqual(await texts(page([[40, 500, 10, 'Pier'], [140, 500, 10, 'Boats'], [40, 488, 10, 'North'], [140, 488, 10, 'Ferry']])),
    ['Pier', 'Boats', 'North', 'Ferry']);
  assert.deepEqual(await texts(page([[40, 500, 12, 'Area 40 m'], [94, 505, 7, '2'], [100, 500, 12, 'of sand']])), ['Area 40 m2 of sand']);
});

test('a page that counts in a larger unit has its places in points too', async () => {
  const region = async (extra) => {
    const { artifact } = await load(page([[40, 500, 12, 'Departure from the pier']], { extra }));
    const { x, y, width, height } = artifact.track.units[0].anchor.regions[0];
    return [x, y, width, height];
  };
  const [points, larger] = [await region(''), await region('/UserUnit 10 ')];
  larger.forEach((value, i) => assert.ok(Math.abs(value - 10 * points[i]) <= 12, `${value} and ${points[i]}`));
});

test('the place of a text never takes in what stands beside it', async () => {
  const lines = [[190, 486, 12, '12.50'], [40, 500, 12, 'Grilled vegetables with fresh herbs and'], [40, 486, 12, 'bread']];
  const [first, last] = (await load(page(lines))).artifact.track.units[0].anchor.regions;
  assert.ok(first.x + first.width > 24000);
  assert.ok(last.x + last.width < 19000 && last.x + last.width > 15000);
  // A number printed into the line itself cannot be kept, so the line is left alone.
  const over = (await load(page([[100, 500, 12, '7'], [40, 500, 12, 'Grilled vegetables with herbs']]))).artifact.track.units;
  assert.deepEqual(over.map(kind), ['protected']);
});

test('a script or a program start anywhere refuses the file, a link does not', async () => {
  const link = (action) => page([[40, 500, 12, 'Departure']], { extra: '/Annots [6 0 R] ',
    objects: [`<< /Type /Annot /Subtype /Link /Rect [40 495 170 515] /A << ${action} >> >>`] });
  assert.equal((await load(link('/S /URI /URI (https://example.org)'))).status, 'ok');
  for (const action of ['/S /JavaScript /JS (1)', '/S /Launch /F (a.exe)', '/S /URI /URI (a) /Next [<< /S /SubmitForm /F (a) >>]', '/S /Rendition /JS (1)'])
    assert.equal((await load(link(action))).error?.code, 'unsupported_input', action);
});

test('a text the font does not cover is still written, and inks stay inks', async () => {
  const bytes = page([[40, 500, 12, 'Black words on ink']], { before: '0.9 0.5 0.1 0 k 20 480 300 50 re f 0 0 0 1 k\n' });
  const source = (await load(bytes)).artifact.track, [{ id }] = source.units;
  assert.equal((await write(bytes, source, [{ id, font: 0, text: '港口报告' }])).status, 'ok');
  const { artifact } = await write(bytes, source, [{ id, font: 0, text: 'Schwarz' }]);
  const output = Buffer.from(artifact.file.data.bytes_base64, 'base64'), text = output.toString('latin1');
  const drawn = [...text.matchAll(/\/Length (\d+)[^>]*>>\s*stream\r?\n/g)].map((found) => {
    const start = found.index + found[0].length;
    try { return inflateSync(output.subarray(start, start + Number(found[1]))).toString('latin1'); } catch { return ''; }
  }).find((part) => /\/Overlay/.test(part));
  assert.match(drawn, /0\.9 0\.5 0\.1 0 k[\s\S]*0 0 0 1 k/);
});

// Fonts for East Asian text name little room below the line; the letters go deeper than that.
test('letters below the line are covered, and a rule below them stays', async () => {
  const shallow = (bytes) => Buffer.from(bytes.toString('latin1').replace('/BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '/BaseFont /Shallow /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 122 /Widths [' + Array(91).fill(500).join(' ')
    + '] /FontDescriptor << /Type /FontDescriptor /FontName /Shallow /Flags 32 /FontBBox [0 -250 1000 900] /ItalicAngle 0'
    + ' /Ascent 880 /Descent -120 /CapHeight 733 /StemV 95 >> >>'), 'latin1');
  const below = async (text, before = '', change = (track) => track) => {
    const bytes = shallow(page([[40, 500, 20, text]], { before })), source = change((await load(bytes)).artifact.track);
    const unit = source.units.find((one) => one.source === text), [region] = unit.anchor.regions;
    const { artifact } = await write(bytes, source, [{ id: unit.id, font: 0, text: 'Neu' }]);
    const output = Buffer.from(artifact.file.data.bytes_base64, 'base64'), all = output.toString('latin1');
    const drawn = [...all.matchAll(/\/Length (\d+)[^>]*>>\s*stream\r?\n/g)].map((found) => {
      const start = found.index + found[0].length;
      try { return inflateSync(output.subarray(start, start + Number(found[1]))).toString('latin1'); } catch { return ''; }
    }).find((part) => /\/Overlay/.test(part));
    const lowest = Math.min(...[...drawn.matchAll(/[\d.]+ ([\d.]+) [ml]\b/g)].map((found) => Number(found[1])));
    return { cover: 500 - lowest, region: (region.y + region.height) / 100 - 100 };
  };
  const near = (value, wanted) => assert.ok(Math.abs(value - wanted) < 0.05, `${value} is not ${wanted}`);
  const deep = await below('Language');
  near(deep.cover, 6.2);
  near(deep.region, 6.2);
  // A text without such letters is covered as before.
  near((await below('Harbour')).cover, 3.6);
  // The line of a table cell is not painted over.
  near((await below('Language', '0.5 w 30 495 m 300 495 l S\n')).cover, 3.6);
  // A thick one is as wide as it is drawn, not as thin as its path.
  near((await below('Language', '3 w 30 493 m 300 493 l S\n')).cover, 3.6);
  // The marks over the capitals of the next text stay too: they begin 20 points over its baseline.
  near((await below('Language', '0 0 1 rg BT /F1 20 Tf 40 475 Td (\xDCBER) Tj ET 0 g\n')).cover, 5);
  // A place an earlier version measured holds the cover.
  near((await below('Language', '', (track) => { track.units[0].anchor.regions[0].height -= 260; return track; })).cover, 4.5);
});

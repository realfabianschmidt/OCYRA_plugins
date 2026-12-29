// API v1: explicit results, no ambient or host access. Bundled into plugins/format/pdf/handler.js.
import { open, read, Refusal } from './document.js';
import { decode, encode, sha256 } from './bytes.js';
import { draw } from './write.js';

const MEDIA_TYPE = 'application/pdf';
const file = ({ data }) => {
  if (data?.encoding !== 'base64') throw new Refusal('invalid_input');
  return decode(data.bytes_base64);
};

async function importFile(request) {
  if (request.target !== 'document-paged') throw new Refusal('invalid_input');
  const bytes = file(request.file), doc = await open(bytes), units = await read(doc, bytes);
  if (!units.length) throw new Refusal('empty_input');
  return { target: 'document-paged', track: {
    sourceLanguage: request.sourceLanguage,
    sourceSha256: sha256(bytes),
    units: units.map(({ id, text, editable, regions, font }) => ({
      id, source: text,
      anchor: { story: id, runs: [{ start: 0, end: text.length, kind: editable ? 'editable' : 'protected' }], regions,
        ...(font ? { font } : {}) },
    })),
  } };
}

// A cover stays in the place the project knows, which an earlier version of this package may have
// measured a little smaller. The app allows one point around it.
const within = ([x0, y0, x1, y1], { x, y, width, height }) => [Math.max(x0, x / 100 - 0.9), Math.max(y0, y / 100 - 0.9),
  Math.min(x1, (x + width) / 100 + 0.9), Math.min(y1, (y + height) / 100 + 0.9)];

async function exportFile({ artifact, language, write }) {
  if (artifact?.target !== 'document-paged' || !write || typeof language !== 'string') throw new Refusal('invalid_input');
  const bytes = file(write.original), doc = await open(bytes);
  const known = new Map(artifact.track.units.map((unit) => [unit.id, unit]));
  // A page takes a while to read, and only the ones with a translation are written on.
  const wanted = new Set(write.translations.map(({ id }) => Number(/^p(\d{1,4})-/.exec(id)?.[1]) - 1));
  const units = new Map((await read(doc, bytes, wanted)).map((unit) => [unit.id, unit]));
  const jobs = [], ranges = [];
  write.translations.forEach(({ id, text, font }, item) => {
    const unit = units.get(id), stored = known.get(id);
    // Another version of this package may have read the file differently.
    if (!unit || stored?.source !== unit.text) throw new Refusal('unsupported_version', { item });
    if (unit.editable) {
      if (font === undefined) throw new Refusal('invalid_input', { item });
      if (text !== unit.text) {
        const { regions } = stored.anchor;
        const covers = unit.covers.map((cover, i) => (regions[i] ? within(cover, regions[i]) : cover));
        jobs.push({ unit: { ...unit, covers }, text, font });
      }
    } else if (text !== unit.text) throw new Refusal('unsupported_input', { item });
    ranges.push({ id, story: id, run: 0, start: 0, end: text.length });
  });
  // The file names the new language as its own only if nothing in it stays in the old one.
  const changed = new Set(jobs.map((job) => job.unit.id));
  const whole = artifact.track.units.every((unit) => changed.has(unit.id));
  const used = [...new Set(jobs.map((job) => job.font))].sort((a, b) => a - b);
  const fonts = used.map((index) => ({ name: write.fonts[index].name, bytes: file(write.fonts[index].file) }));
  for (const job of jobs) job.font = used.indexOf(job.font);
  const output = jobs.length ? await draw(doc, jobs, fonts, language, whole) : bytes;
  return {
    revision: write.revision,
    sourceSha256: artifact.track.sourceSha256,
    outputSha256: sha256(output),
    file: { filename: write.original.filename, mediaType: MEDIA_TYPE, data: { encoding: 'base64', bytes_base64: encode(output) } },
    ranges,
  };
}

export default async function pdf(request) {
  try {
    return { status: 'ok', artifact: await (request?.write ? exportFile(request) : importFile(request)) };
  } catch (error) {
    if (error instanceof Refusal)
      return { status: 'error', error: { code: error.code, ...(error.location ? { location: error.location } : {}) } };
    throw error;
  }
}

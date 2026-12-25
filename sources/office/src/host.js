// API v1: explicit results, no ambient or host access. One frame around the reader and writer of a format.
import { decode, encode, sha256 } from '../../pdf/src/bytes.js';
import { share } from './pieces.js';
import { Refusal, refuse } from './refusal.js';

const MAX_UNITS = 4096;
const file = ({ data }) => (data?.encoding === 'base64' ? decode(data.bytes_base64) : refuse('invalid_input'));
const runsOf = (unit) => (unit.locked ? [{ start: 0, end: unit.text.length, kind: 'protected' }]
  : unit.groups.map(({ start, end }) => ({ start, end, kind: 'editable' })));

export function plugin({ mediaType, read, write }) {
  const importFile = (request) => {
    if (request.target !== 'document-paged') refuse('invalid_input');
    const bytes = file(request.file), { units } = read(bytes);
    if (!units.length) refuse('empty_input');
    if (units.length > MAX_UNITS) refuse('resource_limit');
    return { target: 'document-paged', track: { sourceLanguage: request.sourceLanguage, sourceSha256: sha256(bytes),
      units: units.map((unit) => ({ id: unit.id, source: unit.text, anchor: { story: unit.id, runs: runsOf(unit) } })) } };
  };
  const exportFile = ({ artifact, write: job }) => {
    if (artifact?.target !== 'document-paged') refuse('invalid_input');
    const bytes = file(job.original), document = read(bytes);
    const units = new Map(document.units.map((unit) => [unit.id, unit]));
    const known = new Map(artifact.track.units.map((unit) => [unit.id, unit]));
    const edits = [], ranges = [];
    job.translations.forEach(({ id, text }, item) => {
      const unit = units.get(id), stored = known.get(id);
      // Another version of this package may have read the file differently.
      if (!unit || stored?.source !== unit.text) refuse('unsupported_version', { item });
      if (unit.locked && text !== unit.text) refuse('unsupported_input', { item });
      const slices = unit.locked ? [[0, text.length]] : share(unit, text);
      if (text !== unit.text) edits.push({ unit, text, slices, item });
      const used = slices.map(([start, end], run) => ({ id, story: id, run, start, end })).filter(({ start, end }) => end > start);
      ranges.push(...(used.length ? used : [{ id, story: id, run: 0, start: 0, end: 0 }]));
    });
    const output = edits.length ? write(document, edits) : bytes;
    return { revision: job.revision, sourceSha256: artifact.track.sourceSha256, outputSha256: sha256(output),
      file: { filename: job.original.filename, mediaType, data: { encoding: 'base64', bytes_base64: encode(output) } }, ranges };
  };
  return async function run(request) {
    try {
      return { status: 'ok', artifact: request?.write ? exportFile(request) : importFile(request) };
    } catch (error) {
      if (error instanceof Refusal)
        return { status: 'error', error: { code: error.code, ...(error.location ? { location: error.location } : {}) } };
      throw error;
    }
  };
}

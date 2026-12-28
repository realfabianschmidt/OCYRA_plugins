// An example, not a product. A line is `<start in ms> <end in ms> <text>`. In a text, \n is a line break and
// \\ a backslash, so that whatever a text holds is read again as it was written.
const MS = 254016000n;
const written = (text) => text.replaceAll('\\', '\\\\').replace(/\r\n?|\n/g, '\\n');
const plain = (text) => text.replace(/\\([\\n])/g, (_, kind) => (kind === 'n' ? '\n' : kind));
const failed = (code, line) => ({ status: 'error', error: { code, ...(line ? { location: { line } } : {}) } });

function read(file) {
  if (file.data.encoding !== 'text') return failed('unsupported_input');
  const lines = file.data.content.split(/\r?\n/);
  const subtitles = [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const [, start, end, text] = /^(\d{1,12}) (\d{1,12}) (.*\S.*)$/s.exec(line) ?? [];
    if (!text || BigInt(end) <= BigInt(start)) return failed('invalid_input', index + 1); // says where
    subtitles.push({ id: `line-${index + 1}`, startTime: String(BigInt(start) * MS), endTime: String(BigInt(end) * MS),
      text: plain(text) });
  }
  if (!subtitles.length) return failed('empty_input');
  return { status: 'ok', artifact: { target: 'media-subtitle', track: { subtitles } } };
}

function write({ track }) {
  const content = track.subtitles.map((cue) => (
    `${BigInt(cue.startTime) / MS} ${BigInt(cue.endTime) / MS} ${written(cue.text)}\n`)).join('');
  return { status: 'ok', artifact: { filename: 'subtitles.lines', mediaType: 'text/plain', data: { encoding: 'text', content } } };
}

// An import has a file, an export has what the project holds.
export default async (request) => (request.file ? read(request.file) : write(request.artifact));

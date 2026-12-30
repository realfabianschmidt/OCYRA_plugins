import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

// Mirrors the Rust PluginManifestV1 rules for a provider package, as tests/formats/packages.test.mjs
// does for format packages.
const KEYS = ['id', 'name', 'version', 'plugin_api_version', 'role', 'runtime', 'entry', 'testable', 'capabilities', 'limits',
  'description', 'family', 'settings_schema', 'audioInput', 'engine', 'locales'];
const LIMITS = ['maxBatchItems', 'maxInputBytes', 'maxOutputBytes', 'timeoutMs', 'memoryBytes'];
const REACH = {
  'translation-plugin-deepl': { kind: 'host.http', hosts: ['api.deepl.com', 'api-free.deepl.com'] },
  'speech-plugin-voxtral': { kind: 'host.http', hosts: ['api.mistral.ai'] },
  'translation-plugin-ollama': { kind: 'host.local', ports: [11434] },
  'speech-plugin-whisper-cpp': { kind: 'host.local', ports: [8080, 8178] },
  'speech-plugin-parakeet': { kind: 'host.program' },
  'speech-plugin-speakers': { kind: 'host.program' },
  'translation-plugin-llama-cpp': { kind: 'host.program' },
};
// It hears a whole recording in one call and gives turns, not text.
const VOICES = 'speakers';
const packages = ['translation', 'speech'].flatMap((family) => (existsSync(join('plugins', family))
  ? readdirSync(join('plugins', family)).map((name) => ({ family, name, directory: join('plugins', family, name) })) : []));
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

test('every provider package has a valid v1 manifest, declared hosts and EN/DE/FR locales', () => {
  assert.ok(packages.length);
  for (const { family, name, directory } of packages) {
    const manifest = read(join(directory, 'manifest.json'));
    const speech = family === 'speech', whole = name === VOICES;
    assert.ok(Object.keys(manifest).every((key) => KEYS.includes(key)), name);
    assert.equal(manifest.id, `${family}-plugin-${name}`);
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.equal(manifest.plugin_api_version, 1);
    assert.deepEqual([manifest.role, manifest.family, manifest.runtime],
      [whole ? 'speech.diarization' : speech ? 'speech.transcription' : 'translation', family, { mode: 'quickjs' }]);
    assert.ok(existsSync(join(directory, manifest.entry)));
    assert.deepEqual(manifest.capabilities[0], REACH[manifest.id]);
    assert.deepEqual(manifest.capabilities.slice(1), speech ? [] : [{ kind: 'host.terminology' }]);
    assert.deepEqual(Object.keys(manifest.limits).sort(), [...LIMITS].sort());
    assert.ok(Object.values(manifest.limits).every((value) => Number.isSafeInteger(value) && value > 0));
    assert.ok(manifest.limits.timeoutMs <= (whole ? 3600000 : 600000) && manifest.limits.memoryBytes <= 256 * 1024 * 1024);
    assert.equal(Boolean(manifest.audioInput), speech);
    if (speech) {
      const { mediaTypes, maxBytes, maxDurationMs } = manifest.audioInput;
      assert.deepEqual(mediaTypes, ['audio/wav']);
      assert.ok(maxBytes >= 400000 && maxBytes <= (whole ? 256 : 64) * 1024 * 1024);
      assert.ok(maxDurationMs >= 10000 && maxDurationMs <= (whole ? 8100000 : 3600000));
    }
    // What a package loads runs on both systems, comes from one state of one place, and names its licence.
    assert.equal(Boolean(manifest.engine), REACH[manifest.id].kind === 'host.program');
    if (manifest.engine) {
      const { programs, models } = manifest.engine;
      assert.deepEqual([...new Set(programs.map((item) => item.system))].sort(), ['aarch64-apple-darwin', 'x86_64-pc-windows-msvc']);
      const downloads = [...programs.flatMap((item) => item.archives), ...models.flatMap((item) => item.files)].map((item) => item.download);
      for (const { url, bytes, sha256, licence } of downloads) {
        assert.match(url, /^https:\/\/(github\.com\/[^?#]+\/releases\/download\/[^/]+|huggingface\.co\/[^?#]+\/resolve\/[0-9a-f]{40})\/[^/?#]+$/);
        assert.ok(Number.isSafeInteger(bytes) && bytes > 0 && /^[0-9a-f]{64}$/.test(sha256));
        assert.ok(['Apache-2.0', 'MIT', 'CC-BY-4.0'].includes(licence), licence);
      }
      assert.equal(new Set(models.map((item) => item.files.map((file) => file.name).join())).size, 1);
    }
    const keys = manifest.settings_schema.map((field) => field.key);
    assert.equal(new Set(keys).size, keys.length);
    const secrets = manifest.settings_schema.filter((field) => field.schema.secret);
    assert.deepEqual(secrets.map((field) => [field.key, field.required, 'default' in field.schema]), 
      REACH[manifest.id].kind !== 'host.http' ? [] : [['apiKey', true, false]]);
    for (const field of manifest.settings_schema) {
      if (field.schema.type === 'enum') assert.ok(field.schema.values.includes(field.schema.default), field.key);
      if (field.credential) assert.ok(field.schema.secret && !field.credential.prefix.startsWith(' '));
    }
    assert.deepEqual(Object.keys(manifest.locales).sort(), ['de', 'en', 'fr']);
    // Every label has its text in every language; a choice has one where its value is not a word (app brief 152).
    const labels = ['description', 'title', ...keys.map((key) => 'setting.' + key)];
    const choices = manifest.settings_schema.flatMap(({ key, schema }) =>
      (schema.values ?? []).map((value) => `setting.${key}.${value}`));
    const english = Object.keys(read(join(directory, manifest.locales.en)));
    for (const path of Object.values(manifest.locales)) {
      const bundle = read(join(directory, path));
      for (const label of labels) assert.ok(label in bundle, path + ' ' + label);
      for (const key of Object.keys(bundle)) {
        assert.ok(english.includes(key), path + ' ' + key);
        assert.ok(labels.includes(key) || choices.includes(key), path + ' ' + key);
      }
      assert.ok(Object.values(bundle).every((value) => typeof value === 'string' && value));
    }
  }
});

// The packages cannot import a shared module, so each carries a copy of its prelude. Keep the copies equal.
test('shared provider, speech and model preludes are identical', () => {
  const section = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  for (const [start, end, members] of [
    ['// ---- shared provider prelude', '// ---- end of shared prelude ----', packages],
    ['// ---- shared speech prelude', '// ---- end of speech prelude ----', packages.filter((item) => item.family === 'speech' && item.name !== VOICES)],
    ['// ---- shared model prelude', '// ---- end of model prelude ----',
      packages.filter((item) => ['ollama', 'llama-cpp'].includes(item.name))],
  ]) {
    const preludes = members.map(({ name, directory }) => {
      const text = section(readFileSync(join(directory, 'handler.js'), 'utf8'), start, end);
      assert.ok(text.startsWith(start), name);
      return text;
    });
    assert.ok(preludes.every((prelude) => prelude === preludes[0]), start);
  }
});

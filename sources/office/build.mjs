// Bundles the one script of the Word and of the Excel package: node build.mjs. Both are committed; --check compares it.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

for (const name of ['docx', 'xlsx']) {
  const out = fileURLToPath(new URL(`../../plugins/format/${name}/handler.js`, import.meta.url));
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    root: fileURLToPath(new URL('.', import.meta.url)),
    build: {
      write: false,
      target: 'es2022',
      minify: false,
      lib: { entry: fileURLToPath(new URL(`src/${name}.js`, import.meta.url)), formats: ['es'] },
      rollupOptions: { output: { codeSplitting: false } },
    },
  });
  const chunks = (Array.isArray(result) ? result : [result]).flatMap((part) => part.output);
  if (chunks.length !== 1) throw new Error('expected one chunk');
  const code = '// Generated from sources/office by build.mjs. Contains fflate: see NOTICES.txt.\n' + chunks[0].code;
  if (process.argv.includes('--check')) {
    if (readFileSync(out, 'utf8') !== code) throw new Error('handler.js is not the built one');
  } else writeFileSync(out, code);
  console.log(JSON.stringify({ name, bytes: Buffer.byteLength(code) }));
}

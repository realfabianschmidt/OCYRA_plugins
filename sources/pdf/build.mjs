// Bundles the package's one script: node build.mjs. The result is committed; --check compares it.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const OUT = fileURLToPath(new URL('../../plugins/format/pdf/handler.js', import.meta.url));
const once = (source, from, to) => {
  if (source.split(from).length !== 2) throw new Error('PDF.js changed: ' + from);
  return source.replace(from, to);
};
const NUMBER = `  getNumber() {
    const stream = this.stream;
    if (stream.constructor !== Stream) return this.slowNumber();
    const { bytes, end } = stream;
    let { pos } = stream, ch = this.currentChar, sign = 1, value = 0, digits = 0, divide = 0;
    if (ch === 0x2d) { sign = -1; ch = pos < end ? bytes[pos++] : -1; }
    for (;;) {
      if (ch >= 0x30 && ch <= 0x39) { value = value * 10 + ch - 0x30; digits++; if (divide) divide *= 10; }
      else if (ch === 0x2e && !divide) divide = 1;
      else break;
      ch = pos < end ? bytes[pos++] : -1;
    }
    if (!digits || ch === 0x2d || ch === 0x2e) return this.slowNumber();
    stream.pos = pos;
    this.currentChar = ch;
    return sign * (divide ? value / divide : value);
  }
`;
const result = await build({
  configFile: false,
  logLevel: 'silent',
  resolve: { alias: [
    { find: /^tslib$/, replacement: fileURLToPath(new URL('src/tslib.js', import.meta.url)) },
    { find: /^tslib-original$/, replacement: fileURLToPath(new URL('node_modules/tslib/tslib.es6.js', import.meta.url)) },
  ] },
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [{
    name: 'places-only',
    transform(source, id) {
      // An ink colour stays one, or the cover of a printed page would show as a patch.
      // Only the place of a picture matters here. Decoding one can take longer than a whole call may.
      if (!id.endsWith('pdf.worker.mjs')) return;
      const inks = once(once(source, 'args = [ColorSpaceUtils.cmyk.getRgbHex(args, 0)];\n            fn = OPS.setFillRGBColor;',
        'args = [ColorSpaceUtils.cmyk.getRgbHex(args, 0), args];\n            fn = OPS.setFillRGBColor;'),
      'cs = stateManager.state.fillColorSpace;\n            args = [cs.getRgbHex(args, 0)];',
      'cs = stateManager.state.fillColorSpace;\n            args = [cs.getRgbHex(args, 0), cs.name === "DeviceCMYK" ? args : undefined];');
      // An interpreter reads a page's numbers byte by byte. The plain ones, nearly all, go in one step;
      // anything unusual starts again from the same place with PDF.js's own reader.
      const quick = once(once(inks, '  getNumber() {\n    let ch = this.currentChar;\n    let divideBy = 0;', NUMBER
        + '  slowNumber() {\n    let ch = this.currentChar;\n    let divideBy = 0;'),
      'lexer: new Lexer(stream, EvaluatorPreprocessor.opMap),', 'lexer: new Lexer(new Stream(stream.getBytes()), EvaluatorPreprocessor.opMap),');
      return once(quick, 'static async buildImage({', 'static async buildImage() { throw new Error("not_drawn"); }\n  static async unusedBuildImage({');
    },
  }],
  build: {
    write: false,
    target: 'es2022',
    minify: true,
    lib: { entry: fileURLToPath(new URL('src/entry.js', import.meta.url)), formats: ['es'] },
    rollupOptions: { output: { codeSplitting: false, minify: true } },
  },
});
const chunks = (Array.isArray(result) ? result : [result]).flatMap((part) => part.output);
if (chunks.length !== 1) throw new Error('expected one chunk');
const code = '// Generated from sources/pdf by build.mjs. Contains PDF.js, pdf-lib and fontkit: see NOTICES.txt.\n' + chunks[0].code;
const bytes = Buffer.byteLength(code);
if (bytes > 4 * 1024 * 1024) throw new Error('script ceiling');
if (process.argv.includes('--check')) {
  if (readFileSync(OUT, 'utf8') !== code) throw new Error('handler.js is not the built one');
} else writeFileSync(OUT, code);
console.log(JSON.stringify({ bytes }));

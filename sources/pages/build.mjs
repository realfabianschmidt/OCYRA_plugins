// Builds pages.wasm of the Word and of the Excel package and lists what is in them:
//   node build.mjs [word] [excel]
// Needs the Rust toolchain of rust-toolchain.toml with the target wasm32-wasip1. Both files are
// committed; the app runs them without any file, clock or network.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = 'wasm32-wasip1';
const DRAWERS = {
  word: { format: 'docx', reads: 'WordCraft', fonts: 'wordcraft-fonts' },
  excel: { format: 'xlsx', reads: 'GridCraft' },
};
const RULE = '='.repeat(72);
const START = `${RULE}\npages.wasm contains the following open-source software.\n`;
const HOME = resolve(process.env.CARGO_HOME ?? join(homedir(), '.cargo'));
// No path of this computer in the file.
const flags = [[HOME, 'cargo'], [HERE, 'pages'], [homedir(), 'home']]
  .flatMap(([from, to]) => [from, from.replaceAll('\\', '/')].map((path) => `--remap-path-prefix=${path}=${to}`));

const cargo = (cwd, args) => execFileSync('cargo', args, {
  cwd, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...new Set(flags)].join('\x1f') },
}).toString('utf8');

const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trimEnd();
const own = (license) => /^licen[cs]e|^copying|^unlicense|^copyright/i.test(license);

/** Licence texts beside a package, or at the top of the repository it came from. */
function texts(manifest, stop) {
  for (let at = dirname(manifest); at.startsWith(stop); at = dirname(at)) {
    const names = readdirSync(at).filter((name) => statSync(join(at, name)).isFile());
    if (names.some(own)) return { at, names: names.filter(own), notice: names.filter((name) => /^notice/i.test(name)) };
    if (names.includes('Cargo.lock')) break;
  }
  return { at: null, names: [], notice: [] };
}

function notices(folder) {
  const used = new Set(cargo(folder, ['tree', '--locked', '--target', TARGET, '-e', 'normal', '--prefix', 'none', '-f', '{p}'])
    .split('\n').filter(Boolean).map((line) => line.split(' ').slice(0, 2).join(' ')));
  const { packages } = JSON.parse(cargo(folder, ['metadata', '--locked', '--format-version', '1', '--filter-platform', TARGET]));
  const parts = packages.filter((one) => one.source && used.has(`${one.name} v${one.version}`))
    .sort((a, b) => `${a.name} ${a.version}` < `${b.name} ${b.version}` ? -1 : 1);
  const apache = [], single = new Map(), extra = new Map();
  let text = null;
  for (const one of parts) {
    const name = `${one.name} ${one.version}`;
    const found = texts(one.manifest_path, HOME);
    const file = (pattern) => found.names.find((candidate) => pattern.test(candidate));
    for (const notice of found.notice) extra.set(read(join(found.at, notice)), name);
    const free = /Apache-2\.0/.test(one.license);
    if (free) apache.push(name);
    if (free && file(/apache/i)) text ??= read(join(found.at, file(/apache/i)));
    // What stands after AND holds besides the chosen licence.
    const more = /\bAND\b/.test(one.license);
    if (free && !more) continue;
    const family = one.name.startsWith('ratex-') ? 'ratex' : one.name === 'alloc-stdlib' ? 'alloc-no-stdlib' : one.name;
    let bodies = more ? found.names.filter((candidate) => !/apache|mit/i.test(candidate)) : found.names;
    if (!more && file(/mit/i)) bodies = [file(/mit/i)];
    bodies = bodies.map((candidate) => read(join(found.at, candidate)));
    if (!bodies.length && existsSync(join(HERE, 'licences', `${family}.txt`))) bodies = [read(join(HERE, 'licences', `${family}.txt`))];
    if (!bodies.length && family !== one.name) {
      const other = packages.find((candidate) => candidate.name === family);
      const place = other && texts(other.manifest_path, HOME);
      bodies = place?.names.map((candidate) => read(join(place.at, candidate))) ?? [];
    }
    if (!bodies.length) throw new Error(`no licence text for ${name} (${one.license})`);
    for (const body of bodies) single.set(body, [...(single.get(body) ?? []), `${name} (${one.license})`]);
  }
  return { apache, text, single, extra };
}

function list({ reads, fonts }, folder) {
  const { apache, text, single, extra } = notices(folder);
  if (!text) throw new Error('no Apache licence text');
  const block = (title, body) => `${RULE}\n${title}\n\n${body}\n`;
  let out = `${START}The pages are drawn by parts of ${reads}, by the ArtCraft Team and its contributors; the\nproject does not endorse this plugin.\n\n`;
  out += block('Used under the Apache License, Version 2.0', [...apache, 'The standard library of Rust'].join('\n'));
  out += block('Apache License, Version 2.0', text);
  for (const [body, name] of extra) out += block(`Notice that comes with ${name}`, body);
  for (const [body, names] of single) out += block(names.join('\n'), body);
  // The standard library's C part, which no package list names.
  out += block('wasi-libc', read(join(HERE, 'licences', 'wasi-libc.txt')));
  if (fonts) {
    const { packages } = JSON.parse(cargo(folder, ['metadata', '--locked', '--format-version', '1', '--filter-platform', TARGET]));
    const crate = packages.find((one) => one.name === fonts).manifest_path;
    const place = resolve(dirname(crate), '../../assets/fonts');
    // Every font of the folder is in the file; one without its licence ends the build.
    const files = readdirSync(place).filter((name) => /\.[ot]tf$/i.test(name));
    if (!files.length) throw new Error('no fonts found');
    for (const family of new Set(files.map((name) => name.split(/[-.]/)[0]))) {
      out += block(`Font files: ${family}`, read(join(place, `OFL-${family}.txt`)));
    }
  }
  return out;
}

const asked = process.argv.slice(2);
for (const name of asked.length ? asked : Object.keys(DRAWERS)) {
  const drawer = DRAWERS[name];
  if (!drawer) throw new Error(`unknown drawer: ${name}`);
  const folder = join(HERE, name), plugin = resolve(HERE, '../../plugins/format', drawer.format);
  cargo(folder, ['build', '--locked', '--release', '--target', TARGET]);
  const { target_directory: built } = JSON.parse(cargo(folder, ['metadata', '--no-deps', '--format-version', '1']));
  const wasm = join(built, TARGET, 'release', `${name}_pages.wasm`), out = join(plugin, 'pages.wasm');
  const bytes = readFileSync(wasm);
  for (const place of [HOME, homedir(), HERE]) {
    if (bytes.includes(place) || bytes.includes(place.replaceAll('\\', '/'))) throw new Error('a path of this computer is in the file');
  }
  copyFileSync(wasm, out);
  const file = join(plugin, 'NOTICES.txt');
  const before = read(file).split(START)[0].trimEnd();
  writeFileSync(file, `${before}\n\n${list(drawer, folder)}`);
  console.log(JSON.stringify({ name, bytes: bytes.length }));
}

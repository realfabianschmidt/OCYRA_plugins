// Every package through the app's own engine and checks: `npm run test:harness -- <plugin-harness>`.
// The program is built in the app's repository: `cargo build -p plugin_runtime --bin plugin-harness`.
// A case lies beside its files as `tests/fixtures/<topic>/<package>-<what>.case.json`, an example's in its `cases`.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const program = process.argv[2];
if (!program) throw new Error('the path of plugin-harness is missing');
const FIXTURES = 'tests/fixtures';
const folders = (path) => readdirSync(path, { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
const cases = folders(FIXTURES).flatMap((topic) => readdirSync(join(FIXTURES, topic))
  .filter((name) => name.endsWith('.case.json')).map((name) => ({ name, path: join(FIXTURES, topic, name) })));

const left = new Set(cases);
const failed = [];
const passes = (folder, paths) => spawnSync(resolve(program), ['test', folder, ...paths], { stdio: 'inherit' }).status === 0;
for (const family of folders('plugins')) {
  for (const name of folders(join('plugins', family))) {
    const own = cases.filter((item) => item.name.startsWith(`${name}-`));
    own.forEach((item) => left.delete(item));
    if (!own.length) failed.push(`${name} (it has no case)`);
    else if (!passes(join('plugins', family, name), own.map((item) => item.path))) failed.push(name);
  }
}
for (const name of folders('examples')) {
  if (!passes(join('examples', name, 'package'), [join('examples', name, 'cases')])) failed.push(`examples/${name}`);
}
failed.push(...[...left].map((item) => `${item.path} (no package has this name)`));
if (failed.length) {
  console.error(`failed: ${failed.join(', ')}`);
  process.exit(1);
}

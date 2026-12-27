// Writes the next signed catalog of the internal test channel to catalog/internal, ready to commit.
// The secret key is read from a file outside this repository and is never printed or copied.
import { createPrivateKey } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, DEVELOPMENT_KEY, PUBLISHED } from './build-development.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://raw.githubusercontent.com/realfabianschmidt/OCYRA_plugins/main/catalog/internal/';
const DAY = 86_400_000;

const file = process.argv[2] && resolve(process.argv[2]);
if (!file) throw new Error('usage: node tools/publish-catalog.mjs <key file outside this repository>');
if (!relative(ROOT, file).startsWith('..') && relative(ROOT, file) !== file) throw new Error('the key must not lie in this repository');
const key = createPrivateKey(readFileSync(file));
if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key');

const target = join(ROOT, 'catalog', 'internal');
const current = join(target, 'catalog.json');
const sequence = existsSync(current) ? JSON.parse(readFileSync(current, 'utf8')).sequence + 1 : 1;
const second = (millis) => new Date(millis).toISOString().replace(/\.\d{3}Z$/, 'Z');
const work = mkdtempSync(join(tmpdir(), 'catalog-'));
try {
  const output = join(work, 'out');
  const now = Date.now();
  // A folder per sequence: a catalog that someone still holds keeps finding its own archives.
  const result = build({ output, baseUrl: `${BASE}${sequence}/`, sequence, issuedAt: second(now),
    expiresAt: second(now + 90 * DAY - 1000), packages: PUBLISHED, key });
  if (result.publisherKey === DEVELOPMENT_KEY) throw new Error('the public fixture key signs nothing real');
  cpSync(join(output, 'archives'), join(target, String(sequence), 'archives'), { recursive: true });
  cpSync(join(output, 'catalog', 'internal'), target, { recursive: true });
  for (const name of readdirSync(target))
    if (/^\d+$/.test(name) && Number(name) < sequence - 1) rmSync(join(target, name), { recursive: true });
  process.stdout.write(JSON.stringify({ sequence, ...result }) + '\n');
} finally {
  rmSync(work, { recursive: true, force: true });
}

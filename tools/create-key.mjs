// Creates the signing key of one catalog channel. The secret stays in the file named here, outside
// every repository; only the public key is printed, for the app's config/catalog-sources.json.
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const path = process.argv[2];
if (!path) throw new Error('usage: node tools/create-key.mjs <new file outside any repository>');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
mkdirSync(dirname(resolve(path)), { recursive: true });
// wx: an existing key is never overwritten, because its catalogs could then not be renewed.
writeFileSync(resolve(path), privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
process.stdout.write('ed25519:' + raw.toString('hex') + '\n');

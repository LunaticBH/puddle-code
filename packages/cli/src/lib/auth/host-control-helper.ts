import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { hostPaths } from '../paths.js';
import { shellQuote } from '../transport/ssh.js';
import type { Transport } from '../transport/transport.js';

const staged = new WeakMap<Transport, Promise<string>>();

// Runs on the host's bundled Node, including hosts predating this client.
async function stage(transport: Transport): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = [join(here, 'host-control.mjs'), join(here, '../../../dist/host-control.mjs')].find(
    existsSync,
  );
  if (!file) throw new Error('Puddle host control helper is missing; rebuild or reinstall the CLI');
  const code = readFileSync(file);
  const hash = createHash('sha256').update(code).digest('hex');
  const name = `helper-${hash}.mjs`;
  const node = `${hostPaths.current}/bin/node`;
  const setup = `const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const dir = path.join(process.env.PUDDLE_HOME || path.join(require('node:os').homedir(), '.puddle'), 'control');
fs.mkdirSync(dir, {recursive:true, mode:0o700});
const privateOwned = st => st.uid === process.getuid() && !(st.mode & 0o077);
const st = fs.lstatSync(dir);
if (!st.isDirectory() || !privateOwned(st)) throw Error('Private control directory required');
const dest = path.join(dir, '${name}');
const matches = bytes => crypto.createHash('sha256').update(bytes).digest('hex') === '${hash}';`;
  const check = `${setup}
const cached = fs.lstatSync(dest, {throwIfNoEntry:false});
if (!cached || !cached.isFile() || !privateOwned(cached) || cached.size !== ${code.length}
    || !matches(fs.readFileSync(dest))) process.exit(3);`;
  const probe = await transport.exec(`${node} -e ${shellQuote(check)}`, { timeoutMs: 30_000 });
  if (probe.code === 3) {
    const install = `${setup}
const bytes = require('node:zlib').gunzipSync(fs.readFileSync(0), {maxOutputLength:${code.length}});
if (!matches(bytes)) throw Error('Invalid host control helper');
const tmp = dest + '.' + crypto.randomUUID();
try {
  fs.writeFileSync(tmp, bytes, {mode:0o600, flag:'wx'});
  fs.renameSync(tmp, dest);
} finally { fs.rmSync(tmp, {force:true}); }`;
    const result = await transport.exec(`${node} -e ${shellQuote(install)}`, {
      stdin: gzipSync(code, { level: 9 }),
      timeoutMs: 120_000,
    });
    if (result.code !== 0)
      throw new Error('Could not upload the compressed SSH host control helper');
  } else if (probe.code !== 0) {
    throw new Error('Could not verify the SSH host control helper');
  }
  return `${node} ${hostPaths.home}/control/${name}`;
}

export function hostControlHelper(transport: Transport): Promise<string> {
  const existing = staged.get(transport);
  if (existing) return existing;
  const pending = stage(transport);
  staged.set(transport, pending);
  void pending.catch(() => staged.delete(transport));
  return pending;
}

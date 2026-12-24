/**
 * The history worker's compile cache (memory and history, roadmap D17). Each
 * cold start is a fresh Node process that compiles the whole worker bundle
 * again. Node's compile cache keeps that compiled code in a folder under the
 * Puddle home, one folder per daemon build, and the daemon removes the other
 * builds' folders when it starts. A folder that cannot be written only costs
 * the cache: the worker starts and answers as before.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  historyCompileCacheDir,
  historyCompileCacheRoot,
  pruneHistoryCompileCaches,
} from '../../../src/history/worker/compile-cache.js';
import { selfTestContract } from '../../../src/history/worker/tasks/contracts.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';

const harness = historyWorkerHarness();
const PROFILE = 'compile-cache-profile';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-history-cc-'));
  dirs.push(dir);
  return dir;
}

/** Every file under `dir`, as paths relative to it. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path).map((f) => join(name, f)));
    else out.push(name);
  }
  return out;
}

describe('the compile cache folder', () => {
  it('is one folder per worker entry and Node, under the home cache', () => {
    const home = join('home', '.puddle');
    const a = historyCompileCacheDir(home, '/r1/daemon/history-worker.mjs', '/r1/node');
    expect(historyCompileCacheRoot(home)).toBe(join(home, 'cache', 'history-worker'));
    expect(a.startsWith(historyCompileCacheRoot(home))).toBe(true);
    expect(a).toMatch(/[\\/][0-9a-f]{16}$/);
    expect(historyCompileCacheDir(home, '/r1/daemon/history-worker.mjs', '/r1/node')).toBe(a);
    expect(historyCompileCacheDir(home, '/r2/daemon/history-worker.mjs', '/r1/node')).not.toBe(a);
    expect(historyCompileCacheDir(home, '/r1/daemon/history-worker.mjs', '/r2/node')).not.toBe(a);
  });

  it('removes the other builds and keeps this one', async () => {
    const root = join(tempDir(), 'history-worker');
    const keep = join(root, 'aaaaaaaaaaaaaaaa');
    mkdirSync(join(keep, 'v'), { recursive: true });
    writeFileSync(join(keep, 'v', 'entry'), 'kept');
    mkdirSync(join(root, 'bbbbbbbbbbbbbbbb', 'v'), { recursive: true });
    writeFileSync(join(root, 'bbbbbbbbbbbbbbbb', 'v', 'entry'), 'old');
    writeFileSync(join(root, 'stray'), 'old');
    await pruneHistoryCompileCaches(keep);
    expect(readdirSync(root)).toEqual(['aaaaaaaaaaaaaaaa']);
    expect(filesUnder(keep)).toEqual([join('v', 'entry')]);
  });

  it('does nothing when there is no cache yet', async () => {
    const root = join(tempDir(), 'missing', 'history-worker');
    await expect(pruneHistoryCompileCaches(join(root, 'aaaaaaaaaaaaaaaa'))).resolves.toBe(
      undefined,
    );
    expect(existsSync(root)).toBe(false);
  });

  it('never follows a link in place of the cache folder', async () => {
    const base = tempDir();
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'not-ours'), 'keep me');
    const root = join(base, 'history-worker');
    // A junction needs no privilege on Windows.
    symlinkSync(elsewhere, root, process.platform === 'win32' ? 'junction' : 'dir');
    await pruneHistoryCompileCaches(join(root, 'aaaaaaaaaaaaaaaa'));
    expect(readdirSync(elsewhere)).toEqual(['not-ours']);
  });
});

describe('a worker with a compile cache', () => {
  it('fills the cache when it ends, and starts from it the next time', async () => {
    const cache = join(tempDir(), 'history-worker', 'aaaaaaaaaaaaaaaa');
    const first = harness.pool({ entry: harness.product, compileCache: cache });
    expect((await first.run(PROFILE, selfTestContract, {})).fts5).toBe(true);
    await first.drain();
    const written = filesUnder(cache);
    expect(written.length).toBeGreaterThan(0);
    const second = harness.pool({ entry: harness.product, compileCache: cache });
    expect((await second.run(PROFILE, selfTestContract, {})).fts5).toBe(true);
    await second.drain();
    expect(filesUnder(cache)).toEqual(expect.arrayContaining(written));
  });

  it('starts and answers when its cache folder cannot be written', async () => {
    const file = join(tempDir(), 'a-file');
    writeFileSync(file, 'not a folder');
    const pool = harness.pool({ entry: harness.product, compileCache: join(file, 'cache') });
    expect((await pool.run(PROFILE, selfTestContract, {})).fts5).toBe(true);
    await pool.drain();
    expect(statSync(file).isFile()).toBe(true);
  });
});

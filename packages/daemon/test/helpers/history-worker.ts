/**
 * History worker entries for tests (memory and history M3). vitest runs the
 * daemon as TypeScript source, which Node cannot start as a worker
 * (`src/history/worker/entry-path.ts` says why). So, as the huddle and update
 * worker tests do, the entries are bundled with esbuild into a private folder
 * under the daemon's `node_modules`, where `better-sqlite3` resolves as it
 * does beside a release's bundle. `yauzl` is bundled in, as in the archive.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { HistoryWorkers, type HistoryWorkersOptions } from '../../src/history/worker/pool.js';
import type { HistoryClock } from '../../src/history/worker/host.js';

const daemon = fileURLToPath(new URL('../../', import.meta.url));
const shared = join(daemon, '../shared/src');

/** How the worker bundles resolve the protocol package, as the archive build does. */
export const HISTORY_BUILD_ALIAS: Readonly<Record<string, string>> = {
  '@puddle/shared/node/platform': join(shared, 'node/platform.ts'),
  '@puddle/shared/node/host-control': join(shared, 'node/host-control.ts'),
  '@puddle/shared/node': join(shared, 'node/security.ts'),
  '@puddle/shared': join(shared, 'index.ts'),
};

export async function buildHistoryWorkerEntries(dir: string): Promise<{
  product: string;
  test: string;
  orphan: string;
}> {
  await build({
    entryPoints: {
      'history-worker': join(daemon, 'src/history/worker/entry.ts'),
      'history-worker-test': join(daemon, 'test/helpers/history-worker-entry.ts'),
      'history-worker-orphan': join(daemon, 'test/helpers/history-worker-orphan.ts'),
    },
    outdir: dir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    external: ['better-sqlite3'],
    alias: HISTORY_BUILD_ALIAS,
    banner: {
      js: "import { createRequire as __puddleCreateRequire } from 'node:module';\nconst require = __puddleCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
  return {
    product: join(dir, 'history-worker.mjs'),
    test: join(dir, 'history-worker-test.mjs'),
    orphan: join(dir, 'history-worker-orphan.mjs'),
  };
}

/** Builds both entries once per file and drains every pool a test made. */
export function historyWorkerHarness() {
  let dir: string | undefined;
  let entries: { product: string; test: string; orphan: string } | undefined;
  const pools: HistoryWorkers[] = [];
  beforeAll(async () => {
    dir = mkdtempSync(join(daemon, 'node_modules/.history-worker-test-'));
    entries = await buildHistoryWorkerEntries(dir);
  });
  afterEach(async () => {
    for (const pool of pools.splice(0)) await pool.drain();
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  return {
    get product(): string {
      return entries!.product;
    },
    get test(): string {
      return entries!.test;
    },
    /** A stand-in daemon that starts one worker and waits (`history-worker-orphan.ts`). */
    get orphan(): string {
      return entries!.orphan;
    },
    /** A pool on the test entry unless `entry` is given. Drained after each test. */
    pool(options: HistoryWorkersOptions = {}): HistoryWorkers {
      const pool = new HistoryWorkers({ entry: entries!.test, ...options });
      pools.push(pool);
      return pool;
    },
  };
}

/** A clock that only moves when the test says so. */
export function manualClock(): HistoryClock & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    setTimeout(callback, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now || !timers.has(id)) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    pending: () => timers.size,
  };
}

/**
 * Where the history worker's entry file is (memory and history M3). The host
 * module is found in three layouts, and each puts the entry somewhere else:
 *
 * - The host archive (`scripts/build-tarball.mjs`): esbuild bundles the daemon
 *   into `daemon/puddled.mjs` and the worker into `daemon/history-worker.mjs`
 *   beside it, next to the pruned `daemon/node_modules`.
 * - The `tsc -b` output: this module is `dist/history/worker/entry-path.js` and
 *   the entry is `entry.js` beside it.
 * - vitest: this module is TypeScript source. Node cannot start
 *   `src/history/worker/entry.ts` itself (its imports name `.js` files that do
 *   not exist in `src`), so the layout is reported and the caller must pass a
 *   built entry, as the huddle and update worker tests do
 *   (`test/helpers/history-worker.ts` bundles it with esbuild).
 */
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HISTORY_WORKER_BUNDLE = 'history-worker.mjs';

export type HistoryWorkerLayout = 'bundle' | 'dist' | 'source';

export interface HistoryWorkerEntry {
  layout: HistoryWorkerLayout;
  /** The file to start. For `source` it is the TypeScript entry, which must be built first. */
  path: string;
}

/** The entry for the module at `moduleUrl`, or null when none is beside it. */
export function historyWorkerEntry(
  moduleUrl: string | URL,
  exists: (path: string) => boolean = existsSync,
): HistoryWorkerEntry | null {
  const module = fileURLToPath(moduleUrl);
  const here = dirname(module);
  if (module.endsWith('.ts')) return { layout: 'source', path: join(here, 'entry.ts') };
  const bundled = join(here, HISTORY_WORKER_BUNDLE);
  if (exists(bundled)) return { layout: 'bundle', path: bundled };
  const built = join(here, 'entry.js');
  if (basename(module) === 'entry-path.js' && exists(built)) return { layout: 'dist', path: built };
  return null;
}

/** The entry for this daemon, as it runs now. */
export function defaultHistoryWorkerEntry(): HistoryWorkerEntry | null {
  return historyWorkerEntry(import.meta.url);
}

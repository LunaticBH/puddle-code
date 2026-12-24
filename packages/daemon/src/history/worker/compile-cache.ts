/**
 * The history worker's compile cache (memory and history, roadmap D17). Each
 * cold start is a fresh Node process that would compile the whole worker
 * bundle again. With `NODE_COMPILE_CACHE` Node keeps that compiled code on
 * disk and checks it against the source before using it. A worker writes the
 * cache when it ends, never on the daemon's thread.
 *
 * The folder is `cache/history-worker/<key>` under the Puddle home, where the
 * key names the worker entry and the Node that runs it. An upgrade has a new
 * entry path and so a new folder, and the daemon removes every other folder
 * when it starts, so at most one build's cache stays. A folder that cannot be
 * written costs only the cache: Node then starts and runs as without one.
 * Measured: about 20 ms of each cold start on Windows and on Linux.
 */
import { createHash } from 'node:crypto';
import { lstat, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { defaultHistoryWorkerEntry } from './entry-path.js';

export function historyCompileCacheRoot(home: string): string {
  return join(home, 'cache', 'history-worker');
}

/** This daemon build's folder: one per worker entry and Node binary. */
export function historyCompileCacheDir(
  home: string,
  entry: string,
  execPath: string = process.execPath,
): string {
  const key = createHash('sha256').update(`${execPath}\0${entry}`).digest('hex').slice(0, 16);
  return join(historyCompileCacheRoot(home), key);
}

/**
 * The folder for the worker entry beside this daemon, or undefined when it has
 * none it can start (vitest runs the daemon as TypeScript source).
 */
export function defaultHistoryCompileCache(home: string): string | undefined {
  const entry = defaultHistoryWorkerEntry();
  return entry && entry.layout !== 'source' ? historyCompileCacheDir(home, entry.path) : undefined;
}

/**
 * Removes every build's folder but `keep`. Best effort: a failure leaves the
 * folder for the next start. A link in place of the cache folder is never
 * followed, and a link inside it is removed as a link.
 */
export async function pruneHistoryCompileCaches(keep: string): Promise<void> {
  const root = dirname(keep);
  try {
    if (!(await lstat(root)).isDirectory()) return;
    const names = await readdir(root);
    await Promise.all(
      names
        .filter((name) => name !== basename(keep))
        .map((name) => rm(join(root, name), { recursive: true, force: true }).catch(() => {})),
    );
  } catch {
    // No cache yet, or one this run cannot read: nothing to remove.
  }
}

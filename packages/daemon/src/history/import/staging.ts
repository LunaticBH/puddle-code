/**
 * Import staging folders, `history/imports/<id>/` with its `spool/` (memory
 * and history M4, roadmap D9). The import service owns them: it makes one per
 * import, and removes it when the import ends whatever the outcome, because a
 * worker that was terminated or ran out of memory runs no cleanup. A folder a
 * crash left is removed at the next import start, and by M6's list route
 * through `HistoryImportService.removeStale`, never by calling
 * `removeStaleStaging` directly: only the service knows which import is live.
 */
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { nodeArchiveFs, listDir, type ArchiveFs } from '../files.js';
import {
  ensureHistoryDir,
  historyDirExists,
  historyPaths,
  importPaths,
  SPOOL_DIR,
  type HistoryPaths,
  type ImportPaths,
} from '../paths.js';

/**
 * Whether `part` is an absolute path directly inside the staging folder, and
 * not its spool. The service owns that folder, so no other path is read as a
 * ZIP. The service checks it before `run`, and the worker again.
 */
export function isStagedPart(stagingDir: string, part: string): boolean {
  if (!isAbsolute(part)) return false;
  const resolved = resolve(part);
  return dirname(resolved) === resolve(stagingDir) && basename(resolved) !== SPOOL_DIR;
}

const RM = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 } as const;

/** Makes `imports/<id>/spool/` level by level, private, refusing links. */
export async function createStagingDir(
  paths: HistoryPaths,
  id: string,
  fs: ArchiveFs = nodeArchiveFs,
): Promise<ImportPaths> {
  const staging = importPaths(paths, id);
  await ensureHistoryDir(paths, staging.spool, fs);
  return staging;
}

export interface StaleRemoval {
  removed: number;
  /** Entries that could not be removed. The next call tries again. */
  failed: number;
}

/**
 * Removes every entry under the profile's `imports/` folder except those
 * `keep` names. `keep` is asked right before each removal, with no await
 * between, so a folder a live import reserved after this sweep began is never
 * removed (X2). A link there is removed as a link, never followed. Refuses a
 * linked `history` or `imports` level with `history_path_unsafe`.
 */
export async function removeStaleStaging(
  profilesDir: string,
  profile: string,
  options: { keep?: (name: string) => boolean; fs?: ArchiveFs } = {},
): Promise<StaleRemoval> {
  const fs = options.fs ?? nodeArchiveFs;
  const paths = historyPaths(profilesDir, profile);
  const out: StaleRemoval = { removed: 0, failed: 0 };
  if (!(await historyDirExists(paths, paths.imports, fs))) return out;
  for (const name of await listDir(fs, paths.imports)) {
    if (options.keep?.(name)) continue;
    try {
      await fs.rm(join(paths.imports, name), RM);
      out.removed++;
    } catch {
      out.failed++;
    }
  }
  return out;
}

/** Removes one import's staging folder, its spool included. Never throws. Resolves to whether it is gone. */
export async function removeStaging(
  paths: HistoryPaths,
  id: string,
  fs: ArchiveFs = nodeArchiveFs,
): Promise<boolean> {
  try {
    // Every level is checked first, so a link swapped in above it is never followed.
    if (!(await historyDirExists(paths, paths.imports, fs))) return true;
    await fs.rm(importPaths(paths, id).dir, RM);
    return true;
  } catch {
    return false;
  }
}

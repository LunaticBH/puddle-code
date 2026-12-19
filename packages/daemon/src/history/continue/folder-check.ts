/**
 * The continue's folder check before `start` answers (memory and history
 * M16c, contracts C10, V20 and V22). A path that exists is refused. A real
 * folder whose Git exclude file holds the continue's mark and that no
 * repository row names is a leftover of an earlier continue: prepare writes
 * the mark before any other file of a continued folder, and Puddle writes it
 * nowhere else. Nothing here removes or changes a file, and a read that fails
 * never claims a leftover.
 *
 * At most three `lstat` calls, one read of at most 64 KiB and one SQLite read.
 */
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepoStore } from '../../db/stores/repos.js';
import { ApiError } from '../../http/errors.js';
import { HistoryError } from '../errors.js';

/** The one exclude line a continued folder gets, before any other file (V20, V23). */
export const HISTORY_EXCLUDE_LINE = '/history/';
/** The exclude file is read only up to this size when looking for the mark. */
const EXCLUDE_READ_BYTES = 65_536;

const chatFolderExists = (details?: Record<string, unknown>) =>
  ApiError.conflict('chat_folder_exists', 'A folder with this name already exists.', details);

/** Whether a repository row names `real`; without case on Windows, as its paths are. */
export function repoRowNames(
  repos: Pick<RepoStore, 'getByPath' | 'list'>,
  real: string,
  platform: NodeJS.Platform,
): boolean {
  if (repos.getByPath(real)) return true;
  if (platform !== 'win32') return false;
  const folded = real.toLowerCase();
  return repos.list().some((repo) => repo.path.toLowerCase() === folded);
}

/**
 * Passes when nothing is at `real`. Else throws 409 `chat_folder_exists`,
 * with `details.leftover` only for a marked folder no row names. Any other
 * fault of the first `lstat` throws `history_unavailable`.
 */
export async function checkContinueFolder(
  real: string,
  repos: Pick<RepoStore, 'getByPath' | 'list'>,
  platform: NodeJS.Platform,
): Promise<void> {
  let isFolder: boolean;
  try {
    isFolder = (await lstat(real)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return;
    throw new HistoryError('history_unavailable');
  }
  if (!isFolder) throw chatFolderExists();
  const leftover = (await marked(real)) && !repoRowNames(repos, real, platform);
  throw chatFolderExists(leftover ? { leftover: true } : undefined);
}

async function marked(real: string): Promise<boolean> {
  try {
    if (!(await lstat(join(real, '.git'))).isDirectory()) return false;
    const path = join(real, '.git', 'info', 'exclude');
    const info = await lstat(path);
    if (!info.isFile() || info.size > EXCLUDE_READ_BYTES) return false;
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(EXCLUDE_READ_BYTES + 1);
      let length = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
        // Grown since the lstat: never read past the bound.
        if (length > EXCLUDE_READ_BYTES) return false;
      }
      return buffer
        .subarray(0, length)
        .toString('utf8')
        .split(/\r?\n/)
        .includes(HISTORY_EXCLUDE_LINE);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

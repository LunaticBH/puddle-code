import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ipcPath } from '../../src/node/security.js';

export interface TemporaryDirsOptions {
  /**
   * POSIX: the IPC scopes a test serves or calls in its homes. `ipcPath`
   * gives each home and scope a socket directory under /tmp, which removing
   * the home leaves behind, so it is removed with the home.
   */
  ipcScopes?: readonly string[];
  /** Removes one directory; a retrying recursive removal by default. */
  remove?: (path: string) => void;
}

/**
 * Temporary directories a test file makes and removes again, for an
 * `afterEach` or `afterAll`, so a run leaves nothing in the temporary
 * directory, also when a test fails. Only directories `make` created, and
 * on POSIX their homes' own socket directories, are ever removed. On Windows
 * a file a process just let go of can stay busy a moment, so removal
 * retries, and a directory that still cannot go is left behind rather than
 * failing a test that passed.
 */
export function temporaryDirs(options: TemporaryDirsOptions = {}): {
  make(prefix: string): string;
  removeAll(): void;
} {
  const remove =
    options.remove ??
    ((path: string) =>
      rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const scopes = process.platform === 'win32' ? [] : (options.ipcScopes ?? []);
  const made: string[] = [];
  const attempt = (path: () => string) => {
    try {
      remove(path());
    } catch {
      // Busy, denied or not a home: left behind, never a failure.
    }
  };
  return {
    make(prefix) {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      made.push(dir);
      return dir;
    },
    removeAll() {
      for (const dir of made.splice(0)) {
        // ipcPath names a home's socket directory from its path, so ask it
        // while the home is still there. A scope the home never used is
        // created by the question and removed with the answer.
        if (existsSync(dir)) {
          for (const scope of scopes) attempt(() => dirname(ipcPath(dir, scope)));
        }
        attempt(() => dir);
      }
    },
  };
}

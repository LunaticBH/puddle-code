import { closeSync, constants, fstatSync, lstatSync, openSync } from 'node:fs';
import { initialisePrivateHome, privateDirectory } from '../../security.js';
import { windowsInstallLayout } from './layout.js';
import { repairSelectors, type HeldInstallLock, type SelectorFs } from './selector.js';

/**
 * libuv's `UV_FS_O_EXLOCK`: on Windows it opens the file with share mode 0,
 * so any other open of it, a plain read included, fails with EBUSY until the
 * handle closes. Node does not export it in `fs.constants`. A test pins that
 * it still behaves so (shared/test/installation/windows-lock.test.ts), so a
 * Node change that drops it fails the gate rather than silently unlocking.
 */
export const WINDOWS_EXCLUSIVE_OPEN = 0x10000000;

export class WindowsInstallLockBusyError extends Error {
  constructor(cause: unknown) {
    super('Another installer is running for this Puddle home', { cause });
    this.name = 'WindowsInstallLockBusyError';
  }
}

export interface WindowsInstallLock extends HeldInstallLock {
  readonly descriptor: number;
  readonly path: string;
  release(): void;
}

export interface WindowsInstallLockOptions {
  /** Opens tried before refusing; 20 by default (about two seconds in all). */
  attempts?: number;
  /** Synchronous wait between attempts (100 ms by default). */
  wait?: (ms: number) => void;
  /** The selector repair's filesystem (tests). */
  selectorFs?: SelectorFs;
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The Windows counterpart of install.sh's `bin/.install-lock` (stage 4
 * plan, S4-5): the same permanent private file, never unlinked, held open
 * with an exclusive share mode for the whole operation. The kernel closes
 * the handle when its holder dies, so no lock is ever stale. Unlike flock,
 * a child does not inherit it: staging therefore happens only in a private
 * random `cache\install\<random>` that publication never reads.
 *
 * EBUSY is retried for about two seconds, which absorbs an indexer or
 * antivirus scanner holding the empty file briefly, before refusing with
 * "another installer is running". A reparse point, a directory (an earlier
 * directory lock, whose owner cannot be established), a hard link or a file
 * with contents is refused. Every acquisition first repairs a selector
 * change a crash interrupted (repairSelectors); a selector it cannot repair
 * releases the lock and refuses.
 *
 * Windows only. POSIX keeps daemon/src/host/installation/lock.ts.
 */
export function acquireWindowsInstallLock(
  home: string,
  options: WindowsInstallLockOptions = {},
): WindowsInstallLock {
  // The flag means something else, or nothing, to other kernels.
  if (process.platform !== 'win32') throw new Error('The Windows install lock is Windows only');
  const layout = windowsInstallLayout(home);
  initialisePrivateHome(layout.home);
  privateDirectory(layout.bin);
  const before = existing(layout.lock);
  if (before?.isDirectory())
    throw new Error('A legacy installation lock needs inspection; its owner cannot be established');
  if (before && (before.isSymbolicLink() || !before.isFile()))
    throw new Error('Unsafe installation lock');
  const attempts = Math.max(1, options.attempts ?? 20);
  const wait = options.wait ?? sleep;
  let descriptor: number | undefined;
  for (let attempt = 1; descriptor === undefined; attempt++) {
    try {
      descriptor = openSync(
        layout.lock,
        constants.O_RDWR | constants.O_CREAT | WINDOWS_EXCLUSIVE_OPEN,
        0o600,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error;
      if (attempt >= attempts) throw new WindowsInstallLockBusyError(error);
      wait(100);
    }
  }
  let held = false;
  try {
    // The S2-7 file-id check: the file opened is the one checked, and no
    // link was put in its place between the two.
    const opened = fstatSync(descriptor, { bigint: true });
    const after = lstatSync(layout.lock, { bigint: true });
    if (
      !opened.isFile() ||
      after.isSymbolicLink() ||
      opened.ino !== after.ino ||
      opened.dev !== after.dev ||
      opened.nlink !== 1n ||
      opened.size !== 0n
    )
      throw new Error('Unsafe installation lock');
    const lock: WindowsInstallLock = {
      home: layout.home,
      descriptor,
      path: layout.lock,
      get released() {
        return !held;
      },
      release() {
        if (!held) return;
        held = false;
        closeSync(descriptor!);
      },
    };
    held = true;
    repairSelectors(layout.home, options.selectorFs ? { fs: options.selectorFs } : {});
    return lock;
  } catch (error) {
    held = false;
    closeSync(descriptor);
    throw error;
  }
}

function existing(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

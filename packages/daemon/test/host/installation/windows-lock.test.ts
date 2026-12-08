import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { acquireInstallationLockFor } from '../../../src/host/installation/lock.js';

/**
 * acquireInstallationLockFor on Windows (stage 4 plan, S4-5): the shared
 * exclusive-share file lock on `bin\.install-lock`. POSIX keeps the flock
 * lock, pinned by host/posix-invariance.test.ts and lock.test.ts.
 */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it.runIf(process.platform === 'win32')(
  'excludes a second installer in this process and is freed on release',
  () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-lock-for-')));
    homes.push(parent);
    const home = join(parent, '.puddle');
    mkdirSync(home);
    const lock = acquireInstallationLockFor(home, 'win32');
    expect(typeof lock.descriptor).toBe('number');
    expect(() => acquireInstallationLockFor(home, 'win32')).toThrow('Another installer');
    lock.release();
    acquireInstallationLockFor(home, 'win32').release();
  },
);

it.runIf(process.platform === 'win32')(
  'refuses a held lock at once rather than sleeping on the daemon event loop',
  () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-lock-for-')));
    homes.push(parent);
    const home = join(parent, '.puddle');
    mkdirSync(home);
    const lock = acquireInstallationLockFor(home, 'win32');
    try {
      const waits: number[] = [];
      // One attempt by default, as flock's LOCK_NB on POSIX: no wait at all.
      expect(() =>
        acquireInstallationLockFor(home, 'win32', { wait: (ms) => waits.push(ms) }),
      ).toThrow('Another installer');
      expect(waits).toEqual([]);
      // An installer that may wait asks for its attempts explicitly.
      expect(() =>
        acquireInstallationLockFor(home, 'win32', {
          attempts: 3,
          wait: (ms) => waits.push(ms),
        }),
      ).toThrow('Another installer');
      expect(waits).toEqual([100, 100]);
    } finally {
      lock.release();
    }
  },
);

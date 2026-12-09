import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ipcPath } from '../../src/node/security.js';
import { temporaryDirs } from './temporary-dirs.js';

const outside = mkdtempSync(join(tmpdir(), 'puddle-temporary-dirs-outside-'));
afterAll(() => rmSync(outside, { recursive: true, force: true }));

describe('temporaryDirs', () => {
  it('makes private directories under the temporary directory and removes only those', () => {
    const dirs = temporaryDirs();
    const one = dirs.make('puddle-temporary-dirs-');
    const two = dirs.make('puddle-temporary-dirs-');
    expect(dirname(one)).toBe(tmpdir());
    expect(basename(one)).toMatch(/^puddle-temporary-dirs-/);
    if (process.platform !== 'win32') expect(statSync(one).mode & 0o777).toBe(0o700);
    mkdirSync(join(one, 'nested'));
    writeFileSync(join(one, 'nested', 'file'), 'x');
    dirs.removeAll();
    expect(existsSync(one)).toBe(false);
    expect(existsSync(two)).toBe(false);
    expect(existsSync(outside)).toBe(true);
    // A second call has nothing left to remove.
    dirs.removeAll();
  });

  // POSIX only: a Windows home's IPC endpoints are named pipes, with no directory to remove.
  it.skipIf(process.platform === 'win32')(
    "removes the socket directories its homes were given, and no other home's",
    () => {
      const dirs = temporaryDirs({ ipcScopes: ['supervisor', 'remote'] });
      const home = dirs.make('puddle-temporary-dirs-');
      const used = dirname(ipcPath(home, 'supervisor'));
      const kept = dirname(ipcPath(outside, 'supervisor'));
      try {
        dirs.removeAll();
        expect(existsSync(home)).toBe(false);
        expect(existsSync(used)).toBe(false);
        expect(existsSync(kept)).toBe(true);
      } finally {
        rmSync(kept, { recursive: true, force: true });
      }
    },
  );

  it('never throws when a directory cannot be removed', () => {
    const failures: string[] = [];
    const dirs = temporaryDirs({
      remove: (path) => {
        failures.push(path);
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      },
    });
    const made = dirs.make('puddle-temporary-dirs-');
    expect(() => dirs.removeAll()).not.toThrow();
    expect(failures).toEqual([made]);
    rmSync(made, { recursive: true, force: true });
  });
});

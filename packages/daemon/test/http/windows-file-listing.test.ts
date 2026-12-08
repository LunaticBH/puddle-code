import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as promises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as yauzl from 'yauzl';
import { directoryZip } from '../../src/http/routes/worktrees/files/download.js';
import { directoryEntries } from '../../src/http/routes/worktrees/files/tree.js';

// Wrapped, not replaced: every lstat reaches the real filesystem unless its
// name is `held.sys`, which answers as Windows answers for a drive root's
// pagefile.sys, hiberfil.sys or swapfile.sys (EPERM on this machine, 2026-12-07).
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    lstat: vi.fn(async (...args: Parameters<typeof real.lstat>) => {
      if (basename(String(args[0])) === 'held.sys') {
        throw Object.assign(new Error('EPERM: operation not permitted, lstat'), {
          code: 'EPERM',
        });
      }
      return real.lstat(...args);
    }),
  };
});

/**
 * Entries the system holds open, listed and zipped on a Windows host
 * (application 28.60). Driven through the injected `platform`, so both
 * branches run on every host; the POSIX branch fails exactly as before.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'puddle-held-listing-'));
  writeFileSync(join(dir, 'held.sys'), 'paging');
  writeFileSync(join(dir, 'notes.txt'), 'notes');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function zipNames(bytes: Buffer): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error('no zip'));
      const names: string[] = [];
      zip.on('entry', (entry: yauzl.Entry) => {
        names.push(entry.fileName);
        zip.readEntry();
      });
      zip.on('end', () => resolve(names));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

describe('a directory listing holding an entry the system keeps open', () => {
  it('lists it from its directory record, without a size, on Windows', async () => {
    const entries = await directoryEntries(dir, new AbortController().signal, 'win32');
    expect(entries).toEqual([
      { name: 'held.sys', type: 'file', size: null, symlink: false },
      { name: 'notes.txt', type: 'file', size: 5, symlink: false },
    ]);
    expect(vi.mocked(promises.lstat)).toHaveBeenCalled();
  });

  it('still fails the listing on POSIX', async () => {
    await expect(directoryEntries(dir, new AbortController().signal, 'linux')).rejects.toThrow(
      'EPERM',
    );
  });
});

describe('a zipped directory holding an entry the system keeps open', () => {
  it('leaves it out of the zip on Windows', async () => {
    const response = new Response(directoryZip(dir, new AbortController().signal, 'win32'));
    expect(await zipNames(Buffer.from(await response.arrayBuffer()))).toEqual(['notes.txt']);
  });

  it('still fails the download on POSIX', async () => {
    const response = new Response(directoryZip(dir, new AbortController().signal, 'linux'));
    await expect(response.arrayBuffer()).rejects.toThrow();
  });
});

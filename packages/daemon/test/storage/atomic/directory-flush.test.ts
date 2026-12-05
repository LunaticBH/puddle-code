import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { flushesDirectory } from '../../../src/storage/atomic/pool.js';
import { AtomicFileSlots } from '../../../src/storage/atomic/slots.js';
import { AtomicFileSlotsSync } from '../../../src/storage/atomic/sync.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const options = (directory: string) => ({
  directory,
  prefix: 'state',
  slots: 1,
  maxBytes: 1024,
  syncFile: true,
  syncDirectory: true,
});

describe('atomic writers flush the directory only where a host can', () => {
  it('keeps the POSIX directory flush and skips it on Windows', () => {
    const base = options('/tmp/state');
    for (const platform of ['linux', 'darwin', 'freebsd'] as const)
      expect(flushesDirectory({ ...base, platform })).toBe(true);
    expect(flushesDirectory({ ...base, platform: 'win32' })).toBe(false);
    for (const platform of ['linux', 'win32'] as const) {
      expect(flushesDirectory({ ...base, platform, syncDirectory: false })).toBe(false);
      expect(flushesDirectory({ ...base, platform, syncDirectory: undefined })).toBe(false);
    }
  });

  it('publishes a directory-synced record on this host', async () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-directory-flush-'));
    roots.push(root);
    const file = join(root, 'state.json');
    new AtomicFileSlotsSync(options(root)).write(file, '{"sync":1}\n');
    expect(readFileSync(file, 'utf8')).toBe('{"sync":1}\n');
    await expect(new AtomicFileSlots(options(root)).write(file, '{"async":1}\n')).resolves.toBe(
      true,
    );
    expect(readFileSync(file, 'utf8')).toBe('{"async":1}\n');
    expect(readdirSync(root)).toEqual(['state.json']);
  });
});

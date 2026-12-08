import { lstatSync, mkdtempSync, readFileSync, rmSync, type BigIntStats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HostMemoryLedger } from '../../../../src/runtime/resources/host/ledger.js';
import {
  exactMemoryStat,
  memoryPaths,
  sameMemoryInode,
  validMemorySealInode,
} from '../../../../src/runtime/resources/host/storage.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** NTFS file id: sequence number in the top 16 bits, MFT record below. */
const ntfsId = (sequence: bigint, record: bigint) => (sequence << 48n) | record;

describe('host memory seal inode', () => {
  it('keeps the positive safe-integer rule on every platform', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      expect(validMemorySealInode(42, platform)).toBe(true);
      expect(validMemorySealInode(Number.MAX_SAFE_INTEGER, platform)).toBe(true);
      expect(validMemorySealInode(2 ** 63 + 2 ** 20, platform)).toBe(false);
      expect(validMemorySealInode(1.5, platform)).toBe(false);
      expect(validMemorySealInode(0, platform)).toBe(false);
      expect(validMemorySealInode(Number.POSITIVE_INFINITY, platform)).toBe(false);
    }
  });

  it('takes an exact decimal file id on Windows only', () => {
    const id = ntfsId(0x8000n, 5n).toString();
    for (const platform of ['linux', 'darwin'] as const)
      expect(validMemorySealInode(id, platform)).toBe(false);
    expect(validMemorySealInode(id, 'win32')).toBe(true);
    expect(validMemorySealInode((2n ** 64n - 1n).toString(), 'win32')).toBe(true);
    for (const value of [(2n ** 64n).toString(), '0', '012', '-1', '1.5', '1e3', ' 1', ''])
      expect(validMemorySealInode(value, 'win32'), JSON.stringify(value)).toBe(false);
  });

  it('tells apart nearby NTFS ids that round to the same double', () => {
    const a = ntfsId(0x8000n, 5n);
    const b = ntfsId(0x8000n, 6n);
    expect(Number(a)).toBe(Number(b)); // what number stats would have compared
    const observe = (ino: bigint) =>
      exactMemoryStat({
        ...lstatSync(tmpdir(), { bigint: true }),
        ino,
        isFile: () => true,
      } as BigIntStats);
    expect(observe(a).ino).toBe(a.toString());
    expect(sameMemoryInode(observe(a).ino, observe(b).ino)).toBe(false);
    expect(sameMemoryInode(a.toString(), observe(a).ino)).toBe(true);
    // A seal written with a safe number still names the same small id.
    expect(sameMemoryInode(42, '42')).toBe(true);
    expect(sameMemoryInode(42, 42)).toBe(true);
    expect(sameMemoryInode(42, '43')).toBe(false);
  });

  it('seals the real ledger file with its exact identity on this host', () => {
    const home = mkdtempSync(join(tmpdir(), 'puddle-seal-inode-'));
    homes.push(home);
    HostMemoryLedger.initialise(home, 64 * 1024 * 1024).close();
    const paths = memoryPaths(home, false)!;
    const seal = JSON.parse(readFileSync(paths.seal, 'utf8')) as { inode: number | string };
    const exact = lstatSync(paths.database, { bigint: true }).ino;
    if (process.platform === 'win32') expect(seal.inode).toBe(exact.toString());
    else expect(seal.inode).toBe(Number(exact)); // POSIX seals keep the number form
    HostMemoryLedger.openExisting(home)!.close();
  });
});

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  unlinkSync,
  type Stats,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  initialisePrivateHome,
  privateDirectory,
  privatePath,
  readPrivateJson,
} from '@puddle/shared/node';
import { AtomicFileSlotsSync } from '../../../storage/atomic/sync.js';

export const HOST_MEMORY_LEDGER_BYTES = 16 * 1024 * 1024;
const uncertainIo = new Map<string, unknown>();
const sealWriters = new Map<string, AtomicFileSlotsSync>();
function homeKey(home: string): string {
  try {
    return realpathSync(home);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return resolve(home);
    throw error;
  }
}

/** Never retry descriptor-opening work after an indeterminate close in this process. */
export function memoryIo<T>(home: string, operation: () => T): T {
  const key = homeKey(home);
  if (uncertainIo.has(key)) throw uncertainIo.get(key);
  try {
    return operation();
  } catch (error) {
    const syscall = (error as NodeJS.ErrnoException).syscall;
    if (syscall === 'close' || syscall === 'closedir') uncertainIo.set(homeKey(home), error);
    throw error;
  }
}
/**
 * Whether `value` can be the sealed ledger's inode as `fs.Stats.ino` reports
 * it. POSIX inodes are safe integers. NTFS file ids are 64-bit with the file's
 * sequence number in the top 16 bits, so on Windows `Stats.ino` is often above
 * Number.MAX_SAFE_INTEGER and holds the nearest double: every stat of the same
 * file reproduces it, so the seal still identifies the file, but two ids that
 * round alike would not be told apart.
 */
export function validMemorySealInode(
  value: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return Number.isSafeInteger(value) || (platform === 'win32' && Number.isInteger(value));
}
const sealSchema = z
  .object({
    format: z.literal(1),
    instance: z.uuid(),
    capacity: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    device: z.number().int().nonnegative(),
    inode: z
      .number()
      .positive()
      .refine((value) => validMemorySealInode(value)),
  })
  .strict();
export type HostMemorySeal = z.infer<typeof sealSchema>;
export interface HostMemoryPaths {
  home: string;
  directory: string;
  database: string;
  seal: string;
}

export function memoryPaths(home: string, create = true): HostMemoryPaths | null {
  home = homeKey(home);
  const directory = join(home, 'runtime-claims');
  if (create) {
    initialisePrivateHome(home);
    privateDirectory(directory);
  } else {
    try {
      privatePath(home, true);
      privatePath(directory, true);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
  return {
    home,
    directory,
    database: join(directory, 'managed-memory.sqlite'),
    seal: join(directory, 'managed-memory.seal'),
  };
}

function memoryStat(file: string, maxBytes: number): Stats {
  const stat = lstatSync(file);
  const name = basename(file);
  // Apply privatePath's owner/mode/no-symlink rules to the SAME observation as
  // the regular-file, size and link checks: sidecars may change between stats.
  if (!stat.isFile()) throw new Error(`Unsafe host memory ledger file type: ${name}`);
  if (process.getuid && stat.uid !== process.getuid())
    throw new Error(`Unsafe host memory ledger file owner: ${name}`);
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
    throw new Error(`Unsafe host memory ledger file permissions: ${name}`);
  if (stat.size > maxBytes)
    throw new Error(
      `Unsafe oversized host memory ledger file: ${name} (${stat.size} > ${maxBytes})`,
    );
  return stat;
}

function requireSingleLink(file: string, stat: Stats): Stats {
  if (stat.nlink !== 1)
    throw new Error(`Unsafe host memory ledger file link count: ${basename(file)} (${stat.nlink})`);
  return stat;
}

export function memoryFile(file: string, maxBytes: number): Stats {
  return requireSingleLink(file, memoryStat(file, maxBytes));
}

export function optionalMemoryFile(file: string, maxBytes: number) {
  try {
    return memoryFile(file, maxBytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function readMemorySeal(paths: HostMemoryPaths): HostMemorySeal | null {
  if (!optionalMemoryFile(paths.seal, 4096)) return null;
  return sealSchema.parse(readPrivateJson(paths.seal, 4096));
}

/** Every ledger inode is permanent, including across purge. */
export function createMemoryFile(file: string): void {
  const fd = openSync(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  closeSync(fd);
}

export function writeMemorySeal(paths: HostMemoryPaths, value: HostMemorySeal): void {
  const json = JSON.stringify(sealSchema.parse(value)) + '\n';
  const existing = sealWriters.get(paths.directory);
  if (existing) {
    // Its pool retains uncertain descriptors/slots after a failed attempt.
    existing.write(paths.seal, json);
    sealWriters.delete(paths.directory);
    return;
  }
  const temporary = join(paths.directory, '.managed-memory-seal-0.tmp');
  const prior = optionalMemoryFile(temporary, 4096);
  if (prior) {
    // Caller holds initialisation/controller claims, proved zero grants and no
    // launches. Recover only a complete/partial copy of this exact unused seal.
    const fd = openSync(temporary, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      const data = Buffer.alloc(4097);
      let size = 0;
      for (;;) {
        const read = readSync(fd, data, size, data.length - size, null);
        size += read;
        if (!read || size === data.length) break;
      }
      const current = memoryFile(temporary, 4096);
      if (
        size > 4096 ||
        stat.dev !== prior.dev ||
        stat.ino !== prior.ino ||
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        !json.startsWith(data.subarray(0, size).toString('utf8'))
      )
        throw new Error('Unknown memory initialisation scratch file');
    } finally {
      closeSync(fd);
    }
    unlinkSync(temporary);
  }
  const writer = new AtomicFileSlotsSync({
    directory: paths.directory,
    prefix: 'managed-memory-seal',
    slots: 1,
    maxBytes: 4096,
    syncFile: true,
    syncDirectory: true,
  });
  sealWriters.set(paths.directory, writer);
  writer.write(paths.seal, json);
  sealWriters.delete(paths.directory);
}

/** Only first initialisation: released 0.3 hosts have no independent runtime directories. */
export function requireNoRuntimeLaunches(home: string): void {
  const root = join(home, 'runtimes');
  try {
    privatePath(root, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const directory = opendirSync(root);
  try {
    if (directory.readSync())
      throw new Error('Existing runtime launches prevent memory ledger initialisation');
  } finally {
    directory.closeSync();
  }
}

export function requireMemorySidecars(paths: HostMemoryPaths): void {
  const journal = `${paths.database}-journal`;
  const maximum = HOST_MEMORY_LEDGER_BYTES + 1024 * 1024;
  try {
    const stat = memoryStat(journal, maximum);
    // macOS lstat can observe SQLite's DELETE journal after unlink (nlink=0).
    // Only this transient sidecar may be re-observed, once. Never trust the old
    // inode or retry an unsafe replacement, database operation or ledger CAS.
    if (stat.nlink === 0) optionalMemoryFile(journal, maximum);
    else requireSingleLink(journal, stat);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const suffix of ['-wal', '-shm'])
    if (optionalMemoryFile(paths.database + suffix, HOST_MEMORY_LEDGER_BYTES))
      throw new Error('Unexpected host memory ledger WAL state');
}

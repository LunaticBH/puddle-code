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
  type BigIntStats,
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
 * A ledger file's identity as this module observes it. POSIX keeps
 * `fs.Stats` and its safe-integer inode, so POSIX seals are unchanged. An NTFS
 * file id is 64-bit with the file's sequence number in the top 16 bits, often
 * above Number.MAX_SAFE_INTEGER, where `Stats.ino` holds only the nearest
 * double and nearby ids compare equal. On Windows every observation therefore
 * uses bigint stats and carries the exact id as a decimal string.
 */
export type MemoryInode = number | string;
export interface MemoryFileStat {
  dev: number;
  ino: MemoryInode;
  nlink: number;
  size: number;
  uid: number;
  mode: number;
  mtimeMs: number;
  ctimeMs: number;
  isFile(): boolean;
}

/** A bigint observation with the exact file id (Windows volume serials and sizes fit a double). */
export function exactMemoryStat(stat: BigIntStats): MemoryFileStat {
  return {
    dev: Number(stat.dev),
    ino: stat.ino.toString(),
    nlink: Number(stat.nlink),
    size: Number(stat.size),
    uid: Number(stat.uid),
    mode: Number(stat.mode),
    // The same double-millisecond times number stats give: change stamps only.
    mtimeMs: Number(stat.mtimeNs) / 1e6,
    ctimeMs: Number(stat.ctimeNs) / 1e6,
    isFile: () => stat.isFile(),
  };
}

function memoryLstat(file: string): MemoryFileStat {
  return process.platform === 'win32'
    ? exactMemoryStat(lstatSync(file, { bigint: true }))
    : lstatSync(file);
}

export function memoryFstat(fd: number): MemoryFileStat {
  return process.platform === 'win32'
    ? exactMemoryStat(fstatSync(fd, { bigint: true }))
    : fstatSync(fd);
}

const MAX_FILE_ID = 2n ** 64n - 1n;
/**
 * Whether `value` can be the sealed ledger's inode on a `platform` host: a
 * positive safe integer everywhere (POSIX's only form), or on Windows the exact
 * 64-bit file id as a canonical decimal string.
 */
export function validMemorySealInode(
  value: MemoryInode,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0;
  return platform === 'win32' && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= MAX_FILE_ID;
}

/** Exact comparison; a Windows seal holding a safe number names the same id as its decimal string. */
export function sameMemoryInode(sealed: MemoryInode, observed: MemoryInode): boolean {
  return sealed === observed || String(sealed) === String(observed);
}
const sealSchema = z
  .object({
    format: z.literal(1),
    instance: z.uuid(),
    capacity: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    device: z.number().int().nonnegative(),
    inode: z.union([z.number(), z.string()]).refine((value) => validMemorySealInode(value)),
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

function memoryStat(
  file: string,
  maxBytes: number,
  links: (stat: MemoryFileStat) => void = (stat) => requireSingleLink(file, stat),
): MemoryFileStat {
  const stat = memoryLstat(file);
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
  // Before the Windows open: a second link is refused from the observation
  // itself, whether or not that open would succeed.
  links(stat);
  if (process.platform === 'win32') requireObservedWindowsFile(file, stat);
  return stat;
}

/**
 * Windows (stage 2 plan, S2-7): lstat refuses symbolic links and junctions
 * (not regular files above), but SQLite and the readers here open by path,
 * which follows a reparse point put there after the lstat. The file the path
 * opens must be the one observed: the same volume and exact file id.
 */
function requireObservedWindowsFile(file: string, observed: MemoryFileStat): void {
  const fd = openSync(file, constants.O_RDONLY);
  try {
    const opened = memoryFstat(fd);
    if (
      !opened.isFile() ||
      opened.dev !== observed.dev ||
      !sameMemoryInode(observed.ino, opened.ino)
    )
      throw new Error(`Unsafe host memory ledger reparse point: ${basename(file)}`);
  } finally {
    closeSync(fd);
  }
}

function requireSingleLink(file: string, stat: MemoryFileStat): MemoryFileStat {
  if (stat.nlink !== 1)
    throw new Error(`Unsafe host memory ledger file link count: ${basename(file)} (${stat.nlink})`);
  return stat;
}

export function memoryFile(file: string, maxBytes: number): MemoryFileStat {
  return memoryStat(file, maxBytes);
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
      const stat = memoryFstat(fd);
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

export const HOST_MEMORY_JOURNAL_PENDING = 'HOST_MEMORY_JOURNAL_PENDING';

/**
 * The ledger's rollback journal could not be opened (Windows), most often
 * because another writer is removing it. SQLite deletes its DELETE journal at
 * the end of every commit, and Windows keeps the name "delete pending" until
 * the deleting handle closes: every open of it is refused with
 * ERROR_ACCESS_DENIED (NTSTATUS 0xC0000056), which libuv reports as EPERM.
 * Nobody can open or create that name meanwhile, SQLite included. It is
 * contention, like SQLITE_BUSY: a caller that waits for another writer tries
 * the whole check again later. Node cannot tell that state from a real access
 * denial, which also reports EPERM, so a denial is waited out too and refused
 * when the wait ends (see `hostMemoryContentionEnded`).
 */
export class HostMemoryJournalPending extends Error {
  readonly code = HOST_MEMORY_JOURNAL_PENDING;
  constructor(cause: unknown) {
    super(
      'The host memory ledger rollback journal could not be opened (delete pending or access denied)',
      { cause },
    );
    this.name = 'HostMemoryJournalPending';
  }
}

/**
 * Whether `error` is Windows refusing the observed journal: the state above.
 * Its open is refused on every build. Where Windows has no by-name stat, libuv's
 * lstat opens the name itself and would be refused the same way (only this
 * build's by-name lstat was observed). Nothing is read in either case and the
 * check still throws.
 */
export function journalDeletePending(
  error: unknown,
  journal: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const failure = error as NodeJS.ErrnoException | null;
  return (
    platform === 'win32' &&
    failure?.code === 'EPERM' &&
    (failure.syscall === 'open' || failure.syscall === 'lstat') &&
    failure.path === journal
  );
}

export const HOST_MEMORY_JOURNAL_UNLINKED = 'HOST_MEMORY_JOURNAL_UNLINKED';

/**
 * The ledger's rollback journal was observed with no links twice in a row.
 * SQLite unlinks its DELETE journal at the end of every commit, and lstat on
 * Linux and macOS can observe a journal in the middle of that unlink, with a
 * link count of 0. The second look can meet the journal of a later commit in
 * the same state. A file with no links is going away: that is another writer,
 * contention like SQLITE_BUSY, never tampering. Nothing about it is trusted: a
 * caller that waits checks everything again later, and refuses when its bound
 * ends (see `hostMemoryContentionEnded`).
 */
export class HostMemoryJournalUnlinked extends Error {
  readonly code = HOST_MEMORY_JOURNAL_UNLINKED;
  constructor() {
    super(
      'Another writer is removing the host memory ledger rollback journal: link count 0 at two observations in a row',
    );
    this.name = 'HostMemoryJournalUnlinked';
  }
}

export function requireMemorySidecars(paths: HostMemoryPaths): void {
  const journal = `${paths.database}-journal`;
  const maximum = HOST_MEMORY_LEDGER_BYTES + 1024 * 1024;
  try {
    // lstat can observe SQLite's DELETE journal during its unlink (nlink=0).
    // Only this transient sidecar may be re-observed, once, at once. A second
    // look with no links is contention (above), never a loop here. Type,
    // owner, permissions, size and any other link count are checked first on
    // both looks and refused at once. Never trust the old inode or retry an
    // unsafe replacement, database operation or ledger CAS.
    const stat = memoryStat(journal, maximum, (observed) => {
      if (observed.nlink !== 0) requireSingleLink(journal, observed);
    });
    if (stat.nlink === 0)
      memoryStat(journal, maximum, (observed) => {
        if (observed.nlink === 0) throw new HostMemoryJournalUnlinked();
        requireSingleLink(journal, observed);
      });
  } catch (error) {
    // Only this transient sidecar, only a refused lstat or open of its exact
    // name. Nothing about it is trusted: a waiting caller checks it again.
    if (journalDeletePending(error, journal)) throw new HostMemoryJournalPending(error);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const suffix of ['-wal', '-shm'])
    if (optionalMemoryFile(paths.database + suffix, HOST_MEMORY_LEDGER_BYTES))
      throw new Error('Unexpected host memory ledger WAL state');
}

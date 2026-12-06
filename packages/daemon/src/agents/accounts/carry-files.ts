import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  constants,
} from 'node:fs';
import { join } from 'node:path';
import { ensureRealDir } from './shared-files.js';
import { ForeignPathError } from './owned-dir.js';

/** One file to carry: an absolute source and a `/`-separated path under the target folder. */
export interface CarryFile {
  source: string;
  relative: string;
}

/** What one carry did, with the undo for everything it created. */
export interface CarryReport {
  /** Files written, new or replacing an older copy. */
  copied: number;
  /** Target files left as they were: equal, or modified no earlier than the source. */
  kept: number;
  /** Entries never read or written: a link, a non-file or a file past the size bound. */
  refused: number;
  /**
   * Removes the files this carry created and then the folders it created, when
   * empty. A created file whose inode, size or modification time changed was
   * written by someone else since and is left alone. Replaced files stay replaced.
   */
  rollback(): void;
}

/** A per-account state file is small. Anything larger is not carried. */
export const MAX_CARRY_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Copies per-account agent state from one account folder into another (SPEC
 * §5, task carry-over). Copy, never move. The source is read only as regular
 * files, never through a link, so a planted link cannot copy a secret. The
 * target is written only through real folders, never through a link, and a
 * file is never overwritten when the target copy is at least as new. Each
 * write goes to a temporary name in the same folder first: a new file is then
 * hard linked into place, which fails rather than replace a file that appeared
 * meanwhile, and an older copy is replaced by rename.
 *
 * The caller has already checked both account folders with
 * `assertPuddleOwnedConfigDir`. A relative path that leaves the target folder
 * throws before anything is written. Any other unexpected failure undoes what
 * this call created and is thrown.
 */
export function carryFiles(targetRoot: string, files: readonly CarryFile[]): CarryReport {
  const createdDirs: string[] = [];
  const createdFiles: ({ path: string } & Identity)[] = [];
  const segmented = files.map((file) => ({ ...file, segments: segmentsOf(file.relative) }));
  const report = { copied: 0, kept: 0, refused: 0 };
  const rollback = () => {
    for (const file of createdFiles.splice(0).reverse()) {
      try {
        const stat = lstatSync(file.path);
        if (sameIdentity(stat, file)) unlinkSync(file.path);
      } catch {
        /* Already gone, or replaced: either way not ours to remove. */
      }
    }
    for (const dir of createdDirs.splice(0).reverse()) {
      try {
        rmdirSync(dir);
      } catch {
        /* Not empty: something else wrote into it, so it stays. */
      }
    }
  };
  try {
    for (const file of segmented) {
      const bytes = readCarrySource(file.source);
      if (bytes === 'absent') continue;
      if (bytes === 'refused') {
        report.refused += 1;
        continue;
      }
      let dir = targetRoot;
      for (const segment of file.segments.slice(0, -1)) {
        dir = join(dir, segment);
        if (ensureDir(dir)) createdDirs.push(dir);
      }
      const path = join(dir, file.segments[file.segments.length - 1]!);
      const outcome = writeTarget(path, bytes.data, bytes.mtimeMs);
      if (outcome === 'refused') report.refused += 1;
      else if (outcome === 'kept') report.kept += 1;
      else {
        report.copied += 1;
        if (outcome !== 'replaced') createdFiles.push({ path, ...outcome });
      }
    }
  } catch (error) {
    rollback();
    throw error;
  }
  return { ...report, rollback };
}

function segmentsOf(relative: string): string[] {
  const segments = relative.split('/');
  if (
    relative === '' ||
    segments.some((part) => part === '' || part === '.' || part === '..' || part.includes('\\'))
  )
    throw new ForeignPathError(relative, 'not a plain relative path');
  return segments;
}

/** Creates `dir` when missing and says whether it did. A link or a non-folder throws. */
function ensureDir(dir: string): boolean {
  let existed = true;
  try {
    lstatSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    existed = false;
  }
  ensureRealDir(dir);
  return !existed;
}

export type CarrySource = 'absent' | 'refused' | { data: Buffer; mtimeMs: number };

/** Reads a regular file without following a link, bounded by `MAX_CARRY_FILE_BYTES`. */
export function readCarrySource(path: string): CarrySource {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return 'absent';
    return 'refused';
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_CARRY_FILE_BYTES) return 'refused';
    // O_NOFOLLOW is missing on win32, so check the entry itself as well.
    if (lstatSync(path).isSymbolicLink()) return 'refused';
    const data = Buffer.alloc(stat.size);
    let read = 0;
    while (read < data.length) {
      const count = readSync(fd, data, read, data.length - read, read);
      if (count === 0) break;
      read += count;
    }
    return { data: data.subarray(0, read), mtimeMs: stat.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/** What tells the file a carry created from one written over it later. */
interface Identity {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

const sameIdentity = (stat: Identity, file: Identity) =>
  stat.dev === file.dev &&
  stat.ino === file.ino &&
  stat.size === file.size &&
  stat.mtimeMs === file.mtimeMs;

type Written = 'refused' | 'kept' | 'replaced' | Identity;

function writeTarget(path: string, data: Buffer, mtimeMs: number): Written {
  let existing: { mtimeMs: number; size: number } | null = null;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) return 'refused';
    existing = { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'refused';
  }
  if (existing) {
    if (existing.mtimeMs >= mtimeMs) return 'kept';
    if (existing.size === data.length && equalsFile(path, data)) return 'kept';
  }
  const temporary = `${path}.puddle-carry-${randomBytes(6).toString('hex')}`;
  writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 });
  try {
    const when = new Date(mtimeMs);
    utimesSync(temporary, when, when);
    if (existing) {
      renameSync(temporary, path);
      return 'replaced';
    }
    try {
      linkSync(temporary, path);
    } catch (error) {
      // Something created the file meanwhile: it is newer than this carry.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'kept';
      throw error;
    }
    const stat = lstatSync(path);
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      /* Renamed into place. */
    }
  }
}

function equalsFile(path: string, data: Buffer): boolean {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return false;
  }
  try {
    const current = Buffer.alloc(data.length + 1);
    const count = readSync(fd, current, 0, current.length, 0);
    return count === data.length && current.subarray(0, count).equals(data);
  } finally {
    closeSync(fd);
  }
}

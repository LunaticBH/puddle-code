import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { SchemaReading } from './upgrade.js';

/**
 * The SQLite `user_version` of a database file, read without SQLite (stage 4
 * plan, S4-12): the CLI does not ship a SQLite binding, and opening the
 * daemon's database, even read-only, could create sidecar files beside it.
 * The value is the big-endian word at offset 60 of page 1. In WAL mode the
 * newest committed page 1 may still be in `<db>-wal`, so its frames are
 * scanned: frames belong to the log while their salts match the log
 * header's, and a page 1 frame counts once a commit frame follows it. A log
 * that cannot be read as one makes the schema unknown, never a guess.
 */

const MAGIC = Buffer.from('SQLite format 3\0', 'latin1');
const WAL_MAGIC = new Set([0x377f0682, 0x377f0683]);
/** A bound on the log scanned (SQLite checkpoints far below it by default). */
const WAL_MAX_BYTES = 1024 ** 3;

export function readSqliteUserVersion(file: string): SchemaReading {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    // No database yet: a daemon has never migrated it.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { known: true, version: 0 };
    return { known: false, reason: `the database could not be opened (${code(error)})` };
  }
  let base: number;
  try {
    const header = Buffer.alloc(100);
    if (readSync(fd, header, 0, 100, 0) < 100 || !header.subarray(0, 16).equals(MAGIC))
      return { known: false, reason: 'the database file is not a SQLite database' };
    base = header.readUInt32BE(60);
  } finally {
    closeSync(fd);
  }
  const wal = walUserVersion(`${file}-wal`);
  if (wal === 'unreadable') return { known: false, reason: 'its write-ahead log is unreadable' };
  return { known: true, version: wal ?? base };
}

/** The committed page 1 `user_version` in the log, null when the log holds none. */
function walUserVersion(file: string): number | null | 'unreadable' {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable';
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return null;
    if (size < 32 || size > WAL_MAX_BYTES) return 'unreadable';
    const header = Buffer.alloc(32);
    if (readSync(fd, header, 0, 32, 0) < 32) return 'unreadable';
    if (!WAL_MAGIC.has(header.readUInt32BE(0))) return 'unreadable';
    const pageSize = header.readUInt32BE(8);
    if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0)
      return 'unreadable';
    const salt1 = header.readUInt32BE(16);
    const salt2 = header.readUInt32BE(20);
    const frame = Buffer.alloc(24);
    const word = Buffer.alloc(4);
    let pending: number | undefined;
    let committed: number | null = null;
    for (let offset = 32; offset + 24 + pageSize <= size; offset += 24 + pageSize) {
      if (readSync(fd, frame, 0, 24, offset) < 24) return 'unreadable';
      // Frames left from an earlier log generation end this one.
      if (frame.readUInt32BE(8) !== salt1 || frame.readUInt32BE(12) !== salt2) break;
      if (frame.readUInt32BE(0) === 1) {
        if (readSync(fd, word, 0, 4, offset + 24 + 60) < 4) return 'unreadable';
        pending = word.readUInt32BE(0);
      }
      if (frame.readUInt32BE(4) !== 0) {
        if (pending !== undefined) committed = pending;
        pending = undefined;
      }
    }
    return committed;
  } catch {
    return 'unreadable';
  } finally {
    closeSync(fd);
  }
}

function code(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? 'error';
}

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { SchemaReading } from './upgrade.js';

/**
 * The SQLite `user_version` and `application_id` of a database file, read
 * without SQLite (stage 4 plan, S4-12): the CLI does not ship a SQLite
 * binding, and opening the daemon's database, even read-only, could create
 * sidecar files beside it. The values are the big-endian words at offsets 60
 * and 68 of page 1. In WAL mode the newest committed page 1 may still be in
 * `<db>-wal`, so its frames are scanned: frames belong to the log while their
 * salts match the log header's, and a page 1 frame counts once a commit frame
 * follows it. A log that cannot be read as one makes the schema unknown,
 * never a guess.
 *
 * `application_id` holds the fork track's counter (docs/roadmap/upstream-merge.md
 * 1.1): "PF" in its high half, the fork version in its low half. Zero means a
 * single-counter file, made before the fork track existed, and the reading
 * carries no `fork`. Any other value belongs to another application.
 */

const MAGIC = Buffer.from('SQLite format 3\0', 'latin1');
const WAL_MAGIC = new Set([0x377f0682, 0x377f0683]);
/** A bound on the log scanned (SQLite checkpoints far below it by default). */
const WAL_MAX_BYTES = 1024 ** 3;
/** The fork track's `application_id` base ("PF" in the high half). */
const FORK_APPLICATION_BASE = 0x50460000;
const FORK_APPLICATION_SPAN = 0x10000;

export function readSqliteUserVersion(file: string): SchemaReading {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    // No database yet: a daemon has never migrated it.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { known: true, version: 0 };
    return { known: false, reason: `the database could not be opened (${code(error)})` };
  }
  let base: Words;
  try {
    const header = Buffer.alloc(100);
    if (readSync(fd, header, 0, 100, 0) < 100 || !header.subarray(0, 16).equals(MAGIC))
      return { known: false, reason: 'the database file is not a SQLite database' };
    base = { user: header.readUInt32BE(60), application: header.readUInt32BE(68) };
  } finally {
    closeSync(fd);
  }
  const wal = walHeaderWords(`${file}-wal`);
  if (wal === 'unreadable') return { known: false, reason: 'its write-ahead log is unreadable' };
  const { user, application } = wal ?? base;
  if (application === 0) return { known: true, version: user };
  const fork = application - FORK_APPLICATION_BASE;
  if (fork < 0 || fork >= FORK_APPLICATION_SPAN)
    return {
      known: false,
      reason: `its application_id ${application} belongs to another application`,
    };
  return { known: true, version: user, fork };
}

/** Page 1's `user_version` and `application_id`. */
interface Words {
  user: number;
  application: number;
}

/** The committed page 1 header words in the log, null when the log holds none. */
function walHeaderWords(file: string): Words | null | 'unreadable' {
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
    const words = Buffer.alloc(12);
    let pending: Words | undefined;
    let committed: Words | null = null;
    for (let offset = 32; offset + 24 + pageSize <= size; offset += 24 + pageSize) {
      if (readSync(fd, frame, 0, 24, offset) < 24) return 'unreadable';
      // Frames left from an earlier log generation end this one.
      if (frame.readUInt32BE(8) !== salt1 || frame.readUInt32BE(12) !== salt2) break;
      if (frame.readUInt32BE(0) === 1) {
        if (readSync(fd, words, 0, 12, offset + 24 + 60) < 12) return 'unreadable';
        pending = { user: words.readUInt32BE(0), application: words.readUInt32BE(8) };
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

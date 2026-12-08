import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../daemon/src/db/db.js';
import { DATABASE_SCHEMA_VERSION } from '../../../daemon/src/db/migrations/index.js';
import { readSqliteUserVersion } from '../../src/lib/installation/windows/sqlite-schema.js';

/**
 * The Windows upgrade's schema reader (stage 4 plan, S4-12) against the
 * daemon's own database code in a temporary directory, on every OS: the
 * value SQLite reports must be what the reader finds, whether page 1 is
 * still in the write-ahead log or checkpointed into the file.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});
function file(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-sqlite-schema-'));
  dirs.push(dir);
  return join(dir, 'puddle.db');
}

describe('readSqliteUserVersion', () => {
  it('reads a migrated daemon database while it is open and after it is closed', () => {
    const path = file();
    const db = openDatabase(path);
    try {
      expect(readSqliteUserVersion(path)).toEqual({
        known: true,
        version: DATABASE_SCHEMA_VERSION,
      });
    } finally {
      db.close();
    }
    expect(readSqliteUserVersion(path)).toEqual({ known: true, version: DATABASE_SCHEMA_VERSION });
  });

  it('finds a committed page 1 that is only in the write-ahead log', () => {
    const path = file();
    const db = openDatabase(path);
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.pragma('wal_autocheckpoint = 0');
      db.pragma('user_version = 7777');
      expect(db.pragma('user_version', { simple: true })).toBe(7777);
      expect(readSqliteUserVersion(path)).toEqual({ known: true, version: 7777 });
    } finally {
      db.close();
    }
    expect(readSqliteUserVersion(path)).toEqual({ known: true, version: 7777 });
  });

  it('reads an absent database as never migrated', () => {
    expect(readSqliteUserVersion(file())).toEqual({ known: true, version: 0 });
  });

  it('refuses a file that is not a SQLite database', () => {
    const path = file();
    writeFileSync(path, 'not a database at all, but long enough to have a header '.repeat(4));
    expect(readSqliteUserVersion(path).known).toBe(false);
  });

  it('refuses a write-ahead log that is not one', () => {
    const path = file();
    openDatabase(path).close();
    writeFileSync(`${path}-wal`, Buffer.alloc(4096, 7));
    expect(readSqliteUserVersion(path)).toMatchObject({ known: false });
  });

  it('ignores a page 1 frame no commit follows', () => {
    const path = file();
    openDatabase(path).close();
    const pageSize = 4096;
    const header = Buffer.alloc(32);
    header.writeUInt32BE(0x377f0682, 0);
    header.writeUInt32BE(3007000, 4);
    header.writeUInt32BE(pageSize, 8);
    header.writeUInt32BE(11, 16);
    header.writeUInt32BE(12, 20);
    const frame = Buffer.alloc(24 + pageSize);
    frame.writeUInt32BE(1, 0); // page 1
    frame.writeUInt32BE(0, 4); // not a commit
    frame.writeUInt32BE(11, 8);
    frame.writeUInt32BE(12, 12);
    frame.writeUInt32BE(9999, 24 + 60);
    writeFileSync(`${path}-wal`, Buffer.concat([header, frame]));
    expect(readSqliteUserVersion(path)).toEqual({ known: true, version: DATABASE_SCHEMA_VERSION });
    frame.writeUInt32BE(5, 4); // now a commit
    writeFileSync(`${path}-wal`, Buffer.concat([header, frame]));
    expect(readSqliteUserVersion(path)).toEqual({ known: true, version: 9999 });
  });
});

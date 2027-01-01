import { existsSync, readdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectStartupHuddles } from '../../../src/host/startup/huddles.js';
import { readDatabaseFileSchema } from '../../../src/db/fork/inspect.js';
import { legacySchema } from '../../../src/db/fork/compare.js';
import {
  FORK_APPLICATION_BASE,
  LEGACY_BASE,
  LEGACY_CEILING,
} from '../../../src/db/fork/counters.js';
import { FORK_SCHEMA_VERSION } from '../../../src/db/fork/migrations/index.js';
import {
  UPSTREAM_CEILING,
  build,
  counters,
  fileState,
  scratch,
  seedEveryTable,
  snapshot,
  snapshotOf,
  writeWithFrames,
  type Rows,
} from '../../helpers/db/fork.js';

/**
 * Read-only readers on a legacy fork file (docs/roadmap/upstream-merge.md 1.5):
 * startup huddle inspection and the shared file reader classify both counters
 * on a read-only connection. A legacy 67 must not read as an upstream schema
 * newer than this build, and nothing may copy, bridge or migrate it. The
 * header words are left in the write-ahead log by a child that never closes
 * its connection, so the readers must find them there.
 */
const dirs: Array<() => void> = [];
afterEach(() => {
  for (const remove of dirs.splice(0)) remove();
});

function legacyWithFrames(version = LEGACY_CEILING) {
  const s = scratch('puddle-fork-readonly-');
  dirs.push(s.remove);
  // A merged file at (52, fork ceiling) has the schema of a legacy 67 file,
  // since the bridge changes only the two header words. Writing them back makes
  // one. Upstream entries above 52 (053 on) were never in a legacy file.
  build(s.file, { kind: 'merged', upstream: LEGACY_BASE, fork: FORK_SCHEMA_VERSION });
  writeWithFrames(s.file, `PRAGMA application_id = 0; PRAGMA user_version = ${version};`);
  return s;
}

describe('read-only readers on a legacy file', () => {
  it('has the legacy header only in the log', () => {
    const s = legacyWithFrames();
    expect(fileState(s.file).wal?.length).toBeGreaterThan(0);
  });

  it('reads the pair of a legacy file without changing it', () => {
    const s = legacyWithFrames();
    const before = fileState(s.file);
    const names = readdirSync(s.dir).filter((name) => !name.endsWith('-shm'));
    expect(readDatabaseFileSchema(s.file)).toEqual(legacySchema(LEGACY_CEILING));
    expect(fileState(s.file)).toEqual(before);
    expect(readdirSync(s.dir).filter((name) => !name.endsWith('-shm'))).toEqual(names);
  });

  it('lets startup huddle inspection through a legacy file with no huddle owners', async () => {
    const s = legacyWithFrames();
    const before = fileState(s.file);
    // No huddle rows: the selected release's metadata is never read.
    await expect(inspectStartupHuddles(s.dir, join(s.dir, 'no-release'))).resolves.toBeUndefined();
    expect(fileState(s.file)).toEqual(before);
    expect(readdirSync(s.dir).some((name) => name.includes('before-fork-track'))).toBe(false);
  });

  it('refuses a fork counter newer than this build in startup huddle inspection', async () => {
    const s = scratch('puddle-fork-readonly-');
    dirs.push(s.remove);
    build(s.file, { kind: 'merged', upstream: UPSTREAM_CEILING, fork: FORK_SCHEMA_VERSION });
    writeWithFrames(
      s.file,
      `PRAGMA application_id = ${FORK_APPLICATION_BASE + FORK_SCHEMA_VERSION + 1};`,
    );
    const before = fileState(s.file);
    await expect(inspectStartupHuddles(s.dir, join(s.dir, 'no-release'))).rejects.toThrow(
      'Selected helper cannot inspect this application database',
    );
    expect(() => readDatabaseFileSchema(s.file)).toThrow('fork schema');
    expect(fileState(s.file)).toEqual(before);
  });
});

/**
 * Review finding F3: a read-only connection to a file in WAL mode may create
 * `-shm`, and `-wal` when it is absent, and cannot remove them. What stays
 * unchanged is the logical content and both header words.
 */
describe('a read-only inspection of a cleanly closed WAL file', () => {
  it('keeps its content and header words, creating at most the log and shared memory files', () => {
    const s = scratch('puddle-fork-readonly-');
    dirs.push(s.remove);
    build(s.file, { kind: 'legacy', version: LEGACY_BASE + 6 });
    // The reference is read on the writer, before it closes: any later SQLite
    // open, read-only included, could itself create the files under test.
    let rows: Rows;
    let words: { user_version: number; application_id: number };
    const db = new Database(s.file);
    try {
      db.pragma('journal_mode = WAL');
      seedEveryTable(db);
      rows = snapshotOf(db);
      words = {
        user_version: db.pragma('user_version', { simple: true }) as number,
        application_id: db.pragma('application_id', { simple: true }) as number,
      };
    } finally {
      db.close();
    }
    expect(fileState(s.file).journal).toBe('2/2');
    expect(existsSync(`${s.file}-wal`)).toBe(false);
    const names = readdirSync(s.dir);
    expect(readDatabaseFileSchema(s.file)).toEqual(legacySchema(LEGACY_BASE + 6));
    const added = readdirSync(s.dir).filter((name) => !names.includes(name));
    expect(counters(s.file)).toEqual(words!);
    expect(snapshot(s.file)).toEqual(rows!);
    expect(added.every((name) => name === 'puddle.db-wal' || name === 'puddle.db-shm')).toBe(true);
  });
});

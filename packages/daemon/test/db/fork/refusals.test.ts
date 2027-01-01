import { existsSync, readdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../src/db/db.js';
import { MIGRATIONS } from '../../../src/db/migrations/index.js';
import { FORK_MIGRATIONS } from '../../../src/db/fork/migrations/index.js';
import {
  FORK_APPLICATION_BASE,
  LEGACY_BASE,
  LEGACY_CEILING,
} from '../../../src/db/fork/counters.js';
import {
  FORK_CEILING,
  LEGACY_MIGRATIONS,
  UPSTREAM_CEILING,
  apply,
  build,
  counters,
  fileState,
  scratch,
  snapshot,
  upstreamCounter,
  writeWithFrames,
} from '../../helpers/db/fork.js';

/**
 * Plan 1.2 and 1.3: a file this build cannot handle is refused before any
 * write, and no copy is made. A refusal of the read-only classification
 * leaves the main file, its log and its journal mode byte for byte, apart
 * from the `-shm` the read-only connection may create. A refusal raised after
 * the read-write open keeps only the content and both header words (the last
 * case below, review finding F3).
 */
const scratches: Array<ReturnType<typeof scratch>> = [];
afterEach(() => {
  for (const s of scratches.splice(0)) s.remove();
});

function folder() {
  const s = scratch();
  scratches.push(s);
  return s;
}

function edit(file: string, sql: string): void {
  const db = new Database(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

function expectRefused(
  file: string,
  message: RegExp | string,
  options: { migrate?: boolean } = {},
): void {
  const before = fileState(file);
  const names = readdirSync(file.replace(/[\\/][^\\/]+$/, ''));
  let opened: ReturnType<typeof openDatabase> | undefined;
  expect(() => {
    opened = openDatabase(file, options);
  }).toThrow(message);
  opened?.close();
  const after = fileState(file);
  expect(after.main.equals(before.main)).toBe(true);
  expect(after.wal === null).toBe(before.wal === null);
  if (before.wal) expect(after.wal!.equals(before.wal)).toBe(true);
  expect(after.journal).toBe(before.journal);
  // No copy, no partial copy and no new log beside the refused file.
  expect(
    readdirSync(file.replace(/[\\/][^\\/]+$/, '')).filter(
      (name) => !names.includes(name) && name !== 'puddle.db-shm',
    ),
  ).toEqual([]);
}

/** A pre-merge fork build (single counter, ceiling 67) opening an official database (plan 1.7a). */
function preMergeBuildOn(file: string, version: number): void {
  build(file, { kind: 'official', version });
  const db = new Database(file);
  try {
    for (const m of LEGACY_MIGRATIONS.filter((m) => m.version > version)) {
      try {
        apply(db, [m], upstreamCounter);
      } catch {
        break; // Its db.ts rolls the failed migration back and refuses to start.
      }
    }
  } finally {
    db.close();
  }
}

describe('refusals', () => {
  it('refuses an official database newer than upstream ceiling with upstream message', () => {
    const s = folder();
    build(s.file, { kind: 'official', version: UPSTREAM_CEILING });
    edit(s.file, `PRAGMA user_version = ${UPSTREAM_CEILING + 1}`);
    expectRefused(s.file, `Database schema ${UPSTREAM_CEILING + 1} is not supported`);
  });

  it('refuses a merged database with a newer upstream counter', () => {
    const s = folder();
    build(s.file, { kind: 'merged', upstream: UPSTREAM_CEILING, fork: FORK_CEILING });
    edit(s.file, `PRAGMA user_version = ${UPSTREAM_CEILING + 1}`);
    expectRefused(s.file, `Database schema ${UPSTREAM_CEILING + 1} is not supported`);
  });

  it('refuses a merged database with a newer fork counter', () => {
    const s = folder();
    build(s.file, { kind: 'merged', upstream: UPSTREAM_CEILING, fork: FORK_CEILING });
    edit(s.file, `PRAGMA application_id = ${FORK_APPLICATION_BASE + FORK_CEILING + 1}`);
    expectRefused(s.file, `Database fork schema ${FORK_CEILING + 1} is not supported`);
  });

  it.each([0x12345678, FORK_APPLICATION_BASE + 0x10000, FORK_APPLICATION_BASE - 1])(
    'refuses a foreign application_id %i',
    (applicationId) => {
      const s = folder();
      build(s.file, { kind: 'official', version: UPSTREAM_CEILING });
      edit(s.file, `PRAGMA application_id = ${applicationId}`);
      expectRefused(s.file, 'belongs to another application');
    },
  );

  it('refuses a legacy file with a fork table missing, naming it', () => {
    const s = folder();
    build(s.file, { kind: 'legacy', version: 61 });
    edit(s.file, 'DROP TABLE peer_links');
    expectRefused(s.file, /does not match its fork tables.*peer_links missing/);
  });

  it('refuses a legacy file with a later fork column present, naming it', () => {
    const s = folder();
    build(s.file, { kind: 'legacy', version: 57 });
    edit(s.file, "ALTER TABLE accounts ADD COLUMN peer_access TEXT NOT NULL DEFAULT 'full'");
    expectRefused(s.file, /does not match its fork tables.*accounts\.peer_access present/);
  });

  it('refuses fork tables under a counter outside the legacy range', () => {
    const s = folder();
    build(s.file, { kind: 'legacy', version: LEGACY_BASE + 1 });
    edit(s.file, `PRAGMA user_version = ${LEGACY_BASE}`);
    expectRefused(s.file, /does not match its fork tables/);
  });

  it('refuses a fork counter on a file below the upstream base', () => {
    const s = folder();
    build(s.file, { kind: 'official', version: LEGACY_BASE - 1 });
    edit(s.file, `PRAGMA application_id = ${FORK_APPLICATION_BASE + 1}`);
    expectRefused(s.file, /does not match its fork tables/);
  });

  // Synthetic: upstream's own 053 adds accounts.command_flags. Until it is in
  // the tree the column is added by hand, which is all the classifier reads.
  it.each([
    ['the whole later track', LEGACY_CEILING, FORK_MIGRATIONS.slice(1)],
    ['one continue column', LEGACY_BASE + 5, FORK_MIGRATIONS.slice(4, 5)],
  ])('refuses a mixed file (%s) and names the mix', (_label, version, entries) => {
    const s = folder();
    build(s.file, { kind: 'official', version: LEGACY_BASE });
    const db = new Database(s.file);
    try {
      db.exec('ALTER TABLE accounts ADD COLUMN command_flags TEXT');
      for (const m of entries) db.exec(m.sql);
      db.pragma(`user_version = ${version}`);
    } finally {
      db.close();
    }
    expectRefused(s.file, 'a fork build ran on an official database');
  });

  // Real mixed files, once upstream migrations above the base are in the tree.
  const officialAboveBase = MIGRATIONS.filter((m) => m.version > LEGACY_BASE);
  it.runIf(officialAboveBase.length > 0).each(officialAboveBase.map((m) => m.version))(
    'refuses official %i after a pre-merge fork build ran on it',
    (version) => {
      const s = folder();
      preMergeBuildOn(s.file, version);
      expectRefused(s.file, 'a fork build ran on an official database');
    },
  );

  it('leaves a refused file and its committed log frames unchanged', () => {
    const s = folder();
    build(s.file, { kind: 'official', version: UPSTREAM_CEILING });
    writeWithFrames(
      s.file,
      `CREATE TABLE kept (value TEXT); INSERT INTO kept VALUES ('frame');
       PRAGMA user_version = ${UPSTREAM_CEILING + 1};`,
    );
    expect(fileState(s.file).journal).toBe('2/2');
    expectRefused(s.file, `Database schema ${UPSTREAM_CEILING + 1} is not supported`);
    expect(counters(s.file).user_version).toBe(UPSTREAM_CEILING + 1);
  });

  it('refuses a legacy file for host maintenance without copying or bridging it', () => {
    const s = folder();
    build(s.file, { kind: 'legacy', version: LEGACY_CEILING });
    expectRefused(s.file, 'Host maintenance requires the current database schema', {
      migrate: false,
    });
    expect(existsSync(`${s.file}.before-fork-track-${LEGACY_CEILING}`)).toBe(false);
  });

  it('refuses a file below the fork ceiling for host maintenance', () => {
    const s = folder();
    build(s.file, { kind: 'merged', upstream: UPSTREAM_CEILING, fork: FORK_CEILING - 1 });
    expectRefused(s.file, 'Host maintenance requires the current database schema', {
      migrate: false,
    });
  });

  it('opens the current pair for host maintenance', () => {
    const s = folder();
    build(s.file, { kind: 'merged', upstream: UPSTREAM_CEILING, fork: FORK_CEILING });
    openDatabase(s.file, { migrate: false }).close();
  });
});

/**
 * Review finding F3: a refusal raised after the read-write connection opened
 * (here host maintenance on an older upstream counter, which the read-only
 * classification lets through) closes that connection, and its close may
 * checkpoint committed log frames into the main file. So the main file's
 * bytes are not the claim: its logical content and both header words are.
 */
describe('a refusal after the read-write open', () => {
  it('keeps the content and header words of a file with committed log frames', () => {
    const s = folder();
    build(s.file, { kind: 'merged', upstream: UPSTREAM_CEILING - 1, fork: FORK_CEILING });
    writeWithFrames(s.file, "INSERT INTO repos (path) VALUES ('/framed');");
    const rows = snapshot(s.file);
    const words = counters(s.file);
    expect(rows.repos).toContainEqual(expect.objectContaining({ path: '/framed' }));
    expect(() => openDatabase(s.file, { migrate: false })).toThrow(
      'Host maintenance requires the current database schema',
    );
    expect(counters(s.file)).toEqual(words);
    expect(snapshot(s.file)).toEqual(rows);
  });
});

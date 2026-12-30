import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../../src/db/db.js';
import { classifyDatabase } from '../../../src/db/fork/tracks.js';
import { LEGACY_BASE, LEGACY_CEILING } from '../../../src/db/fork/counters.js';
import {
  build,
  counters,
  fileState,
  scratch,
  seedEveryTable,
  snapshot,
} from '../../helpers/db/fork.js';

/**
 * Plan 1.2a: one copy of a legacy fork database is kept before the bridge,
 * beside it as `<name>.before-fork-track-<old user_version>`. SQLite makes it
 * from the read-only connection, so the source is not written.
 */
const scratches: Array<ReturnType<typeof scratch>> = [];
afterEach(() => {
  for (const s of scratches.splice(0)) s.remove();
});

function legacy(version: number) {
  const s = scratch();
  scratches.push(s);
  build(s.file, { kind: 'legacy', version });
  const db = new Database(s.file);
  try {
    seedEveryTable(db);
  } finally {
    db.close();
  }
  return { ...s, copy: `${s.file}.before-fork-track-${version}`, rows: snapshot(s.file) };
}

describe('the kept copy', () => {
  it('opens as the same legacy file with every row of every table', () => {
    const s = legacy(LEGACY_BASE + 9);
    openDatabase(s.file).close();
    expect(existsSync(s.copy)).toBe(true);
    const copy = new Database(s.copy, { readonly: true, fileMustExist: true });
    try {
      expect(classifyDatabase(copy)).toEqual({
        kind: 'legacy',
        version: LEGACY_BASE + 9,
        upstream: LEGACY_BASE,
        fork: 9,
      });
    } finally {
      copy.close();
    }
    expect(snapshot(s.copy)).toEqual(s.rows);
    expect(existsSync(`${s.copy}.partial`)).toBe(false);
  });

  it('holds committed log frames and leaves the main file and its log unchanged', () => {
    const s = legacy(LEGACY_CEILING);
    // A second connection keeps the frames in the log: its commits are not checkpointed.
    const writer = new Database(s.file);
    let during: ReturnType<typeof fileState> | undefined;
    try {
      writer.pragma('journal_mode = WAL');
      writer.pragma('wal_autocheckpoint = 0');
      writer.exec("INSERT INTO repos (path) VALUES ('/framed')");
      const before = fileState(s.file);
      expect(before.wal?.length).toBeGreaterThan(0);
      openDatabase(s.file, {
        steps: {
          copied: () => {
            during = fileState(s.file);
          },
        },
      }).close();
      expect(during!.main.equals(before.main)).toBe(true);
      expect(during!.wal!.equals(before.wal!)).toBe(true);
    } finally {
      writer.close();
    }
    const copy = new Database(s.copy, { readonly: true, fileMustExist: true });
    try {
      expect(copy.prepare("SELECT count(*) AS n FROM repos WHERE path = '/framed'").get()).toEqual({
        n: 1,
      });
    } finally {
      copy.close();
    }
  });

  it('refuses the open and leaves the database unbridged when the copy cannot be written', () => {
    const s = legacy(LEGACY_BASE + 3);
    // A folder where the temporary copy goes cannot be removed as a leftover file.
    mkdirSync(`${s.copy}.partial`);
    writeFileSync(join(`${s.copy}.partial`, 'held'), 'x');
    const before = fileState(s.file);
    expect(() => openDatabase(s.file)).toThrow('Could not keep a copy of the database');
    expect(fileState(s.file).main.equals(before.main)).toBe(true);
    expect(counters(s.file)).toEqual({ user_version: LEGACY_BASE + 3, application_id: 0 });
    expect(existsSync(s.copy)).toBe(false);
  });

  it('leaves no file under the final name after a stop in the middle of the copy', () => {
    const s = legacy(LEGACY_BASE + 5);
    expect(() =>
      openDatabase(s.file, {
        steps: {
          copying: () => {
            throw new Error('stopped while copying');
          },
        },
      }),
    ).toThrow('stopped while copying');
    expect(existsSync(s.copy)).toBe(false);
    expect(counters(s.file)).toEqual({ user_version: LEGACY_BASE + 5, application_id: 0 });
    // The next open removes the leftover and copies again.
    openDatabase(s.file).close();
    expect(existsSync(s.copy)).toBe(true);
    expect(existsSync(`${s.copy}.partial`)).toBe(false);
    expect(snapshot(s.copy)).toEqual(s.rows);
  });

  it('makes no second copy when one exists', () => {
    const s = legacy(LEGACY_BASE + 7);
    // The first open copies, then stops inside the bridge: the file stays legacy.
    expect(() =>
      openDatabase(s.file, {
        steps: {
          inside: (step) => {
            if (step.track === 'bridge') throw new Error('stopped in the bridge');
          },
        },
      }),
    ).toThrow('stopped in the bridge');
    const first = readFileSync(s.copy);
    const mtime = statSync(s.copy).mtimeMs;
    let copied = 0;
    openDatabase(s.file, { steps: { copying: () => void copied++ } }).close();
    expect(copied).toBe(0);
    expect(readFileSync(s.copy).equals(first)).toBe(true);
    expect(statSync(s.copy).mtimeMs).toBe(mtime);
    openDatabase(s.file).close();
    expect(readFileSync(s.copy).equals(first)).toBe(true);
  });

  it('makes no copy of a database that is not legacy', () => {
    const s = scratch();
    scratches.push(s);
    build(s.file, { kind: 'official', version: LEGACY_BASE });
    openDatabase(s.file).close();
    expect(
      [LEGACY_BASE, ...Array.from({ length: 16 }, (_, i) => LEGACY_BASE + i)].some((v) =>
        existsSync(`${s.file}.before-fork-track-${v}`),
      ),
    ).toBe(false);
  });

  // POSIX only: Windows keeps no mode bits, and the folder's access list governs the copy.
  it.skipIf(process.platform === 'win32')('takes the database file mode', () => {
    const s = legacy(LEGACY_BASE + 2);
    chmodSync(s.file, 0o600);
    openDatabase(s.file).close();
    expect(statSync(s.copy).mode & 0o777).toBe(0o600);
  });
});

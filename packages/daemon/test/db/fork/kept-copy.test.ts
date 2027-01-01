import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, join } from 'node:path';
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

/** The open's refusal, or a failure when it was not refused. */
function refusal(open: () => { close(): void }): Error {
  try {
    open().close();
  } catch (error) {
    return error as Error;
  }
  throw new Error('the open was not refused');
}

/** A legacy file at `version` with no seeded rows: a valid copy that differs from a seeded one. */
function otherLegacy(version: number): string {
  const s = scratch('puddle-fork-other-');
  scratches.push(s);
  build(s.file, { kind: 'legacy', version });
  return s.file;
}

function expectUnwritten(s: ReturnType<typeof legacy>, before: ReturnType<typeof fileState>) {
  expect(fileState(s.file).main.equals(before.main)).toBe(true);
  expect(counters(s.file)).toEqual({
    user_version: before.main.readUInt32BE(60),
    application_id: 0,
  });
  expect(existsSync(`${s.copy}.2`)).toBe(false);
}

/**
 * Review finding F7: an entry already at the kept copy's name is checked
 * before it is trusted. Anything that is not a valid copy refuses the open
 * before any write. A valid copy of another state of the file leads to a new
 * numbered copy, and the numbered copies are bounded.
 */
describe('an entry already at the kept copy name', () => {
  it('refuses an empty file there before any write, naming it', () => {
    const s = legacy(LEGACY_BASE + 8);
    writeFileSync(s.copy, '');
    const before = fileState(s.file);
    const error = refusal(() => openDatabase(s.file));
    expect(error.message).toContain(s.copy);
    expect(error.message).toContain('is not a valid copy');
    expect(error.message).toContain('Move it elsewhere');
    expectUnwritten(s, before);
    expect(statSync(s.copy).size).toBe(0);
  });

  it('refuses a folder there before any write, naming it', () => {
    const s = legacy(LEGACY_BASE + 8);
    mkdirSync(s.copy);
    const before = fileState(s.file);
    const error = refusal(() => openDatabase(s.file));
    expect(error.message).toContain(s.copy);
    expect(error.message).toContain('not a regular file');
    expectUnwritten(s, before);
  });

  it('refuses a legacy file of another version there', () => {
    const s = legacy(LEGACY_BASE + 8);
    copyFileSync(otherLegacy(LEGACY_BASE + 6), s.copy);
    const before = fileState(s.file);
    const error = refusal(() => openDatabase(s.file));
    expect(error.message).toContain(s.copy);
    expect(error.message).toContain('is not a valid copy');
    expectUnwritten(s, before);
  });

  it('keeps a valid copy of another state of the file and writes a numbered copy after it', () => {
    const s = legacy(LEGACY_BASE + 8);
    copyFileSync(otherLegacy(LEGACY_BASE + 8), s.copy);
    const earlier = readFileSync(s.copy);
    openDatabase(s.file).close();
    expect(readFileSync(s.copy).equals(earlier)).toBe(true);
    expect(snapshot(`${s.copy}.2`)).toEqual(s.rows);
    expect(existsSync(`${s.copy}.3`)).toBe(false);
    // The numbered copy sorts after the first.
    expect(
      readdirSync(s.dir)
        .filter((name) => name.includes('before-fork-track'))
        .sort(),
    ).toEqual([basename(s.copy), basename(`${s.copy}.2`)]);
  });

  it('reuses the numbered copy across a restart loop', () => {
    const s = legacy(LEGACY_BASE + 8);
    copyFileSync(otherLegacy(LEGACY_BASE + 8), s.copy);
    for (let i = 0; i < 3; i++)
      expect(() =>
        openDatabase(s.file, {
          steps: {
            inside: (step) => {
              if (step.track === 'bridge') throw new Error('stopped in the bridge');
            },
          },
        }),
      ).toThrow('stopped in the bridge');
    expect(existsSync(`${s.copy}.2`)).toBe(true);
    expect(existsSync(`${s.copy}.3`)).toBe(false);
    openDatabase(s.file).close();
    expect(existsSync(`${s.copy}.3`)).toBe(false);
  });

  // The check of the hardening: equal row counts do not make a copy match.
  it('writes a numbered copy when the rows changed but their counts did not', () => {
    const s = legacy(LEGACY_BASE + 8);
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
    // An earlier build used the still-legacy file again.
    const db = new Database(s.file);
    try {
      db.exec("UPDATE repos SET path = '/edited-after-copy'");
    } finally {
      db.close();
    }
    const edited = snapshot(s.file);
    openDatabase(s.file).close();
    expect(readFileSync(s.copy).equals(first)).toBe(true);
    expect(snapshot(`${s.copy}.2`)).toEqual(edited);
    expect(existsSync(`${s.copy}.3`)).toBe(false);
  });

  it('refuses once every numbered name holds a copy of another state', () => {
    const s = legacy(LEGACY_BASE + 8);
    const other = otherLegacy(LEGACY_BASE + 8);
    copyFileSync(other, s.copy);
    for (let n = 2; n <= 9; n++) copyFileSync(other, `${s.copy}.${n}`);
    const before = fileState(s.file);
    const error = refusal(() => openDatabase(s.file));
    expect(error.message).toContain(s.copy);
    expect(error.message).toContain('Move them elsewhere');
    expect(fileState(s.file).main.equals(before.main)).toBe(true);
    expect(counters(s.file)).toEqual({ user_version: LEGACY_BASE + 8, application_id: 0 });
    expect(existsSync(`${s.copy}.10`)).toBe(false);
  });

  it('removes leftover partial copies and their sidecars at the next open', () => {
    const s = legacy(LEGACY_BASE + 4);
    const leftovers = [`${s.copy}.partial`, `${s.copy}.2.partial`].flatMap((partial) => [
      partial,
      `${partial}-wal`,
      `${partial}-shm`,
      `${partial}-journal`,
    ]);
    for (const path of leftovers) writeFileSync(path, 'left');
    openDatabase(s.file).close();
    expect(leftovers.filter((path) => existsSync(path))).toEqual([]);
    expect(snapshot(s.copy)).toEqual(s.rows);
  });
});

/**
 * Review finding F8: before the rename the copy passes `PRAGMA quick_check`
 * and holds as many rows in each table as the database. A copy that fails is
 * removed and the open is refused with the database unbridged.
 */
describe('the check of a new copy', () => {
  it('refuses a copy that fails quick_check and removes it', () => {
    const s = legacy(LEGACY_BASE + 9);
    const before = fileState(s.file);
    const error = refusal(() =>
      openDatabase(s.file, {
        steps: {
          copying: (partial) => {
            const db = new Database(partial, { readonly: true, fileMustExist: true });
            const { rootpage } = db
              .prepare("SELECT rootpage FROM sqlite_master WHERE name = 'repos'")
              .get() as { rootpage: number };
            const size = db.pragma('page_size', { simple: true }) as number;
            db.close();
            const fd = openSync(partial, 'r+');
            try {
              // An invalid b-tree page type on the table's root page.
              writeSync(fd, Buffer.from([0xff]), 0, 1, (rootpage - 1) * size);
            } finally {
              closeSync(fd);
            }
          },
        },
      }),
    );
    expect(error.message).toContain('quick_check');
    expect(existsSync(`${s.copy}.partial`)).toBe(false);
    expect(existsSync(s.copy)).toBe(false);
    expect(fileState(s.file).main.equals(before.main)).toBe(true);
    expect(counters(s.file)).toEqual({ user_version: LEGACY_BASE + 9, application_id: 0 });
  });

  it('refuses a copy whose row count differs in a table and removes it', () => {
    const s = legacy(LEGACY_BASE + 9);
    const error = refusal(() =>
      openDatabase(s.file, {
        steps: {
          copying: (partial) => {
            const db = new Database(partial);
            try {
              db.pragma('foreign_keys = OFF');
              db.exec("INSERT INTO repos (path) VALUES ('/extra')");
            } finally {
              db.close();
            }
          },
        },
      }),
    );
    expect(error.message).toContain('repos');
    expect(error.message).toContain('rows');
    expect(existsSync(`${s.copy}.partial`)).toBe(false);
    expect(existsSync(s.copy)).toBe(false);
    expect(counters(s.file)).toEqual({ user_version: LEGACY_BASE + 9, application_id: 0 });
  });

  // The check of the hardening: the rows are compared by value, not only counted.
  it('refuses a copy whose rows differ with the same counts and removes it', () => {
    const s = legacy(LEGACY_BASE + 9);
    const error = refusal(() =>
      openDatabase(s.file, {
        steps: {
          copying: (partial) => {
            const db = new Database(partial);
            try {
              db.exec("UPDATE repos SET path = '/changed-in-copy'");
            } finally {
              db.close();
            }
          },
        },
      }),
    );
    expect(error.message).toContain('its rows in repos differ');
    expect(existsSync(`${s.copy}.partial`)).toBe(false);
    expect(existsSync(s.copy)).toBe(false);
    expect(counters(s.file)).toEqual({ user_version: LEGACY_BASE + 9, application_id: 0 });
  });
});

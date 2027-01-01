import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { DatabaseRefused, classifyDatabase } from './tracks.js';

/**
 * One copy of a legacy fork database, kept before the bridge (SPEC fork data
 * topic, "The kept copy"; docs/roadmap/upstream-merge.md 1.2a). A pre-merge
 * build cannot undo the bridge, so this copy is the way back to one.
 *
 * SQLite makes it with `VACUUM INTO` from the read-only connection that
 * classified the file, so it holds every committed log frame and the source is
 * not written. It is written under a temporary name in the same folder. Before
 * the rename it must pass `PRAGMA quick_check`, read back as the same legacy
 * file and hold the source's rows in each table: as many, with the same digest
 * of their values. Puddle never deletes it.
 *
 * An entry already at the name is checked first (review findings F7 and F8).
 * One that is not a regular file, or not a valid copy, refuses the open before
 * any write. A valid copy with the source's rows (compared the same way) is
 * the copy, kept as it is. A valid copy of another state of the file (an
 * earlier legacy file at the same version, a restored backup bridged again, or
 * the same file edited by an earlier build after an open stopped before its
 * bridge) is kept too, and the copy goes to the next numbered name, `.2` to
 * `.9`, which sort after the first. A numbered copy that matches is reused, so
 * a restart loop adds none. Past `.9` the open refuses.
 */
export function keptCopyPath(file: string, version: number, number = 1): string {
  const first = `${file}.before-fork-track-${version}`;
  return number === 1 ? first : `${first}.${number}`;
}

/** The highest numbered copy. One digit, so every name sorts after the one before it. */
export const KEPT_COPY_LIMIT = 9;

export interface CopyHooks {
  /** Tests only: after the copy is written under its temporary name, before it is checked. */
  copying?(partial: string): void;
  /** Tests only: after the copy is renamed into place, while the read-only connection is open. */
  copied?(path: string): void;
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** A temporary copy and the files SQLite may leave beside it. */
const partialFiles = (partial: string) => [
  partial,
  `${partial}-wal`,
  `${partial}-shm`,
  `${partial}-journal`,
];

/** Leftover temporary files go. Anything else under those names refuses the open. */
function removeLeftovers(partial: string): void {
  for (const path of partialFiles(partial)) {
    if (!exists(path)) continue;
    if (!lstatSync(path).isFile())
      throw new Error(`${path} is in the way and is not a file Puddle left`);
    rmSync(path);
  }
}

const quote = (path: string) => `'${path.replaceAll("'", "''")}'`;
const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;

function sync(path: string, flags: 'r' | 'r+'): void {
  const fd = openSync(path, flags);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const UNCHANGED = 'the database was not changed';

/** Every failure refuses the open with its reason. Nothing has changed the database yet. */
function attempt<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof DatabaseRefused) throw error;
    throw new DatabaseRefused(
      `Could not keep a copy of the database before its fork track bridge (${
        (error as Error).message
      }); nothing was changed.`,
    );
  }
}

/** A table's row count and the sum of its rows' digests, so row order does not matter. */
interface TableRows {
  rows: number;
  digest: bigint;
}
type RowCounts = Map<string, TableRows>;

const DIGEST_MODULUS = 1n << 256n;

/** One row's values with their storage classes, as a number. */
function rowDigest(values: unknown[]): bigint {
  const hash = createHash('sha256');
  for (const value of values) {
    if (value === null) hash.update('n;');
    else if (typeof value === 'bigint') hash.update(`i${value};`);
    else if (typeof value === 'number') {
      const real = Buffer.alloc(8);
      real.writeDoubleBE(value);
      hash.update('r');
      hash.update(real);
    } else {
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
      hash.update(`${Buffer.isBuffer(value) ? 'b' : 't'}${bytes.length}:`);
      hash.update(bytes);
    }
  }
  return BigInt(`0x${hash.digest('hex')}`);
}

/**
 * Rows in each table, by name: how many, and a digest of every value (the
 * check of the hardening, so a copy of an edited file with the same counts
 * does not match). `VACUUM INTO` may renumber rowids, so the digest ignores
 * row order and reads only the declared columns.
 */
function rowCounts(db: Database.Database): RowCounts {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .pluck()
    .all() as string[];
  return new Map(
    names.sort().map((name): [string, TableRows] => {
      const select = db
        .prepare(`SELECT * FROM ${quoteName(name)}`)
        .raw(true)
        .safeIntegers(true);
      let rows = 0;
      let digest = 0n;
      for (const row of select.iterate() as Iterable<unknown[]>) {
        rows++;
        digest = (digest + rowDigest(row)) % DIGEST_MODULUS;
      }
      return [name, { rows, digest }];
    }),
  );
}

/** Why `copy` differs from `source` in its tables or rows, or null when it does not. */
function rowDifference(source: RowCounts, copy: RowCounts): string | null {
  for (const [table, { rows, digest }] of source) {
    const copied = copy.get(table);
    if (copied === undefined) return `it has no table ${table}`;
    if (copied.rows !== rows)
      return `it holds ${copied.rows} rows in ${table}, the database ${rows}`;
    if (copied.digest !== digest) return `its rows in ${table} differ from the database's`;
  }
  for (const table of copy.keys())
    if (!source.has(table)) return `it has a table ${table} the database has not`;
  return null;
}

/**
 * The checks a copy passes, the same for a new copy and for one found at the
 * name: `PRAGMA quick_check` answers ok and the file reads back as the same
 * legacy database. Returns its rows by table, or why it is not a valid copy.
 */
function checkCopy(path: string, version: number): RowCounts | string {
  let copy: Database.Database;
  try {
    copy = new Database(path, { readonly: true, fileMustExist: true });
  } catch (error) {
    return `it cannot be opened (${(error as Error).message})`;
  }
  try {
    let answer: string;
    try {
      const rows = copy.pragma('quick_check') as Array<{ quick_check: string }>;
      answer = rows.map((row) => row.quick_check).join('; ');
    } catch (error) {
      answer = (error as Error).message;
    }
    if (answer !== 'ok') return `quick_check did not answer ok (${answer.slice(0, 200)})`;
    try {
      const state = classifyDatabase(copy);
      if (state.kind !== 'legacy' || state.version !== version)
        return 'it does not read back as the same legacy database';
    } catch (error) {
      return `it does not read back as the same legacy database (${(error as Error).message})`;
    }
    return rowCounts(copy);
  } finally {
    copy.close();
  }
}

/** What is at one copy name. */
function existing(
  file: string,
  path: string,
  version: number,
  source: RowCounts,
): 'absent' | 'matching' | 'different' {
  if (!exists(path)) return 'absent';
  const inWay = (why: string) =>
    new DatabaseRefused(
      `Database ${file} needs a copy kept before its fork track bridge, but ${path} is in the way: ${why}. Move it elsewhere, then start Puddle again; ${UNCHANGED}.`,
    );
  if (!lstatSync(path).isFile()) throw inWay('it is not a regular file');
  const checked = checkCopy(path, version);
  if (typeof checked === 'string') throw inWay(`it is not a valid copy, as ${checked}`);
  return rowDifference(source, checked) === null ? 'matching' : 'different';
}

export function keepLegacyCopy(
  readonly: Database.Database,
  file: string,
  version: number,
  hooks: CopyHooks = {},
): void {
  const names = Array.from({ length: KEPT_COPY_LIMIT }, (_, i) =>
    keptCopyPath(file, version, i + 1),
  );
  attempt(() => {
    for (const name of names) removeLeftovers(`${name}.partial`);
  });
  const source = attempt(() => rowCounts(readonly));
  for (const final of names) {
    const found = attempt(() => existing(file, final, version, source));
    // An earlier open made it and stopped before or after the bridge.
    if (found === 'matching') return;
    if (found === 'absent') return writeCopy(readonly, file, final, version, source, hooks);
  }
  throw new DatabaseRefused(
    `Database ${file} needs a copy kept before its fork track bridge, but ${names[0]} and its numbered copies up to .${KEPT_COPY_LIMIT} each hold another state of the database. Move them elsewhere, then start Puddle again; ${UNCHANGED}.`,
  );
}

function writeCopy(
  readonly: Database.Database,
  file: string,
  final: string,
  version: number,
  source: RowCounts,
  hooks: CopyHooks,
): void {
  const partial = `${final}.partial`;
  attempt(() => readonly.exec(`VACUUM INTO ${quote(partial)}`));
  hooks.copying?.(partial);
  attempt(() => {
    const checked = checkCopy(partial, version);
    const wrong = typeof checked === 'string' ? checked : rowDifference(source, checked);
    if (wrong !== null) {
      for (const path of partialFiles(partial)) rmSync(path, { force: true });
      throw new Error(`the copy was removed, as ${wrong}`);
    }
    if (process.platform !== 'win32') chmodSync(partial, statSync(file).mode & 0o777);
    sync(partial, 'r+');
    renameSync(partial, final);
    // Windows cannot open a folder to sync it. NTFS journals the rename itself.
    if (process.platform !== 'win32') sync(dirname(final), 'r');
  });
  hooks.copied?.(final);
}

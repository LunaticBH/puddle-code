/**
 * The history index file (memory and history M8a, roadmap section 4.3):
 * `profiles/<p>/history/index/index.sqlite`, a cache of the text of a
 * profile's chats and archive chats for search. It is opened only in the
 * history worker (D17), never on the daemon's thread, because `better-sqlite3`
 * is synchronous.
 *
 * Settings, and why:
 *
 * - `journal_mode = DELETE` with `synchronous = FULL`. Each slice is one
 *   transaction. A worker killed mid-slice leaves its rollback journal. A hot
 *   one is rolled back by SQLite at the next open. One whose header is still
 *   zero (nothing synced yet) is not hot: SQLite ignores it, and the next
 *   open removes it under SQLite's exclusive lock. Either way a slice that did
 *   not commit never shows a row. Between transactions and after a clean close no
 *   journal, `-wal` or `-shm` file is left beside the index, so a profile
 *   folder can be renamed as soon as its worker is drained (on Windows an
 *   open or leftover file blocks that). WAL would leave `-wal` and `-shm`
 *   files while open and needs a checkpoint to remove them.
 * - `mmap_size = 0` and `temp_store = MEMORY` with a bounded page cache
 *   (`INDEX_CACHE_KIB`): SQLite's memory lies outside the worker's V8 limit,
 *   so it is capped here.
 * - `max_page_count` holds the file under `INDEX_MAX_BYTES`. A write that
 *   would pass it fails with `SQLITE_FULL`, its transaction rolls back, and the
 *   caller reports the `index_full` coverage state.
 *
 * Opening. The file carries its own `application_id` and `user_version`. A
 * file is rebuilt only when it positively fails a check: SQLite says it is not
 * a database or is corrupt, its version or application id differ, or its
 * schema is not exactly this one (a worker ended while creating it leaves
 * version 0). Any other failure (busy, too many open files, a permission, a
 * link where the file should be) is the `unavailable` coverage state and the
 * file is kept, to be tried again later (the X1 lesson: a passing fault is
 * never a reason to delete), and so is a passing fault on one of the history
 * folders above it. The open runs no `quick_check`: it reads every page, up to
 * 2 GiB, at every worker start. A page SQLite finds corrupt while in use
 * (`SQLITE_CORRUPT`) makes that task discard the file instead (`hold.ts`), and
 * the next open makes a fresh one. The profile's folder must already exist: an
 * index is never made for a deleted profile, and never inside a
 * `.deleting-*` leftover, because the path is always `profiles/<id>`.
 *
 * The file is private: created with mode 0600 inside the 0700 folders
 * `paths.ts` makes. Nothing of its content is put in an error.
 */
import Database from 'better-sqlite3';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { HistoryError, isHistoryError } from '../errors.js';
import { errorCode, nodeArchiveFs, type ArchiveFs } from '../files.js';
import { ensureHistoryDir, historyPaths, probeHistoryDir } from '../paths.js';

export const INDEX_FILE = 'index.sqlite';
export const INDEX_VERSION = 2;
/** 'PdIx': marks the file as Puddle's history index. */
export const INDEX_APPLICATION_ID = 0x50644978;
/** The index stops growing here and says so in its coverage. */
export const INDEX_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** SQLite's page cache for the index, outside the worker's V8 limit. */
export const INDEX_CACHE_KIB = 4 * 1024;
/**
 * The index's tokenizer and prefix settings. Search (M9a) builds its TEMP
 * tables with the same ones, so a word is always what the index calls a word.
 */
export const INDEX_TOKENIZE = 'unicode61 remove_diacritics 2';
export const INDEX_PREFIX = '2 3';

/**
 * The tables of section 4.3. An archive chat's message is addressed by its
 * number: its `offset` and `length` stay null, because a re-render moves its
 * bytes without changing its text (M8a deviation).
 */
const SCHEMA = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE sources (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('chat', 'archive')),
    key TEXT NOT NULL,
    agent TEXT,
    ref TEXT,
    account INTEGER,
    title TEXT,
    updated TEXT,
    digest TEXT,
    indexed_digest TEXT,
    size INTEGER,
    position INTEGER NOT NULL DEFAULT 0,
    inside INTEGER,
    prefix_hash TEXT,
    state TEXT NOT NULL DEFAULT 'live' CHECK (state IN ('live', 'reset', 'gone')),
    dirty INTEGER NOT NULL DEFAULT 1,
    tries INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0,
    UNIQUE (kind, key)
  )`,
  `CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    source INTEGER NOT NULL,
    offset INTEGER,
    length INTEGER,
    number INTEGER,
    record_uuid TEXT,
    role TEXT NOT NULL,
    at TEXT
  )`,
  `CREATE INDEX messages_record ON messages (source, record_uuid)`,
  `CREATE INDEX messages_source ON messages (source, id)`,
  `CREATE INDEX sources_dirty ON sources (dirty, tries, updated DESC, id)`,
  `CREATE VIRTUAL TABLE message_text USING fts5(
    text,
    content = '',
    contentless_delete = 1,
    prefix = '${INDEX_PREFIX}',
    tokenize = '${INDEX_TOKENIZE}'
  )`,
];

export type IndexDatabase = Database.Database;

export type IndexCoverage =
  'ready' | 'profile_missing' | 'unavailable' | 'storage_low' | 'index_full';
export type IndexRebuild = 'missing' | 'version' | 'corrupt';

export interface IndexOpenInput {
  profilesDir: string;
  profile: string;
  /** Injected for tests; never above `INDEX_MAX_BYTES`. */
  maxBytes?: number;
}

export interface IndexOpenDeps {
  fs?: ArchiveFs;
}

export interface HistoryIndex {
  readonly db: IndexDatabase;
  readonly profilesDir: string;
  readonly profile: string;
  readonly file: string;
  readonly maxBytes: number;
}

export type IndexOpen =
  | { state: 'ready'; index: HistoryIndex; rebuilt: IndexRebuild | null }
  | { state: Exclude<IndexCoverage, 'ready' | 'index_full'> };

/** Codes that say the file itself is not a good index. Anything else is a passing fault. */
export function isCorruptIndexError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    typeof code === 'string' && (code === 'SQLITE_NOTADB' || code.startsWith('SQLITE_CORRUPT'))
  );
}

let reference: string | null = null;

/** The schema as SQLite records it, made once in memory to compare against. */
function referenceSchema(): string {
  if (reference === null) {
    const db = new Database(':memory:');
    try {
      for (const statement of SCHEMA) db.exec(statement);
      reference = schemaOf(db);
    } finally {
      db.close();
    }
  }
  return reference;
}

function schemaOf(db: IndexDatabase): string {
  const rows = db
    .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`)
    .all();
  return JSON.stringify(rows);
}

function pragmaNumber(db: IndexDatabase, name: string): number {
  return Number(db.pragma(name, { simple: true }));
}

/** Settings applied at every open. See the module comment. */
function configure(db: IndexDatabase, maxBytes: number): void {
  db.pragma('journal_mode = DELETE');
  db.pragma('synchronous = FULL');
  db.pragma('temp_store = MEMORY');
  db.pragma('mmap_size = 0');
  db.pragma(`cache_size = -${INDEX_CACHE_KIB}`);
  const page = pragmaNumber(db, 'page_size');
  db.pragma(`max_page_count = ${Math.max(1, Math.floor(maxBytes / page))}`);
}

type Checked = 'ok' | 'version';

/** The cheap check: application id, version and the exact schema. */
function check(db: IndexDatabase): Checked {
  if (pragmaNumber(db, 'application_id') !== INDEX_APPLICATION_ID) return 'version';
  if (pragmaNumber(db, 'user_version') !== INDEX_VERSION) return 'version';
  return schemaOf(db) === referenceSchema() ? 'ok' : 'version';
}

function closeQuietly(db: IndexDatabase | null): void {
  try {
    db?.close();
  } catch {
    // Closing a handle that failed to open: nothing to keep.
  }
}

/**
 * Opens the profile's index, making or rebuilding it when it is missing or
 * positively broken. Never throws for a fault of the file system or SQLite:
 * those are coverage states. Throws `history_path_unsafe` for a link in the
 * folders, as every history path does.
 */
export async function openIndex(
  input: IndexOpenInput,
  deps: IndexOpenDeps = {},
): Promise<IndexOpen> {
  const fs = deps.fs ?? nodeArchiveFs;
  const maxBytes = Math.min(input.maxBytes ?? INDEX_MAX_BYTES, INDEX_MAX_BYTES);
  const paths = historyPaths(input.profilesDir, input.profile);
  // The profile's own folder must exist already: it is never made here.
  try {
    const stats = await fs.lstat(join(input.profilesDir, input.profile));
    if (stats.isSymbolicLink() || !stats.isDirectory())
      throw new HistoryError('history_path_unsafe');
  } catch (error) {
    if (isHistoryError(error)) throw error;
    return errorCode(error) === 'ENOENT' ? { state: 'profile_missing' } : { state: 'unavailable' };
  }
  try {
    await ensureHistoryDir(paths, paths.index, fs);
  } catch (error) {
    if (isHistoryError(error) && error.code === 'history_import_storage_full')
      return { state: 'storage_low' };
    // `ensureHistoryDir` calls any failed level unsafe. Only a positive link
    // or non-folder is: a passing fault on a level is coverage (M8a review).
    if (
      isHistoryError(error) &&
      error.code === 'history_path_unsafe' &&
      (await probeHistoryDir(paths, paths.index, fs)) === 'unsafe'
    )
      throw error;
    return { state: 'unavailable' };
  }
  const file = join(paths.index, INDEX_FILE);
  let rebuild: IndexRebuild | null = null;
  try {
    const stats = await fs.lstat(file);
    if (stats.isSymbolicLink() || !stats.isFile()) return { state: 'unavailable' };
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') return { state: 'unavailable' };
    rebuild = 'missing';
  }
  const made = (db: IndexDatabase, rebuilt: IndexRebuild | null): IndexOpen => ({
    state: 'ready',
    index: { db, profilesDir: input.profilesDir, profile: input.profile, file, maxBytes },
    rebuilt,
  });
  if (rebuild === null) {
    let db: IndexDatabase | null = null;
    try {
      db = new Database(file, { fileMustExist: true });
      configure(db, maxBytes);
      if (check(db) === 'ok') {
        await removeStaleJournal(db, fs, `${file}-journal`);
        return made(db, null);
      }
      rebuild = 'version';
    } catch (error) {
      if (!isCorruptIndexError(error)) {
        closeQuietly(db);
        return { state: 'unavailable' };
      }
      rebuild = 'corrupt';
    }
    closeQuietly(db);
  }
  return create(fs, file, maxBytes, rebuild).then((db) =>
    db ? made(db, rebuild) : { state: 'unavailable' },
  );
}

/**
 * Removes a journal a killed worker left beside a good index. Taking the
 * exclusive lock first makes SQLite roll back a hot journal itself, and while
 * it is held no other connection is in a write transaction, so a journal still
 * there belongs to nobody: its header is zero, and SQLite would ignore it until
 * the next write. Any fault here is passing: the journal is kept and the index
 * still opens.
 */
async function removeStaleJournal(
  db: IndexDatabase,
  fs: ArchiveFs,
  journal: string,
): Promise<void> {
  try {
    await fs.lstat(journal);
  } catch {
    return;
  }
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch {
    return;
  }
  try {
    const stats = await fs.lstat(journal);
    if (stats.isFile() && !stats.isSymbolicLink()) await fs.unlink(journal);
  } catch {
    // Gone already, busy or refused: it stays until the next open or write.
  } finally {
    try {
      db.exec('COMMIT');
    } catch {
      // Nothing was written in this transaction: end it whichever way works.
      try {
        db.exec('ROLLBACK');
      } catch {
        // No transaction is left open.
      }
    }
  }
}

/**
 * Deletes a failed index and its journal, then makes a fresh one: the file is
 * created private first, and the schema and version are written in one
 * transaction, so a worker ended part way leaves version 0, which the next
 * open rebuilds again.
 *
 * A journal is removed even when the index itself is missing (M8a review): a
 * delete that removed the file but not its journal leaves a journal of the
 * old file. SQLite drops a hot journal beside an empty file, but if that
 * delete fails too it would later roll the old pages into the new file. A
 * journal that cannot be removed now makes the open `unavailable`, to be
 * tried again later.
 */
async function create(
  fs: ArchiveFs,
  file: string,
  maxBytes: number,
  reason: IndexRebuild,
): Promise<IndexDatabase | null> {
  try {
    for (const path of reason === 'missing' ? [`${file}-journal`] : [file, `${file}-journal`]) {
      try {
        await fs.unlink(path);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
    }
    const handle = await fs.open(
      file,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    await handle.close();
  } catch {
    return null;
  }
  let db: IndexDatabase | null = null;
  try {
    db = new Database(file, { fileMustExist: true });
    configure(db, maxBytes);
    const opened = db;
    opened.transaction(() => {
      for (const statement of SCHEMA) opened.exec(statement);
      opened.pragma(`application_id = ${INDEX_APPLICATION_ID}`);
      opened.pragma(`user_version = ${INDEX_VERSION}`);
    })();
    return opened;
  } catch {
    closeQuietly(db);
    return null;
  }
}

/** Closes the index. A close that fails leaves nothing more to do. */
export function closeIndex(index: HistoryIndex): void {
  closeQuietly(index.db);
}

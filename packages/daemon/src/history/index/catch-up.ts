/**
 * Catch-up of one history index source by one slice (memory and history M8a,
 * roadmap section 4.3, D5), in the history worker.
 *
 * One call does one bounded piece of work and says whether its source has
 * more, so the caller can stop between slices and other tasks can use the
 * worker in between:
 *
 * - A gone source has its rows deleted, `INDEX_DELETE_BATCH` at a time, and
 *   then itself. A source being reset has its rows deleted the same way
 *   before it is read again from the start.
 * - A chat is read forward from its indexed offset with the bounded line
 *   reader: at most `INDEX_SLICE_LINES` lines or `INDEX_SLICE_BYTES` bytes.
 *   When the file is shorter than that offset, or the hash of the 256 bytes
 *   before it changed, the source is reset. Each line is projected by its
 *   agent's hook and `text.ts` takes what is indexed.
 * - An archive chat is read through M6's reader by message number, at most
 *   `INDEX_SLICE_LINES` messages or `INDEX_SLICE_BYTES` of text. Its rows are
 *   addressed by number, never by byte offset: a re-render moves the bytes
 *   and keeps the text. A changed source digest resets it.
 *
 * Everything a slice found is written in one transaction, after the reading,
 * so a cancel (checked at every line and message) or a terminated worker
 * leaves no row of it. Before the write the storage guard of the import
 * probes the volume and stops above its floor (`storage_low`), and SQLite
 * stops at the index's size cap (`index_full`). Both are coverage states, and
 * the source keeps its place.
 *
 * A passing fault (a file that will not open now, a sharing violation, a
 * busy index) defers the source: nothing is deleted and nothing marked gone.
 * Replies hold counts, ids and fixed words only.
 */
import { loadChatTranscript } from '../../agents/chat-transcripts.js';
import { inspectStorage } from '../../storage/inspect.js';
import { isHistoryError } from '../errors.js';
import { nodeArchiveFs } from '../files.js';
import { StorageGuard } from '../import/storage.js';
import { readArchive } from './archive-slice.js';
import { readChat } from './chat-slice.js';
import { isCorruptIndexError, type HistoryIndex, type IndexDatabase } from './db.js';
import {
  INDEX_DELETE_BATCH,
  type CatchUpContext,
  type CatchUpDeps,
  type CatchUpInput,
  type CatchUpOutput,
  type Row,
  type SourceRow,
} from './slice.js';
import { discardIndex, holdIndex } from './hold.js';

class Coverage extends Error {
  constructor(readonly state: 'index_full' | 'storage_low' | 'unavailable') {
    super(state);
  }
}

function reply(
  state: CatchUpOutput['state'],
  source: number | null,
  outcome: CatchUpOutput['outcome'],
  rows = 0,
  more = false,
  waiting = 0,
): CatchUpOutput {
  return { state, source, outcome, rows, more, waiting };
}

export async function catchUp(
  input: CatchUpInput,
  context: CatchUpContext,
  partial: Partial<CatchUpDeps> = {},
): Promise<CatchUpOutput> {
  const deps: CatchUpDeps = {
    fs: nodeArchiveFs,
    probe: inspectStorage,
    platform: process.platform,
    hooks: loadChatTranscript,
    ...partial,
  };
  const opened = await holdIndex(
    { profilesDir: input.profilesDir, profile: input.profile },
    { fs: deps.fs },
  );
  if (opened.state !== 'ready') return reply(opened.state, null, 'none');
  const index = opened.index;
  try {
    return await work(index, input, context, deps);
  } catch (error) {
    if (error instanceof Coverage)
      return reply(error.state, input.source, 'none', 0, false, waiting(index.db));
    if (isCorruptIndexError(error)) {
      // SQLite proved the file broken: the next open makes a fresh one.
      await discardIndex(index, { fs: deps.fs });
      return reply('unavailable', input.source, 'none');
    }
    if (isHistoryError(error)) throw error;
    if (
      typeof (error as { code?: unknown } | null)?.code === 'string' &&
      String((error as { code: string }).code).startsWith('SQLITE_')
    ) {
      return reply('unavailable', input.source, 'none');
    }
    throw error;
  }
}

function waiting(db: IndexDatabase): number {
  return (db.prepare(`SELECT count(*) AS n FROM sources WHERE dirty = 1`).get() as { n: number }).n;
}

function pick(db: IndexDatabase, id: number | null): SourceRow | undefined {
  const columns = `id, kind, key, agent, ref, account, digest, indexed_digest, position, inside,
    prefix_hash, state`;
  if (id !== null)
    return db.prepare(`SELECT ${columns} FROM sources WHERE id = ?`).get(id) as
      SourceRow | undefined;
  return db
    .prepare(`SELECT ${columns} FROM sources WHERE dirty = 1 ORDER BY tries, id LIMIT 1`)
    .get() as SourceRow | undefined;
}

/** Deletes up to one batch of the source's rows. True when rows remain. */
function deleteBatch(db: IndexDatabase, source: number): boolean {
  const last = db
    .prepare(
      `SELECT max(id) AS id, count(*) AS n FROM
         (SELECT id FROM messages WHERE source = ? ORDER BY id LIMIT ?)`,
    )
    .get(source, INDEX_DELETE_BATCH) as { id: number | null; n: number };
  if (last.id === null) return false;
  db.transaction(() => {
    db.prepare(
      `DELETE FROM message_text WHERE rowid IN
         (SELECT id FROM messages WHERE source = ? AND id <= ?)`,
    ).run(source, last.id);
    db.prepare(`DELETE FROM messages WHERE source = ? AND id <= ?`).run(source, last.id);
  })();
  return db.prepare(`SELECT 1 FROM messages WHERE source = ? LIMIT 1`).get(source) !== undefined;
}

/**
 * SQLite's `SQLITE_FULL` is the index's size cap: the storage guard probed the
 * volume just before the write and found room above the floor, so a full
 * volume is reported as `storage_low` before SQLite sees it.
 */
function full(error: unknown): never {
  if ((error as { code?: unknown } | null)?.code === 'SQLITE_FULL')
    throw new Coverage('index_full');
  throw error;
}

async function work(
  index: HistoryIndex,
  input: CatchUpInput,
  context: CatchUpContext,
  deps: CatchUpDeps,
): Promise<CatchUpOutput> {
  const db = index.db;
  let source = pick(db, input.source);
  if (!source) return reply('ready', input.source, 'none', 0, false, waiting(db));
  const id = source.id;
  const mark = (fields: string) => db.prepare(`UPDATE sources SET ${fields} WHERE id = ?`).run(id);

  if (source.state === 'gone') {
    const more = deleteBatch(db, id);
    if (!more) db.prepare(`DELETE FROM sources WHERE id = ?`).run(id);
    return reply('ready', id, 'removed', 0, more, waiting(db));
  }
  let reset = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (source.state === 'reset') {
      reset = true;
      if (deleteBatch(db, id)) return reply('ready', id, 'reset', 0, true, waiting(db));
      mark(
        `state = 'live', position = 0, inside = NULL, prefix_hash = NULL, indexed_digest = NULL`,
      );
      source = pick(db, id)!;
    }
    const guard = new StorageGuard([index.file], deps.probe);
    try {
      await guard.start();
    } catch {
      throw new Coverage('storage_low');
    }
    const read =
      source.kind === 'chat'
        ? await readChat(index, source, context, deps)
        : await readArchive(index, source, context, deps);
    context.throwIfCancelled();
    if (read.kind === 'reset') {
      mark(`state = 'reset', dirty = 1`);
      source = pick(db, id)!;
      continue;
    }
    if (read.kind === 'missing') {
      mark(`dirty = 0, tries = 0`);
      return reply('ready', id, 'missing', 0, false, waiting(db));
    }
    if (read.kind === 'refused') {
      mark(`state = 'gone', dirty = 1`);
      return reply('ready', id, 'refused', 0, false, waiting(db));
    }
    if (read.kind === 'deferred') {
      mark(`tries = tries + 1`);
      return reply('ready', id, 'deferred', 0, false, waiting(db));
    }
    const textBytes = read.rows.reduce((sum, row) => sum + Buffer.byteLength(row.text), 0);
    guard.add(textBytes * 3 + read.rows.length * 128);
    try {
      await guard.boundary();
    } catch {
      throw new Coverage('storage_low');
    }
    try {
      write(db, id, read.rows, { ...read.update, dirty: read.more ? 1 : 0 });
    } catch (error) {
      full(error);
    }
    return reply(
      'ready',
      id,
      reset ? 'reset' : 'indexed',
      read.rows.length,
      read.more,
      waiting(db),
    );
  }
  return reply('ready', id, 'deferred', 0, false, waiting(db));
}

function write(
  db: IndexDatabase,
  source: number,
  rows: readonly Row[],
  update: Record<string, number | string | null>,
): void {
  const insert = db.prepare(
    `INSERT INTO messages (source, offset, length, number, record_uuid, role, at)
     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  );
  const text = db.prepare(`INSERT INTO message_text (rowid, text) VALUES (?, ?)`);
  const fields = Object.keys(update);
  const set = db.prepare(
    `UPDATE sources SET ${fields.map((field) => `${field} = ?`).join(', ')}, tries = 0 WHERE id = ?`,
  );
  db.transaction(() => {
    for (const row of rows) {
      const made = insert.get(
        source,
        row.offset,
        row.length,
        row.number,
        row.uuid,
        row.role,
        row.at,
      ) as { id: number };
      text.run(made.id, row.text);
    }
    set.run(...fields.map((field) => update[field]!), source);
  })();
}

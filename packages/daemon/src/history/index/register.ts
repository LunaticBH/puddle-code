/**
 * Recording the history index's sources (memory and history M8a), in the
 * worker, one transaction per page.
 *
 * A chat source is keyed by its catalogue id. A new one, or one whose updated
 * time moved, waits for catch-up. So does one set aside after repeated
 * passing faults (`INDEX_DEFER_TRIES`): each page that names it gives it one
 * more try, and nothing else retries it. One not named by a whole pass over the
 * catalogue (`sweep`) is gone: its rows are deleted by later catch-up calls,
 * a bounded batch at a time.
 *
 * An archive source is keyed by its chat's uuid and taken from the list's
 * reconciled view (`archive/view.ts`), never from the manifest file directly,
 * so a chat on disk and listed is always a source and one whose file is gone
 * never is. Its source digest decides whether its text is indexed again: a
 * chat a re-import replaced or superseded is, one only re-rendered is not.
 * Its title (the list's cut title) and updated time follow without a reindex.
 */
import type { ManifestEntry } from '../archive/manifest.js';
import { cutTitle } from '../archive/title.js';
import {
  INDEX_ARCHIVE_PAGE,
  INDEX_TITLE_CHARS,
  type IndexAccount,
  type IndexChatSource,
} from '../worker/tasks/index-contracts.js';
import type { IndexDatabase } from './db.js';
import { INDEX_DEFER_TRIES } from './slice.js';

interface SourceRow {
  id: number;
  agent: string | null;
  ref: string | null;
  title: string | null;
  updated: string | null;
  digest: string | null;
  state: 'live' | 'reset' | 'gone';
}

const ACCOUNTS_KEY = 'accounts';

/** The accounts a page named last, the folders a transcript is looked for in. */
export function recordedAccounts(db: IndexDatabase): IndexAccount[] {
  const row = db.prepare(`SELECT value FROM meta WHERE key = ?`).get(ACCOUNTS_KEY) as
    { value: string } | undefined;
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return Array.isArray(parsed) ? (parsed as IndexAccount[]) : [];
  } catch {
    return [];
  }
}

export interface ChatSourcesPage {
  sweep: number;
  accounts: IndexAccount[];
  sources: IndexChatSource[];
  last: boolean;
  /** The daemon run's token: see `indexChatSourcesContract`. */
  recheck?: string;
}

const CHECKED_KEY = 'checked';

export function recordChatSources(
  db: IndexDatabase,
  page: ChatSourcesPage,
): { added: number; changed: number; removed: number } {
  const find = db.prepare(
    `SELECT id, agent, ref, title, updated, digest, state FROM sources WHERE kind = 'chat' AND key = ?`,
  );
  const insert = db.prepare(
    `INSERT INTO sources (kind, key, agent, ref, account, title, updated, seen)
     VALUES ('chat', ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE sources SET agent = ?, ref = ?, account = ?, title = ?, updated = ?, seen = ?,
       dirty = CASE WHEN ? OR tries >= ${INDEX_DEFER_TRIES} THEN 1 ELSE dirty END,
       state = CASE WHEN ? THEN 'reset' ELSE state END
     WHERE id = ?`,
  );
  return db.transaction(() => {
    const setMeta = db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`);
    setMeta.run(ACCOUNTS_KEY, JSON.stringify(page.accounts));
    // The first pass of a daemon run checks every source it names once (D5):
    // a transcript may have grown while no daemon watched it. The token is
    // kept on the pass's last page, so later passes of the run check only
    // what moved, and a pass cut short by its window checks again next time.
    const checked = db.prepare(`SELECT value FROM meta WHERE key = ?`).get(CHECKED_KEY) as
      { value: string } | undefined;
    const recheck = page.recheck !== undefined && checked?.value !== page.recheck;
    if (recheck && page.last) setMeta.run(CHECKED_KEY, page.recheck!);
    let added = 0;
    let changed = 0;
    for (const source of page.sources) {
      const key = String(source.id);
      const title = source.title?.slice(0, INDEX_TITLE_CHARS) ?? null;
      const row = find.get(key) as SourceRow | undefined;
      if (!row) {
        insert.run(
          key,
          source.agent,
          source.ref,
          source.account,
          title,
          source.updated,
          page.sweep,
        );
        added += 1;
        continue;
      }
      // Another conversation under the same id, or a gone one back: start again.
      const restart = row.agent !== source.agent || row.ref !== source.ref || row.state === 'gone';
      const moved = row.updated !== source.updated;
      if (restart || moved || row.title !== title) changed += 1;
      update.run(
        source.agent,
        source.ref,
        source.account,
        title,
        source.updated,
        page.sweep,
        restart || moved || recheck ? 1 : 0,
        restart ? 1 : 0,
        row.id,
      );
    }
    const removed = page.last
      ? db
          .prepare(
            `UPDATE sources SET state = 'gone', dirty = 1
             WHERE kind = 'chat' AND seen != ? AND state != 'gone'`,
          )
          .run(page.sweep).changes
      : 0;
    return { added, changed, removed };
  })();
}

/** Archive chats after `after` in uuid order: one page of the view. */
export function archivePage(
  entries: readonly ManifestEntry[],
  after: string | null,
): { page: ManifestEntry[]; next: string | null } {
  const sorted = [...entries].sort((a, b) => (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0));
  const from = after === null ? 0 : sorted.findIndex((entry) => entry.uuid > after);
  const start = from === -1 ? sorted.length : from;
  const page = sorted.slice(start, start + INDEX_ARCHIVE_PAGE);
  const next = start + page.length < sorted.length ? page.at(-1)!.uuid : null;
  return { page, next };
}

export function recordArchiveSources(
  db: IndexDatabase,
  page: readonly ManifestEntry[],
  /** Every uuid of the view, given on its last page, to find the gone. */
  all: ReadonlySet<string> | null,
): { added: number; changed: number; reindex: number; removed: number } {
  const find = db.prepare(
    `SELECT id, agent, ref, title, updated, digest, state FROM sources WHERE kind = 'archive' AND key = ?`,
  );
  const insert = db.prepare(
    `INSERT INTO sources (kind, key, title, updated, digest) VALUES ('archive', ?, ?, ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE sources SET title = ?, updated = ?, digest = ?,
       dirty = CASE WHEN ? OR tries >= ${INDEX_DEFER_TRIES} THEN 1 ELSE dirty END,
       state = CASE WHEN ? THEN 'reset' ELSE state END
     WHERE id = ?`,
  );
  return db.transaction(() => {
    let added = 0;
    let changed = 0;
    let reindex = 0;
    for (const entry of page) {
      const title = cutTitle(entry.title).title;
      const row = find.get(entry.uuid) as SourceRow | undefined;
      if (!row) {
        insert.run(entry.uuid, title, entry.updated, entry.source_digest);
        added += 1;
        continue;
      }
      const back = row.state === 'gone';
      const digest = row.digest !== entry.source_digest;
      if (digest || back) reindex += 1;
      else if (row.title !== title || row.updated !== entry.updated) changed += 1;
      update.run(
        title,
        entry.updated,
        entry.source_digest,
        digest || back ? 1 : 0,
        back ? 1 : 0,
        row.id,
      );
    }
    let removed = 0;
    if (all !== null) {
      const live = db
        .prepare(`SELECT id, key FROM sources WHERE kind = 'archive' AND state != 'gone'`)
        .all() as Array<{ id: number; key: string }>;
      const gone = db.prepare(`UPDATE sources SET state = 'gone', dirty = 1 WHERE id = ?`);
      for (const row of live) {
        if (all.has(row.key)) continue;
        gone.run(row.id);
        removed += 1;
      }
    }
    return { added, changed, reindex, removed };
  })();
}

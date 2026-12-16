/**
 * The archive's chat list (memory and history M6), run in the history worker:
 * the manifest can hold tens of megabytes, so it is never read or parsed on
 * the daemon's thread, and the reply is one bounded page.
 *
 * - Newest first: `updated`, then `created`, both descending with a missing
 *   date last, then the uuid ascending, so the order is total and a cursor
 *   (the last chat's sort key) pages without repeats or gaps.
 * - `q` is matched as a case-insensitive substring of the title, as plain
 *   text, here on the server: a paged list cannot be filtered in a browser.
 * - Superseded copies are not chats. Each chat says how many it has.
 * - A missing manifest is rebuilt from front matter (M4's `rebuildManifest`)
 *   and written. A corrupt one is kept beside and rebuilt, and a newer one is
 *   refused, as M4's `loadManifest` does. The reply says what was lost.
 * - A readable manifest is reconciled with the chat files on disk
 *   (`reconcile.ts`, X1): from the same listing of `conversations/`, a chat
 *   file it lacks is adopted, an entry whose file is gone is dropped, and the
 *   chats an ended import changed are read again. When that changes the
 *   manifest it is written, and the reply says so. A write that stays busy
 *   still answers the reconciled chats, uncached, and the next list writes.
 * - The parsed, sorted manifest and the superseded counts are kept for the
 *   next request, keyed by the manifest's and the conversations folder's
 *   size, change time and identity, so a filter typed letter by letter does
 *   not parse the manifest again. The cache lives in the worker's module, so
 *   it goes when the worker ends after its idle period.
 */
import {
  HISTORY_ARCHIVE_LIMITS,
  type HistoryArchiveChat,
  type HistoryArchiveListResponse,
} from '@puddle/shared';
import { join } from 'node:path';
import { HistoryError } from '../errors.js';
import { nodeArchiveFs, realRenameRetry, type ArchiveFs, type RenameRetry } from '../files.js';
import { historyDirExists, historyPaths } from '../paths.js';
import { listCache, setListCache, type ListCache } from './list-cache.js';
import { clearPending } from './pending.js';
import { reconcileEntries, scanConversations } from './reconcile.js';
import { cutTitle } from './title.js';
import {
  loadManifest,
  MANIFEST_FILE,
  readManifest,
  writeManifest,
  type ManifestEntry,
} from './manifest.js';

export interface ListArchiveInput {
  profilesDir: string;
  profile: string;
  now: number;
  cursor: string | null;
  q: string | null;
  limit: number;
}

export interface ListArchiveDeps {
  fs?: ArchiveFs;
  retry?: RenameRetry;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type SortKey = [string | null, string | null, string];

function keyOf(entry: ManifestEntry): SortKey {
  return [entry.updated, entry.created, entry.uuid];
}

/** Descending, a missing date last. */
function dateOrder(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? 1 : -1;
}

export function compareKeys(a: SortKey, b: SortKey): number {
  return dateOrder(a[0], b[0]) || dateOrder(a[1], b[1]) || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
}

export function encodeCursor(key: SortKey): string {
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): SortKey {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new HistoryError('history_range_invalid');
  }
  const date = (v: unknown) => v === null || (typeof v === 'string' && v.length <= 64);
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !date(value[0]) ||
    !date(value[1]) ||
    typeof value[2] !== 'string' ||
    !UUID.test(value[2])
  )
    throw new HistoryError('history_range_invalid');
  return value as SortKey;
}

function chatOf(entry: ManifestEntry, superseded: number): HistoryArchiveChat {
  const title = cutTitle(entry.title);
  const cut = entry.continued.length > HISTORY_ARCHIVE_LIMITS.continued;
  return {
    uuid: entry.uuid,
    title: title.title,
    title_cut: title.cut || entry.title_cut === true,
    created: entry.created,
    updated: entry.updated,
    messages: entry.messages,
    artifacts: entry.artifacts,
    account: entry.account,
    continued: entry.continued.slice(0, HISTORY_ARCHIVE_LIMITS.continued),
    continued_cut: cut,
    superseded,
  };
}

/** A path's size, change time and identity, or null when it is not there. */
async function stamp(fs: ArchiveFs, path: string): Promise<string | null> {
  try {
    const stats = await fs.lstat(path);
    return `${stats.size}:${stats.mtimeMs}:${stats.dev}:${stats.ino}`;
  } catch {
    return null;
  }
}

export async function listArchive(
  input: ListArchiveInput,
  deps: ListArchiveDeps = {},
): Promise<HistoryArchiveListResponse> {
  const fs = deps.fs ?? nodeArchiveFs;
  const paths = historyPaths(input.profilesDir, input.profile);
  const empty: HistoryArchiveListResponse = {
    chats: [],
    total: 0,
    matched: 0,
    next: null,
    rebuilt: null,
  };
  // Every level is checked, and a missing archive is simply empty: nothing is created.
  if (!(await historyDirExists(paths, paths.claudeApp, fs))) return empty;
  const manifestPath = join(paths.claudeApp, MANIFEST_FILE);
  const conversations = (await historyDirExists(paths, paths.conversations, fs))
    ? paths.conversations
    : null;
  // Taken before the reads, so a change during them makes the next key differ.
  const manifestStamp = await stamp(fs, manifestPath);
  const key = `${manifestPath}|${manifestStamp}|${conversations ? await stamp(fs, conversations) : '-'}`;
  let listed: ListCache;
  let rebuilt: HistoryArchiveListResponse['rebuilt'] = null;
  const cache = listCache();
  if (manifestStamp !== null && cache?.key === key) {
    listed = cache;
  } else {
    const read = await readManifest(fs, manifestPath);
    if (read.state === 'newer') throw new HistoryError('history_archive_newer');
    if (read.state === 'missing' && conversations === null) return empty;
    const scan = await scanConversations(fs, conversations);
    let entries: Map<string, ManifestEntry>;
    let write = false;
    let pending: boolean;
    if (read.state === 'ok') {
      entries = read.entries;
      const reconciled = await reconcileEntries(fs, paths, entries, scan);
      write = reconciled.changed;
      pending = reconciled.pending;
      if (reconciled.rebuilt) rebuilt = { reason: 'reconciled', ...reconciled.rebuilt };
    } else {
      const loaded = await loadManifest(
        fs,
        paths.claudeApp,
        paths.conversations,
        input.now,
        undefined,
        read,
      );
      entries = loaded.entries;
      pending = true;
      if (loaded.rebuilt) {
        write = true;
        rebuilt = {
          reason: loaded.rebuilt.reason,
          lost: ['account_ids', 'continued_projects'],
          unreadable: loaded.rebuilt.unreadable,
          omitted: loaded.rebuilt.omitted,
        };
      }
    }
    let recorded = true;
    if (write) {
      const written = await writeManifest(
        fs,
        paths.claudeApp,
        entries,
        deps.retry ?? realRenameRetry(),
      );
      if (written === 'busy') {
        // A rebuild has nothing readable to serve until it is written.
        if (read.state !== 'ok') throw new HistoryError('history_busy');
        // A reconcile still answers from what it read. Nothing is cleared
        // or cached, so the next list reconciles and writes again (X1 review).
        recorded = false;
      }
    }
    // The manifest now records every chat the pending file names.
    if (pending && recorded) await clearPending(fs, paths.claudeApp, input.now);
    const sorted = [...entries.values()].sort((a, b) => compareKeys(keyOf(a), keyOf(b)));
    listed = {
      key,
      entries: sorted,
      titles: sorted.map((entry) => entry.title.toLowerCase()),
      superseded: scan.superseded,
    };
    // A manifest just written has a new stamp, so it is not the key: the next request reads it.
    setListCache(write ? null : listed);
  }
  const needle = input.q?.toLowerCase() ?? null;
  const after = input.cursor === null ? null : decodeCursor(input.cursor);
  const matched =
    needle === null
      ? listed.entries
      : listed.entries.filter((_, index) => listed.titles[index]!.includes(needle));
  const start =
    after === null ? 0 : matched.findIndex((entry) => compareKeys(keyOf(entry), after) > 0);
  const from = start === -1 ? matched.length : start;
  const page = matched.slice(from, from + input.limit);
  const more = from + page.length < matched.length;
  return {
    chats: page.map((entry) => chatOf(entry, listed.superseded.get(entry.uuid) ?? 0)),
    total: listed.entries.length,
    matched: matched.length,
    next: more && page.length > 0 ? encodeCursor(keyOf(page.at(-1)!)) : null,
    rebuilt,
  };
}

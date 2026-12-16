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
 */
import {
  HISTORY_ARCHIVE_LIMITS,
  type HistoryArchiveChat,
  type HistoryArchiveListResponse,
} from '@puddle/shared';
import { join } from 'node:path';
import { HistoryError } from '../errors.js';
import {
  listDir,
  nodeArchiveFs,
  realRenameRetry,
  type ArchiveFs,
  type RenameRetry,
} from '../files.js';
import { historyDirExists, historyPaths } from '../paths.js';
import { cutTitle } from './header.js';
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

const SUPERSEDED =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.superseded-\d{8}-[1-9]\d*\.md$/;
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
  return {
    uuid: entry.uuid,
    title: title.title,
    title_cut: title.cut,
    created: entry.created,
    updated: entry.updated,
    messages: entry.messages,
    artifacts: entry.artifacts,
    account: entry.account,
    continued: entry.continued.slice(0, HISTORY_ARCHIVE_LIMITS.continued),
    superseded,
  };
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
  const read = await readManifest(fs, manifestPath);
  if (read.state === 'newer') throw new HistoryError('history_archive_newer');
  const conversations = (await historyDirExists(paths, paths.conversations, fs))
    ? paths.conversations
    : null;
  if (read.state === 'missing' && conversations === null) return empty;
  const loaded =
    read.state === 'ok'
      ? { entries: read.entries, rebuilt: null }
      : await loadManifest(fs, paths.claudeApp, paths.conversations, input.now, undefined, read);
  if (loaded.rebuilt) {
    const written = await writeManifest(
      fs,
      paths.claudeApp,
      loaded.entries,
      deps.retry ?? realRenameRetry(),
    );
    if (written === 'busy') throw new HistoryError('history_busy');
  }
  const superseded = new Map<string, number>();
  if (conversations !== null) {
    for (const name of await listDir(fs, conversations)) {
      const match = SUPERSEDED.exec(name);
      if (match) superseded.set(match[1]!, (superseded.get(match[1]!) ?? 0) + 1);
    }
  }
  const needle = input.q?.toLowerCase() ?? null;
  const after = input.cursor === null ? null : decodeCursor(input.cursor);
  const matched: ManifestEntry[] = [];
  for (const entry of loaded.entries.values()) {
    if (needle !== null && !entry.title.toLowerCase().includes(needle)) continue;
    matched.push(entry);
  }
  matched.sort((a, b) => compareKeys(keyOf(a), keyOf(b)));
  const start =
    after === null ? 0 : matched.findIndex((entry) => compareKeys(keyOf(entry), after) > 0);
  const from = start === -1 ? matched.length : start;
  const page = matched.slice(from, from + input.limit);
  const more = from + page.length < matched.length;
  return {
    chats: page.map((entry) => chatOf(entry, superseded.get(entry.uuid) ?? 0)),
    total: loaded.entries.size,
    matched: matched.length,
    next: more && page.length > 0 ? encodeCursor(keyOf(page.at(-1)!)) : null,
    rebuilt: loaded.rebuilt
      ? {
          reason: loaded.rebuilt.reason,
          lost: ['account_ids', 'continued_projects'],
          unreadable: loaded.rebuilt.unreadable,
          omitted: loaded.rebuilt.omitted,
        }
      : null,
  };
}

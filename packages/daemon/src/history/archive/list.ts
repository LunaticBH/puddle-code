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
 *
 * The reading, reconciling and caching live in `view.ts`, which the history
 * index reads its archive sources from too (M8a), so both see the same chats.
 */
import {
  HISTORY_ARCHIVE_LIMITS,
  type HistoryArchiveChat,
  type HistoryArchiveListResponse,
} from '@puddle/shared';
import { HistoryError } from '../errors.js';
import type { ArchiveFs, RenameRetry } from '../files.js';
import type { ManifestEntry } from './manifest.js';
import { cutTitle } from './title.js';
import { archiveView, compareKeys, keyOf } from './view.js';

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

export async function listArchive(
  input: ListArchiveInput,
  deps: ListArchiveDeps = {},
): Promise<HistoryArchiveListResponse> {
  const empty: HistoryArchiveListResponse = {
    chats: [],
    total: 0,
    matched: 0,
    next: null,
    rebuilt: null,
  };
  const view = await archiveView(
    { profilesDir: input.profilesDir, profile: input.profile, now: input.now },
    deps,
  );
  if (view === null) return empty;
  const { listed, rebuilt } = view;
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

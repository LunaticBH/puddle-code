/**
 * The manifest brought back in line with the chat files on disk, in the
 * history worker (memory and history X1, F8). The list does this on every
 * read that does not come from its cache, from the one listing of
 * `conversations/` it already takes for the superseded counts:
 *
 * - the chats `manifest.pending` names are read again (`pending.ts`), so a
 *   chat an ended import changed shows what its file now says,
 * - an entry whose chat file is gone is dropped,
 * - a chat file the manifest lacks is adopted from its front matter (8 KiB),
 *   up to the archive's cap, and one whose front matter does not read is
 *   counted and left on disk.
 *
 * The caller writes the manifest when anything changed, and its reply says
 * so through `rebuilt`, reason `reconciled`, with what the manifest alone
 * held and could not come back: account ids of adopted chats, and continued
 * projects of dropped ones.
 */
import { join } from 'node:path';
import { listDir, type ArchiveFs } from '../files.js';
import type { HistoryPaths } from '../paths.js';
import { readFrontMatter } from './front-matter.js';
import { ARCHIVE_CHATS, CHAT_FILE, entryFromFrontMatter, type ManifestEntry } from './manifest.js';
import { applyPending, readPending } from './pending.js';

/** `<uuid>.superseded-<yyyymmdd>-<n>.md`, counted per chat. */
const SUPERSEDED =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.superseded-\d{8}-[1-9]\d*\.md$/;

export interface ConversationsScan {
  /** Superseded copies per chat uuid. */
  superseded: Map<string, number>;
  /** Chat files by uuid. */
  chats: Set<string>;
}

/** One listing of `conversations/`, or nothing when the folder is not there. */
export async function scanConversations(
  fs: ArchiveFs,
  dir: string | null,
): Promise<ConversationsScan> {
  const scan: ConversationsScan = { superseded: new Map(), chats: new Set() };
  if (dir === null) return scan;
  for (const name of await listDir(fs, dir)) {
    const chat = CHAT_FILE.exec(name);
    if (chat) {
      scan.chats.add(chat[1]!);
      continue;
    }
    const kept = SUPERSEDED.exec(name);
    if (kept) scan.superseded.set(kept[1]!, (scan.superseded.get(kept[1]!) ?? 0) + 1);
  }
  return scan;
}

export type ReconcileLost = 'account_ids' | 'continued_projects';

export interface Reconciled {
  /** Whether `entries` changed, so the manifest is written. */
  changed: boolean;
  /** Whether a pending file was there, to remove once the manifest records it. */
  pending: boolean;
  /** What the reply says, null when the manifest already matched the folder. */
  rebuilt: null | { lost: ReconcileLost[]; unreadable: number; omitted: number };
}

/** Brings `entries` in line with `scan`, in place. */
export async function reconcileEntries(
  fs: ArchiveFs,
  paths: HistoryPaths,
  entries: Map<string, ManifestEntry>,
  scan: ConversationsScan,
  limit = ARCHIVE_CHATS,
): Promise<Reconciled> {
  const pending = await readPending(fs, paths.claudeApp);
  const applied = await applyPending(fs, paths.conversations, entries, pending);
  let unreadable = applied.unreadable;
  let omitted = 0;
  let lostAccounts = applied.lostAccountIds;
  let lostContinued = false;
  let dropped = 0;
  for (const [uuid, entry] of entries) {
    if (scan.chats.has(uuid)) continue;
    entries.delete(uuid);
    dropped++;
    if (entry.continued.length > 0) lostContinued = true;
  }
  let adopted = 0;
  for (const uuid of scan.chats) {
    if (entries.has(uuid)) continue;
    const read = await readFrontMatter(fs, join(paths.conversations, `${uuid}.md`));
    if (read.state === 'missing') continue;
    if (read.state !== 'ok' || (read.fields.uuid ?? uuid).toLowerCase() !== uuid) {
      unreadable++;
      continue;
    }
    if (entries.size >= limit) {
      omitted++;
      continue;
    }
    const entry = entryFromFrontMatter(uuid, read.fields);
    if (entry.account !== null) lostAccounts = true;
    entries.set(uuid, entry);
    adopted++;
  }
  const changed = applied.changed || dropped > 0 || adopted > 0;
  const lost: ReconcileLost[] = [];
  if (lostAccounts) lost.push('account_ids');
  if (lostContinued) lost.push('continued_projects');
  return {
    changed,
    pending: pending.state !== 'none',
    rebuilt: changed || unreadable > 0 || omitted > 0 ? { lost, unreadable, omitted } : null,
  };
}

/**
 * The archive's reconciled view (memory and history M6 and X1), shared by the
 * chat list and the history index's archive sources (M8a), so both see the
 * same chats: the manifest read, reconciled with the chat files on disk, or
 * rebuilt from front matter when it is missing or corrupt, and written back
 * when that changed it. A newer manifest is refused. The parsed, sorted view
 * is kept in the worker's list cache, keyed by the manifest's and the
 * conversations folder's size, change time and identity.
 *
 * What a rebuild or reconcile lost is said to the owner once, by the list.
 * A view taken for the history index (`keep`) first records that notice in
 * `manifest.rebuilt` (`rebuilt-notice.ts`), and leaves the manifest as it
 * found it when it cannot. The list's view says the kept notice and removes
 * it (M8a review).
 *
 * Free of the protocol package's values, as the list's outline check is, so
 * the worker never loads its schemas for this.
 */
import type { HistoryArchiveListResponse } from '@puddle/shared';
import { join } from 'node:path';
import { HistoryError } from '../errors.js';
import { nodeArchiveFs, realRenameRetry, type ArchiveFs, type RenameRetry } from '../files.js';
import { historyDirExists, historyPaths } from '../paths.js';
import { listCache, setListCache, type ListCache } from './list-cache.js';
import {
  loadManifest,
  MANIFEST_FILE,
  readManifest,
  writeManifest,
  type ManifestEntry,
} from './manifest.js';
import { clearPending } from './pending.js';
import { keepNotice, mergeNotices, takeNotice } from './rebuilt-notice.js';
import { reconcileEntries, scanConversations } from './reconcile.js';

export interface ArchiveViewInput {
  profilesDir: string;
  profile: string;
  now: number;
  /**
   * The view is not for the owner's list: a notice of a rebuild or reconcile
   * is kept for the next list instead of returned.
   */
  keep?: boolean;
}

export interface ArchiveViewDeps {
  fs?: ArchiveFs;
  retry?: RenameRetry;
}

/** What a list reply says was lost or rebuilt. */
export type ArchiveViewRebuilt = HistoryArchiveListResponse['rebuilt'];

export interface ArchiveView {
  listed: ListCache;
  rebuilt: ArchiveViewRebuilt;
}

type SortKey = [string | null, string | null, string];

export function keyOf(entry: ManifestEntry): SortKey {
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

/** A path's size, change time and identity, or null when it is not there. */
async function stamp(fs: ArchiveFs, path: string): Promise<string | null> {
  try {
    const stats = await fs.lstat(path);
    return `${stats.size}:${stats.mtimeMs}:${stats.dev}:${stats.ino}`;
  } catch {
    return null;
  }
}

/** The reconciled view, or null when the profile has no archive. Creates nothing else. */
export async function archiveView(
  input: ArchiveViewInput,
  deps: ArchiveViewDeps = {},
): Promise<ArchiveView | null> {
  const view = await reconciledView(input, deps);
  if (view === null || input.keep) return view;
  // The owner's list: say what an earlier index pass kept, once.
  const paths = historyPaths(input.profilesDir, input.profile);
  const kept = await takeNotice(deps.fs ?? nodeArchiveFs, paths.claudeApp);
  return { listed: view.listed, rebuilt: mergeNotices(kept, view.rebuilt) };
}

async function reconciledView(
  input: ArchiveViewInput,
  deps: ArchiveViewDeps,
): Promise<ArchiveView | null> {
  const fs = deps.fs ?? nodeArchiveFs;
  const retry = deps.retry ?? realRenameRetry();
  const paths = historyPaths(input.profilesDir, input.profile);
  // Every level is checked, and a missing archive is simply empty: nothing is created.
  if (!(await historyDirExists(paths, paths.claudeApp, fs))) return null;
  const manifestPath = join(paths.claudeApp, MANIFEST_FILE);
  const conversations = (await historyDirExists(paths, paths.conversations, fs))
    ? paths.conversations
    : null;
  // Taken before the reads, so a change during them makes the next key differ.
  const manifestStamp = await stamp(fs, manifestPath);
  const key = `${manifestPath}|${manifestStamp}|${conversations ? await stamp(fs, conversations) : '-'}`;
  const cache = listCache();
  if (manifestStamp !== null && cache?.key === key) return { listed: cache, rebuilt: null };
  let rebuilt: ArchiveViewRebuilt = null;
  const read = await readManifest(fs, manifestPath);
  if (read.state === 'newer') throw new HistoryError('history_archive_newer');
  if (read.state === 'missing' && conversations === null) return null;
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
  // A view for the index keeps its notice before anything is written or
  // cached. When it cannot, nothing is: the list does it again and says so.
  let kept = true;
  if (input.keep && rebuilt !== null) kept = await keepNotice(fs, paths.claudeApp, rebuilt, retry);
  if (!kept) write = false;
  let recorded = kept;
  if (write) {
    const written = await writeManifest(fs, paths.claudeApp, entries, retry);
    if (written === 'busy') {
      // A rebuild has nothing readable to serve until it is written.
      if (read.state !== 'ok') throw new HistoryError('history_busy');
      // A reconcile still answers from what it read. Nothing is cleared
      // or cached, so the next read reconciles and writes again (X1 review).
      recorded = false;
    }
  }
  // The manifest now records every chat the pending file names.
  if (pending && recorded) await clearPending(fs, paths.claudeApp, input.now);
  const sorted = [...entries.values()].sort((a, b) => compareKeys(keyOf(a), keyOf(b)));
  const listed: ListCache = {
    key,
    entries: sorted,
    titles: sorted.map((entry) => entry.title.toLowerCase()),
    superseded: scan.superseded,
  };
  // A manifest just written has a new stamp, so it is not the key: the next request reads it.
  setListCache(write || !kept ? null : listed);
  return { listed, rebuilt: input.keep ? null : rebuilt };
}

/**
 * The archive's reconciled view (memory and history M6 and X1), shared by the
 * chat list and the history index's archive sources (M8a), so both see the
 * same chats: the manifest read, reconciled with the chat files on disk, or
 * rebuilt from front matter when it is missing or corrupt, and written back
 * when that changed it. A newer manifest is refused. The parsed, sorted view
 * is kept in the worker's list cache, keyed by the manifest's and the
 * conversations folder's size, change time and identity.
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
import { reconcileEntries, scanConversations } from './reconcile.js';

export interface ArchiveViewInput {
  profilesDir: string;
  profile: string;
  now: number;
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
  const fs = deps.fs ?? nodeArchiveFs;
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
  setListCache(write ? null : listed);
  return { listed, rebuilt };
}

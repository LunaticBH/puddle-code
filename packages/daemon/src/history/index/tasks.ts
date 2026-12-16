/**
 * The source pages of the history index's worker tasks (memory and history
 * M8a): open the index, record the page in one transaction, and answer with
 * counts. A fault of SQLite or the file system is a coverage state, never an
 * error that quotes data.
 */
import { archiveView } from '../archive/view.js';
import { isHistoryError } from '../errors.js';
import type { z } from 'zod';
import type {
  indexArchiveSourcesContract,
  indexChatSourcesContract,
} from '../worker/tasks/index-contracts.js';
import { isCorruptIndexError, type HistoryIndex } from './db.js';
import { archivePage, recordArchiveSources, recordChatSources } from './register.js';
import { discardIndex, holdIndex } from './hold.js';

type ChatInput = z.infer<typeof indexChatSourcesContract.input>;
type ChatOutput = z.infer<typeof indexChatSourcesContract.output>;
type ArchiveInput = z.infer<typeof indexArchiveSourcesContract.input>;
type ArchiveOutput = z.infer<typeof indexArchiveSourcesContract.output>;

/** Runs `work` on the open index, mapping SQLite's faults to coverage states. */
async function withIndex<T extends { state: string }>(
  input: { profilesDir: string; profile: string },
  empty: (state: 'profile_missing' | 'unavailable' | 'storage_low' | 'index_full') => T,
  work: (index: HistoryIndex) => Promise<T> | T,
): Promise<T> {
  const opened = await holdIndex({ profilesDir: input.profilesDir, profile: input.profile });
  if (opened.state !== 'ready') return empty(opened.state);
  try {
    return await work(opened.index);
  } catch (error) {
    if (isHistoryError(error)) throw error;
    const code = (error as { code?: unknown } | null)?.code;
    if (isCorruptIndexError(error)) {
      await discardIndex(opened.index);
      return empty('unavailable');
    }
    if (code === 'SQLITE_FULL') return empty('index_full');
    if (typeof code === 'string' && code.startsWith('SQLITE_')) return empty('unavailable');
    throw error;
  }
}

export function recordChatSourcesTask(input: ChatInput): Promise<ChatOutput> {
  return withIndex<ChatOutput>(
    input,
    (state) => ({ state, added: 0, changed: 0, removed: 0 }),
    (index) => ({ state: 'ready' as const, ...recordChatSources(index.db, input) }),
  );
}

export function recordArchiveSourcesTask(input: ArchiveInput): Promise<ArchiveOutput> {
  const empty = (state: ArchiveOutput['state']): ArchiveOutput => ({
    state,
    added: 0,
    changed: 0,
    reindex: 0,
    removed: 0,
    next: null,
  });
  return withIndex<ArchiveOutput>(input, empty, async (index) => {
    // `keep`: a rebuild or reconcile this pass does is said by the owner's
    // next list, never used up here (M8a review).
    const view = await archiveView({
      profilesDir: input.profilesDir,
      profile: input.profile,
      now: input.now,
      keep: true,
    });
    const entries = view?.listed.entries ?? [];
    const { page, next } = archivePage(entries, input.after);
    const all = next === null ? new Set(entries.map((entry) => entry.uuid)) : null;
    return { state: 'ready' as const, ...recordArchiveSources(index.db, page, all), next };
  });
}

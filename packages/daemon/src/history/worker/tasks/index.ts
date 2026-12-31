/**
 * Every task the history worker runs (memory and history M3, M4, M6, M8a, M9a and M9b). A new task is
 * added here and its contract to `contracts.ts`; the host never changes.
 *
 * Each task is named here and loaded when a request first names it
 * (`LazyHistoryTask`). A worker is a fresh process at each cold start, so this
 * module must not import a task, a contract or anything they need: the bundler
 * keeps them in the same file and only defers evaluating them. Evaluating
 * every task and contract at start cost about 25 ms of each cold start's first
 * reply on Windows and about 10 ms on Linux (docs/acceptance/workspace/memory-and-history.md).
 */
import { dropListCache } from '../../archive/list-cache.js';
import type { HistoryTask, LazyHistoryTask } from '../contract.js';

function lazy(name: string, load: () => Promise<HistoryTask>): LazyHistoryTask {
  return { name, load };
}

export const HISTORY_TASKS: readonly LazyHistoryTask[] = [
  lazy('self-test', async () => (await import('./self-test.js')).selfTestTask as HistoryTask),
  lazy('import-read', async () => (await import('./import-read.js')).importReadTask as HistoryTask),
  lazy('import', async () => (await import('./import.js')).importTask as HistoryTask),
  lazy(
    'archive-offsets',
    async () => (await import('./archive.js')).archiveOffsetsTask as HistoryTask,
  ),
  lazy('archive-list', async () => (await import('./archive.js')).archiveListTask as HistoryTask),
  lazy(
    'history-index-open',
    async () => (await import('./history-index.js')).indexOpenTask as HistoryTask,
  ),
  lazy(
    'history-index-chat-sources',
    async () => (await import('./history-index.js')).indexChatSourcesTask as HistoryTask,
  ),
  lazy(
    'history-index-archive-sources',
    async () => (await import('./history-index.js')).indexArchiveSourcesTask as HistoryTask,
  ),
  lazy(
    'history-index-catch-up',
    async () => (await import('./history-index.js')).indexCatchUpTask as HistoryTask,
  ),
  lazy(
    'history-index-search',
    async () => (await import('./history-index.js')).indexSearchTask as HistoryTask,
  ),
  lazy(
    'history-index-lookup',
    async () => (await import('./history-index.js')).indexLookupTask as HistoryTask,
  ),
  lazy(
    'history-index-close',
    async () => (await import('./history-index.js')).indexCloseTask as HistoryTask,
  ),
  lazy(
    'continue-build',
    async () => (await import('./continue.js')).continueBuildTask as HistoryTask,
  ),
  lazy(
    'continue-estimate',
    async () => (await import('./continue.js')).continueEstimateTask as HistoryTask,
  ),
  // Not in KEEPS_LIST_CACHE: it writes the manifest, so the list's copy goes first (M16c).
  lazy(
    'continue-record',
    async () => (await import('./continue.js')).continueRecordTask as HistoryTask,
  ),
];

/** By name, so the hook below loads no contract. */
const KEEPS_LIST_CACHE: ReadonlySet<string> = new Set([
  'archive-list',
  'history-index-open',
  'history-index-chat-sources',
  'history-index-archive-sources',
  'history-index-catch-up',
  'history-index-search',
  'history-index-lookup',
  'history-index-close',
]);

/**
 * Runs before every task (X1, F16): any task but the list and the index's
 * drops the list's cache, so an import never holds its manifest beside the
 * list's copy.
 *
 * The index's tasks keep it (M8a). Its archive source pages read the same
 * reconciled view the list does (`archive/view.ts`), so dropping it would
 * parse the manifest again on every page, and a catch-up slice holds at most
 * one slice beside it, bounded by D5. Measured on a 3,000-chat archive and a
 * catch-up of 16,000 transcript lines, the worker's heap peaked at 67.8 MiB
 * with the cache kept and 80.4 MiB with it dropped: no cost above the noise
 * (roadmap Deviations, 2026-12-16, M8a). A search (M9a) holds at most its
 * bounded read-back beside it, and a link lookup (M9b) at most eight lines
 * within the same byte bound.
 */
export function beforeHistoryTask(name: string): void {
  if (!KEEPS_LIST_CACHE.has(name)) dropListCache();
}

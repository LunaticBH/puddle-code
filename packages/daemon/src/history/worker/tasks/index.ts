/**
 * Every task the history worker runs (memory and history M3, M4, M6, M8a, M9a and M9b). A new task is
 * added here and its contract to `contracts.ts`; the host never changes.
 */
import { dropListCache } from '../../archive/list-cache.js';
import type { HistoryTask } from '../contract.js';
import { archiveListTask, archiveOffsetsTask } from './archive.js';
import { archiveListContract } from './contracts.js';
import { continueBuildTask, continueEstimateTask, continueRecordTask } from './continue.js';
import {
  indexArchiveSourcesTask,
  indexCatchUpTask,
  indexChatSourcesTask,
  indexCloseTask,
  indexLookupTask,
  indexOpenTask,
  indexSearchTask,
} from './history-index.js';
import { importReadTask } from './import-read.js';
import { importTask } from './import.js';
import { selfTestTask } from './self-test.js';

export const HISTORY_TASKS: readonly HistoryTask[] = [
  selfTestTask as HistoryTask,
  importReadTask as HistoryTask,
  importTask as HistoryTask,
  archiveOffsetsTask as HistoryTask,
  archiveListTask as HistoryTask,
  indexOpenTask as HistoryTask,
  indexChatSourcesTask as HistoryTask,
  indexArchiveSourcesTask as HistoryTask,
  indexCatchUpTask as HistoryTask,
  indexSearchTask as HistoryTask,
  indexLookupTask as HistoryTask,
  indexCloseTask as HistoryTask,
  continueBuildTask as HistoryTask,
  continueEstimateTask as HistoryTask,
  // Not in KEEPS_LIST_CACHE: it writes the manifest, so the list's copy goes first (M16c).
  continueRecordTask as HistoryTask,
];

const KEEPS_LIST_CACHE: ReadonlySet<string> = new Set([
  archiveListContract.name,
  indexOpenTask.contract.name,
  indexChatSourcesTask.contract.name,
  indexArchiveSourcesTask.contract.name,
  indexCatchUpTask.contract.name,
  indexSearchTask.contract.name,
  indexLookupTask.contract.name,
  indexCloseTask.contract.name,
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

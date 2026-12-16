/**
 * Every task the history worker runs (memory and history M3, M4 and M6). A new task is
 * added here and its contract to `contracts.ts`; the host never changes.
 */
import { dropListCache } from '../../archive/list-cache.js';
import type { HistoryTask } from '../contract.js';
import { archiveListTask, archiveOffsetsTask } from './archive.js';
import { archiveListContract } from './contracts.js';
import { importReadTask } from './import-read.js';
import { importTask } from './import.js';
import { selfTestTask } from './self-test.js';

export const HISTORY_TASKS: readonly HistoryTask[] = [
  selfTestTask as HistoryTask,
  importReadTask as HistoryTask,
  importTask as HistoryTask,
  archiveOffsetsTask as HistoryTask,
  archiveListTask as HistoryTask,
];

/**
 * Runs before every task (X1, F16): any task but the list drops the list's
 * cache, so an import never holds its manifest beside the list's copy.
 */
export function beforeHistoryTask(name: string): void {
  if (name !== archiveListContract.name) dropListCache();
}

/**
 * Every task the history worker runs (memory and history M3 and M4). A new task is
 * added here and its contract to `contracts.ts`; the host never changes.
 */
import type { HistoryTask } from '../contract.js';
import { importReadTask } from './import-read.js';
import { importTask } from './import.js';
import { selfTestTask } from './self-test.js';

export const HISTORY_TASKS: readonly HistoryTask[] = [
  selfTestTask as HistoryTask,
  importReadTask as HistoryTask,
  importTask as HistoryTask,
];

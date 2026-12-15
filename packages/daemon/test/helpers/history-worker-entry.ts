/**
 * A history worker entry for tests: the product's tasks plus the test tasks,
 * served by the product's runner. Bundled by `history-worker.ts`.
 */
import { isMainThread } from 'node:worker_threads';
import { runHistoryWorker } from '../../src/history/worker/runner.js';
import { HISTORY_TASKS } from '../../src/history/worker/tasks/index.js';
import { TEST_TASKS } from './history-worker-tasks.js';

if (!isMainThread) runHistoryWorker([...HISTORY_TASKS, ...TEST_TASKS]);

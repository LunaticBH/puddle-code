/**
 * A history worker entry for tests: the product's tasks plus the test tasks,
 * served by the product's runner. Bundled by `history-worker.ts`.
 */
import { isMainThread } from 'node:worker_threads';
import { runHistoryWorker } from '../../src/history/worker/runner.js';
import { listCache } from '../../src/history/archive/list-cache.js';
import { beforeHistoryTask, HISTORY_TASKS } from '../../src/history/worker/tasks/index.js';
import { listCacheLog, TEST_TASKS } from './history-worker-tasks.js';

// The product's hook, with whether the list cache was held before and after it.
if (!isMainThread) {
  runHistoryWorker([...HISTORY_TASKS, ...TEST_TASKS], (name) => {
    const held = listCache() !== null;
    beforeHistoryTask(name);
    listCacheLog.push({ name, held, after: listCache() !== null });
  });
}

/**
 * A history worker entry for tests: the product's tasks plus the test tasks,
 * served by the product's runner. Bundled by `history-worker.ts`.
 */
import { writeFileSync } from 'node:fs';
import { closeOpenIndex } from '../../src/history/index/handle.js';
import { isHistoryWorkerProcess } from '../../src/history/worker/port.js';
import { runHistoryWorker } from '../../src/history/worker/runner.js';
import { listCache } from '../../src/history/archive/list-cache.js';
import { beforeHistoryTask, HISTORY_TASKS } from '../../src/history/worker/tasks/index.js';
import {
  indexCatchUpContract,
  indexLookupContract,
  indexSearchContract,
} from '../../src/history/worker/tasks/index-contracts.js';
import {
  INDEX_TEST_TASKS,
  testIndexCatchUpContract,
  testIndexLookupContract,
  testIndexSearchContract,
} from './history-index-tasks.js';

// The index's test tasks stand in for the product's, cache rule included.
const STANDS_IN: Readonly<Record<string, string>> = {
  [testIndexCatchUpContract.name]: indexCatchUpContract.name,
  [testIndexSearchContract.name]: indexSearchContract.name,
  [testIndexLookupContract.name]: indexLookupContract.name,
};
import { listCacheLog, TEST_TASKS } from './history-worker-tasks.js';

// A test that must see how the worker ended names a file for its exit code.
const exitFile = process.env['PUDDLE_TEST_HISTORY_EXIT_FILE'];

// The product's hook, with whether the list cache was held before and after it.
if (isHistoryWorkerProcess()) {
  if (exitFile) process.on('exit', (code) => writeFileSync(exitFile, String(code)));
  runHistoryWorker(
    [...HISTORY_TASKS, ...TEST_TASKS, ...INDEX_TEST_TASKS],
    (name) => {
      const held = listCache() !== null;
      beforeHistoryTask(STANDS_IN[name] ?? name);
      listCacheLog.push({ name, held, after: listCache() !== null });
    },
    closeOpenIndex,
  );
}

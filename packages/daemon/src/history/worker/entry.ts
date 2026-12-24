/**
 * The history worker's entry file (memory and history M3, roadmap D17).
 *
 * Started by puddled as a history worker process (`port.ts`), it serves the
 * registered tasks. Run directly with `--self-test`, it starts itself as a
 * worker through the real host, runs the self-test task, drains and prints
 * one line: `scripts/build-tarball.mjs` uses this to prove the staged Node can
 * start the worker and load `better-sqlite3` and `yauzl` there.
 */
import { fileURLToPath } from 'node:url';
import { closeOpenIndex } from '../index/handle.js';
import { isHistoryWorkerProcess } from './port.js';
import { runHistoryWorker } from './runner.js';
import { beforeHistoryTask, HISTORY_TASKS } from './tasks/index.js';

if (isHistoryWorkerProcess()) {
  runHistoryWorker(HISTORY_TASKS, beforeHistoryTask, closeOpenIndex);
} else if (process.argv.includes('--self-test')) {
  const { HistoryWorker } = await import('./host.js');
  const { selfTestContract } = await import('./tasks/contracts.js');
  const worker = new HistoryWorker({ entry: fileURLToPath(import.meta.url) });
  try {
    const result = await worker.run(selfTestContract, {});
    if (!result.fts5 || !result.zip) throw new Error('self-test incomplete');
    if (result.pid === process.pid) throw new Error('self-test ran outside a worker process');
    process.stdout.write(`puddle history worker ok sqlite ${result.sqlite}\n`);
  } catch (error) {
    process.stderr.write(
      `puddle history worker self-test failed: ${error instanceof Error ? error.message : 'unknown'}\n`,
    );
    process.exitCode = 1;
  } finally {
    await worker.drain();
  }
} else {
  process.stderr.write('usage: history-worker.mjs --self-test\n');
  process.exitCode = 2;
}

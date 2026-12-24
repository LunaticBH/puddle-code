/**
 * A stand-in for puddled in `stop.test.ts`: a process that starts one history
 * worker on the test entry (argv[2]), prints the worker's pid, starts a task,
 * prints `running` once the task has begun and then waits. The test kills
 * this process by its own handle and checks the worker ends too.
 *
 * argv[3] picks the task. `cancellable` runs one that ends at its next safe
 * boundary once its channel closes, so the worker ends by itself. `native`
 * runs one long SQLite statement that ignores cancellation and that no
 * message reaches, so only something outside the worker can end it in time:
 * on Windows, libuv's kill-on-close job. Bundled by `history-worker.ts`.
 */
import { HistoryWorker } from '../../src/history/worker/host.js';
import {
  limitsContract,
  sqliteSpinContract,
  untilCancelledContract,
} from './history-worker-tasks.js';

const entry = process.argv[2];
const mode = process.argv[3];
if (!entry || (mode !== 'cancellable' && mode !== 'native')) {
  throw new Error('usage: history-worker-orphan.mjs <entry> cancellable|native');
}
const worker = new HistoryWorker({ entry, idleMs: 600_000 });
const { pid } = await worker.run(limitsContract, {});
process.stdout.write(`pid ${pid}\n`);
const running = () => process.stdout.write('running\n');
const task =
  mode === 'native'
    ? // Far past the test's 5 s wait: 100M rows took about 18 s where this was written.
      worker.run(sqliteSpinContract, { rows: 150_000_000 }, { onProgress: running })
    : worker.run(untilCancelledContract, {}, { onProgress: running });
void task.catch(() => undefined);
// Keeps this process alive until the test kills it.
setInterval(() => {}, 60_000);

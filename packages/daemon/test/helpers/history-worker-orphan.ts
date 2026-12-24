/**
 * A stand-in for puddled in `stop.test.ts`: a process that starts one history
 * worker on the test entry (argv[2]), prints the worker's pid, starts a task
 * that runs until it is cancelled, prints `running` and then waits. The test
 * kills this process by its own handle and checks the worker ends too.
 * Bundled by `history-worker.ts`.
 */
import { HistoryWorker } from '../../src/history/worker/host.js';
import { limitsContract, untilCancelledContract } from './history-worker-tasks.js';

const entry = process.argv[2];
if (!entry) throw new Error('usage: history-worker-orphan.mjs <entry>');
const worker = new HistoryWorker({ entry, idleMs: 600_000 });
const { pid } = await worker.run(limitsContract, {});
process.stdout.write(`pid ${pid}\n`);
void worker
  .run(untilCancelledContract, {}, { onProgress: () => process.stdout.write('running\n') })
  .catch(() => undefined);
// Keeps this process alive until the test kills it.
setInterval(() => {}, 60_000);

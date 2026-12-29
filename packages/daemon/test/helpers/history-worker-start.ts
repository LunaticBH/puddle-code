/**
 * Starting a profile's history worker before a loop-delay measurement
 * (memory and history roadmap section 4.3).
 *
 * A worker is a child process (`src/history/worker/process.ts`), and starting
 * one calls `spawn()`, which is synchronous. It holds the calling thread once:
 * 0.1 to 2.5 ms on Linux and about 10 to 80 ms on Windows, measured inside
 * vitest. Section 4.3's gate is for history work that runs a while. The
 * one-off start has its own case and its own Windows limit in
 * `history/worker/stop.test.ts`. So a measured window anywhere else starts
 * the worker before it, or a slow start fails a case about other work.
 *
 * The returned check runs after the window: the same worker must answer, so
 * the window held no second start either (an idle close and a new start).
 * The pool must run the test entry (`history-worker.ts`), which serves
 * `test-thread-id`.
 */
import { expect } from 'vitest';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import { threadIdContract } from './history-worker-tasks.js';

export interface StartedHistoryWorker {
  /** The id puddled gave the worker that was started. */
  workerId: number;
  /** Asserts that the worker started before the window is still the one serving `profile`. */
  expectSameWorker(): Promise<void>;
}

export async function startHistoryWorker(
  pool: Pick<HistoryWorkers, 'run'>,
  profile: string,
): Promise<StartedHistoryWorker> {
  const workerId = await pool.run(profile, threadIdContract, {});
  return {
    workerId,
    async expectSameWorker() {
      expect(await pool.run(profile, threadIdContract, {}), 'the worker started again').toBe(
        workerId,
      );
    },
  };
}

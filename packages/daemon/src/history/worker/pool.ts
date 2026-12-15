/**
 * The history workers of every profile (memory and history M3, roadmap D17):
 * one `HistoryWorker` per profile, made on its first request. A profile's
 * worker that has ended holds no thread or timer, so keeping its object costs
 * nothing. M5 and M8b put `drain()` in the daemon's maintenance and shutdown
 * drain lists, and profile deletion drains that profile's worker first.
 */
import { HistoryError } from '../errors.js';
import type { HistoryTaskContract } from './contract.js';
import { HistoryWorker, type HistoryRunOptions, type HistoryWorkerOptions } from './host.js';

export class HistoryWorkers {
  private readonly workers = new Map<string, HistoryWorker>();
  private draining = false;

  constructor(private readonly options: HistoryWorkerOptions = {}) {}

  run<I, O, P>(
    profile: string,
    contract: HistoryTaskContract<I, O, P>,
    input: I,
    options: HistoryRunOptions<P> = {},
  ): Promise<O> {
    if (this.draining) return Promise.reject(new HistoryError('history_worker_draining'));
    let worker = this.workers.get(profile);
    if (!worker) {
      worker = new HistoryWorker(this.options);
      this.workers.set(profile, worker);
    }
    return worker.run(contract, input, options);
  }

  /** Live threads, for tests and diagnostics. */
  threads(): number {
    let count = 0;
    for (const worker of this.workers.values()) if (worker.alive) count++;
    return count;
  }

  /**
   * Ends one profile's worker, before that profile's folder is removed. The
   * draining worker stays in place until its thread has exited, so a request
   * for that profile meanwhile is refused rather than starting a new thread on
   * the folder being removed. The next request after it gets a fresh worker.
   */
  async drainProfile(profile: string): Promise<void> {
    const worker = this.workers.get(profile);
    if (!worker) return;
    try {
      await worker.drain();
    } finally {
      if (this.workers.get(profile) === worker) this.workers.delete(profile);
    }
  }

  /** Ends every worker and refuses new work. Resolves after every thread has exited. */
  async drain(): Promise<void> {
    this.draining = true;
    await Promise.all([...this.workers.values()].map((worker) => worker.drain()));
  }
}

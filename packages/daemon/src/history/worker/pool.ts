/**
 * The history workers of every profile (memory and history M3, roadmap D17):
 * one `HistoryWorker` per profile, made on its first request. A profile's
 * worker that has ended holds no thread or timer, so keeping its object costs
 * nothing. M5 and M8b put `drain()` in the daemon's maintenance and shutdown
 * drain lists, and profile deletion drains that profile's worker first.
 *
 * At most `HISTORY_WORKER_THREADS` threads live at once, whatever the number
 * of profiles (X2, F20). A profile whose worker has no thread waits for a
 * permit inside its own bounded queue (and the archive's 2 s read wait), and
 * an idle thread of another profile is closed early to make room. A running
 * task is never ended for it.
 */
import { HistoryError } from '../errors.js';
import type { HistoryTaskContract } from './contract.js';
import {
  HistoryWorker,
  type HistoryRunOptions,
  type HistoryWorkerOptions,
  type ThreadPermits,
} from './host.js';

/**
 * Live history threads at once, across every profile. Two lets one profile's
 * import run while another profile's list or page is served, and keeps the
 * background cost of many profiles at two heaps of at most 288 MiB.
 */
export const HISTORY_WORKER_THREADS = 2;

export interface HistoryWorkersOptions extends Omit<HistoryWorkerOptions, 'permits'> {
  /** The cap on live threads, `HISTORY_WORKER_THREADS` by default. */
  threads?: number;
}

export class HistoryWorkers {
  private readonly workers = new Map<string, HistoryWorker>();
  private draining = false;
  private readonly permits: Permits;

  constructor(private readonly options: HistoryWorkersOptions = {}) {
    this.permits = new Permits(options.threads ?? HISTORY_WORKER_THREADS, () =>
      this.workers.values(),
    );
  }

  run<I, O, P>(
    profile: string,
    contract: HistoryTaskContract<I, O, P>,
    input: I,
    options: HistoryRunOptions<P> = {},
  ): Promise<O> {
    if (this.draining) return Promise.reject(new HistoryError('history_worker_draining'));
    let worker = this.workers.get(profile);
    if (!worker) {
      worker = new HistoryWorker({ ...this.options, permits: this.permits });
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

/** The pool's live-thread cap: grants in order of asking, closing idle threads to make room. */
class Permits implements ThreadPermits {
  private held = new Set<HistoryWorker>();
  private readonly waiting = new Map<HistoryWorker, () => void>();

  constructor(
    private readonly cap: number,
    private readonly workers: () => Iterable<HistoryWorker>,
  ) {}

  acquire(worker: HistoryWorker, grant: () => void): boolean {
    if (this.held.has(worker)) return true;
    if (this.held.size < this.cap && this.waiting.size === 0) {
      this.held.add(worker);
      return true;
    }
    this.waiting.set(worker, grant);
    // One idle thread is enough to make room for this request.
    for (const other of this.workers()) {
      if (other !== worker && this.held.has(other) && other.closeIfIdle()) break;
    }
    return false;
  }

  withdraw(worker: HistoryWorker): void {
    this.waiting.delete(worker);
  }

  release(worker: HistoryWorker): void {
    if (!this.held.delete(worker)) return;
    while (this.held.size < this.cap && this.waiting.size > 0) {
      const [next, grant] = this.waiting.entries().next().value as [HistoryWorker, () => void];
      this.waiting.delete(next);
      this.held.add(next);
      grant();
    }
  }

  wanted(): boolean {
    return this.waiting.size > 0;
  }
}

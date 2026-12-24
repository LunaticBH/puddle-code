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
 * task is never ended for it. Long tasks (imports) hold at most all threads
 * but one, so two profiles importing at once never stop a third profile's
 * archive reads: the second import waits for the first to end (X2 review).
 *
 * A "thread" in these names and comments is a live worker process since
 * 2026-12-23 (D17, `process.ts`). The names stay: they are the contract.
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

  /** Whether `profile`'s worker has a thread with no work running or queued. */
  idle(profile: string): boolean {
    return this.workers.get(profile)?.idle ?? false;
  }

  /**
   * Gives up `profile`'s thread now when it has no work, resolving after its
   * exit (M8b: a closed index window leaves no thread behind).
   */
  async release(profile: string): Promise<void> {
    await this.workers.get(profile)?.release();
  }

  /**
   * Gives up `profile`'s thread once its running and queued work has
   * finished, resolving after its exit. The host update pause uses it so no
   * index file stays open through the pause (M8b review). Nothing is cancelled.
   */
  async releaseWhenIdle(profile: string): Promise<void> {
    await this.workers.get(profile)?.releaseWhenIdle();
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

/**
 * The pool's live-thread cap: grants in order of asking, closing idle threads
 * to make room. Long tasks (imports) may hold at most `cap - 1` threads, so a
 * short read of another profile always finds a thread it can start or reclaim
 * (X2 review). A short request never waits behind a long one that cannot run.
 */
class Permits implements ThreadPermits {
  private readonly held = new Set<HistoryWorker>();
  /** Holders running, or about to run, a long task. Always a subset of `held`. */
  private readonly long = new Set<HistoryWorker>();
  private readonly waiting = new Map<HistoryWorker, { grant: () => void; long: boolean }>();
  private readonly longCap: number;

  constructor(
    private readonly cap: number,
    private readonly workers: () => Iterable<HistoryWorker>,
  ) {
    this.longCap = Math.max(1, cap - 1);
  }

  acquire(worker: HistoryWorker, grant: () => void, long: boolean): boolean {
    if (this.held.has(worker)) return true;
    if (this.fits(long)) {
      this.take(worker, long);
      return true;
    }
    this.waiting.set(worker, { grant, long });
    // One idle thread is enough to make room, when a thread is what this request lacks.
    if (this.held.size >= this.cap && (!long || this.long.size < this.longCap)) {
      for (const other of this.workers()) {
        if (other !== worker && this.held.has(other) && other.closeIfIdle()) break;
      }
    }
    return false;
  }

  startLong(worker: HistoryWorker): boolean {
    if (this.long.has(worker)) return true;
    if (!this.held.has(worker) || this.long.size >= this.longCap) return false;
    this.long.add(worker);
    return true;
  }

  endLong(worker: HistoryWorker): void {
    if (this.long.delete(worker)) this.grantWaiting();
  }

  withdraw(worker: HistoryWorker): void {
    this.waiting.delete(worker);
  }

  release(worker: HistoryWorker): void {
    this.long.delete(worker);
    if (this.held.delete(worker)) this.grantWaiting();
  }

  /** Whether a waiting request would be served by one more free thread. */
  wanted(): boolean {
    for (const request of this.waiting.values()) {
      if (!request.long || this.long.size < this.longCap) return true;
    }
    return false;
  }

  private fits(long: boolean): boolean {
    return this.held.size < this.cap && (!long || this.long.size < this.longCap);
  }

  private take(worker: HistoryWorker, long: boolean): void {
    this.held.add(worker);
    if (long) this.long.add(worker);
  }

  /** Grants waiting requests in order of asking, skipping a long one that cannot run yet. */
  private grantWaiting(): void {
    for (const [worker, request] of [...this.waiting]) {
      if (this.held.size >= this.cap) return;
      if (this.waiting.get(worker) !== request || !this.fits(request.long)) continue;
      this.waiting.delete(worker);
      this.take(worker, request.long);
      request.grant();
    }
  }
}

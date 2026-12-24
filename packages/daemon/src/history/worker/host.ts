/**
 * One profile's history worker, seen from the daemon (memory and history M3,
 * roadmap D17). Every piece of history work (the export reader, the index,
 * search and continue) runs in a worker process of its own (`process.ts`),
 * because `better-sqlite3` cannot be interrupted and a large conversation
 * takes seconds to parse. The daemon only passes messages. A process, not a
 * thread: killing a stuck process is safe at any moment, where terminating a
 * stuck thread could crash the daemon or never return (2026-12-23).
 *
 * - Nothing exists until the first request. The worker then serves requests
 *   one at a time from a bounded queue (`history_busy` beyond it).
 * - After `idleMs` with no work the worker is asked to close. When it has
 *   ended there is no process, channel or timer left.
 * - A worker that crashes, exits early or runs out of memory rejects its
 *   pending requests with `history_worker_failed`. A task that throws
 *   unexpectedly fails its request and retires the worker, which is killed
 *   after `drainMs` if it does not exit. The next request starts a new one.
 * - `drain()` refuses new requests, cancels the running one at its next safe
 *   boundary, closes the worker and resolves only after it has ended. A
 *   worker that ignores the close is killed after `drainMs`.
 * - With `permits`, a worker starts only once the pool grants one (X2, F20).
 *   Requests wait in the queue meanwhile, and an idle worker closes at once
 *   when another profile is waiting for its permit.
 *
 * Inside this module and the pool a live worker is still called a thread:
 * the names are the contract the callers and tests use.
 */
import { HistoryError } from '../errors.js';
import type { HistoryTaskContract } from './contract.js';
import { defaultHistoryWorkerEntry } from './entry-path.js';
import {
  decodePayload,
  encodePayload,
  HISTORY_MESSAGE_BYTES,
  HISTORY_PROGRESS_BYTES,
  HISTORY_WORKER_PROTOCOL,
  type FromWorker,
} from './protocol.js';
import {
  HISTORY_WORKER_RESOURCE_LIMITS,
  WorkerProcess,
  type HistoryWorkerLimits,
  type WorkerEnd,
} from './process.js';

/** Requests that may wait behind the running one. */
export const HISTORY_QUEUE_LIMIT = 8;
/**
 * A thread with no work for this long ends. Long enough that a burst of
 * requests (a search typed letter by letter, an import's follow-up reads)
 * reuses one warm thread, short enough that nothing lingers once the owner
 * stops. The idle timer exists only while a thread exists and has no work.
 */
export const HISTORY_WORKER_IDLE_MS = 15_000;
/** How long a close may take before the worker is killed, inside maintenance's 30 s drain. */
export const HISTORY_DRAIN_TERMINATE_MS = 20_000;

/** Timers the host uses, injected so tests never wait on a real clock. */
export interface HistoryClock {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realHistoryClock: HistoryClock = {
  setTimeout(callback, ms) {
    const handle = setTimeout(callback, ms);
    // The timer only ends an idle thread: it never keeps the daemon alive.
    handle.unref();
    return handle;
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/**
 * The pool's cap on live threads, seen from one worker (X2, F20). `acquire`
 * grants at once (true) or later, through `grant`. A worker holds its permit
 * from its thread's start to that thread's `exit` event.
 */
export interface ThreadPermits {
  /** `long` when the request the thread starts for is a long task (`HistoryTaskContract.long`). */
  acquire(worker: HistoryWorker, grant: () => void, long: boolean): boolean;
  /**
   * Whether a worker that holds a permit may start a long task now. False when
   * long tasks already hold every thread but one (X2 review).
   */
  startLong(worker: HistoryWorker): boolean;
  /** The worker no longer runs or waits to run a long task. */
  endLong(worker: HistoryWorker): void;
  /** Withdraws a request that was not granted yet. */
  withdraw(worker: HistoryWorker): void;
  release(worker: HistoryWorker): void;
  /** Whether another worker waits for a permit, so an idle thread should close now. */
  wanted(): boolean;
}

export interface HistoryWorkerOptions {
  /** The entry file to start. By default the one beside this daemon (`entry-path.ts`). */
  entry?: string;
  idleMs?: number;
  drainMs?: number;
  queueLimit?: number;
  clock?: HistoryClock;
  resourceLimits?: HistoryWorkerLimits;
  /** Called after a worker has ended, with how it ended and its id. */
  onExit?: (end: WorkerEnd, workerId: number) => void;
  /** The pool's cap on live threads. Without it a thread starts at once. */
  permits?: ThreadPermits;
  /** Node's compile cache folder for each worker (`compile-cache.ts`). None by default. */
  compileCache?: string;
}

export interface HistoryRunOptions<P> {
  signal?: AbortSignal;
  onProgress?: (progress: P) => void;
  /** Called once the request leaves the queue and is sent to the thread. */
  onStart?: () => void;
}

interface Request {
  id: number;
  contract: HistoryTaskContract<unknown, unknown, unknown>;
  payload: Uint8Array;
  resolve(value: unknown): void;
  reject(error: HistoryError): void;
  onProgress?: (progress: unknown) => void;
  onStart?: () => void;
  detach(): void;
}

export class HistoryWorker {
  private thread: WorkerProcess | null = null;
  private running: Request | null = null;
  private readonly queue: Request[] = [];
  private idleTimer: unknown = null;
  private deadline: unknown = null;
  private draining = false;
  /** The thread closes when its work runs out rather than after `idleMs` (`releaseWhenIdle`). */
  private closeOnIdle = false;
  /** 'held' from the thread's start to its exit, 'waiting' until the pool grants one. */
  private permit: 'none' | 'waiting' | 'held' = 'none';
  private nextId = 1;
  private readonly clock: HistoryClock;

  constructor(private readonly options: HistoryWorkerOptions = {}) {
    this.clock = options.clock ?? realHistoryClock;
  }

  /** Whether a thread exists now. */
  get alive(): boolean {
    return this.thread !== null;
  }

  /**
   * Closes the thread now if it has no work, so another profile can have its
   * permit. A running or queued request is never ended. True when it closes.
   */
  closeIfIdle(): boolean {
    const thread = this.thread;
    if (!thread || thread.expectingExit || this.running || this.queue.length > 0) return false;
    this.closeThread(thread);
    return true;
  }

  /** Whether a thread exists with no request running or queued. */
  get idle(): boolean {
    return this.thread !== null && !this.running && this.queue.length === 0;
  }

  /**
   * Gives up an idle thread now rather than after `idleMs` (the index's
   * window, M8b), resolving after its `exit` event. A thread with work is left
   * to that work and its own idle rule.
   */
  async release(): Promise<void> {
    const thread = this.thread;
    if (!thread) return;
    if (thread.expectingExit || this.closeIfIdle()) await thread.ended;
  }

  /**
   * Gives up the thread as soon as it has no work, resolving after its `exit`
   * event (an update pause, M8b review): the running and queued requests
   * finish first, and nothing is cancelled. The caller bounds the wait.
   */
  async releaseWhenIdle(): Promise<void> {
    const thread = this.thread;
    if (!thread) return;
    if (!thread.expectingExit && !this.closeIfIdle()) this.closeOnIdle = true;
    await thread.ended;
  }

  run<I, O, P>(
    contract: HistoryTaskContract<I, O, P>,
    input: I,
    options: HistoryRunOptions<P> = {},
  ): Promise<O> {
    if (this.draining) return Promise.reject(new HistoryError('history_worker_draining'));
    if (options.signal?.aborted) {
      return Promise.reject(new HistoryError('history_worker_cancelled'));
    }
    let payload: Uint8Array;
    try {
      payload = encodePayload(
        contract.input.parse(input),
        HISTORY_MESSAGE_BYTES,
        'history_worker_input_too_large',
      );
    } catch (error) {
      if (error instanceof HistoryError) return Promise.reject(error);
      return Promise.reject(new HistoryError('history_worker_bad_message'));
    }
    if (this.queue.length >= (this.options.queueLimit ?? HISTORY_QUEUE_LIMIT)) {
      return Promise.reject(new HistoryError('history_busy'));
    }
    return new Promise<O>((resolve, reject) => {
      const signal = options.signal;
      const onAbort = () => this.cancel(request);
      const request: Request = {
        id: this.nextId++,
        contract: contract as HistoryTaskContract<unknown, unknown, unknown>,
        payload,
        resolve: (value) => resolve(value as O),
        reject,
        ...(options.onProgress
          ? { onProgress: options.onProgress as (progress: unknown) => void }
          : {}),
        ...(options.onStart ? { onStart: options.onStart } : {}),
        detach: () => signal?.removeEventListener('abort', onAbort),
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(request);
      this.pump();
    });
  }

  /** Stops accepting work, ends the thread and resolves after its `exit` event. */
  async drain(): Promise<void> {
    this.draining = true;
    this.clearIdle();
    this.withdrawPermit();
    for (const request of this.queue.splice(0)) {
      this.settle(request, new HistoryError('history_worker_draining'));
    }
    const thread = this.thread;
    if (!thread) return;
    if (this.running) {
      thread.send({ v: HISTORY_WORKER_PROTOCOL, type: 'cancel', id: this.running.id });
    }
    this.closeThread(thread);
    await thread.ended;
  }

  private cancel(request: Request): void {
    const queued = this.queue.indexOf(request);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      this.settle(request, new HistoryError('history_worker_cancelled'));
      if (this.queue.length === 0 && !this.thread) this.withdrawPermit();
      return;
    }
    if (this.running === request && this.thread) {
      this.thread.send({ v: HISTORY_WORKER_PROTOCOL, type: 'cancel', id: request.id });
    }
  }

  private pump(): void {
    if (this.running) return;
    const permits = this.options.permits;
    const long = this.queue[0]?.contract.long === true;
    if (!long) permits?.endLong(this);
    if (this.queue.length === 0) {
      this.withdrawPermit();
      if (this.thread && !this.thread.expectingExit && !this.draining) {
        // Another profile waits for a permit, or a pause asked for the thread:
        // this idle thread ends now.
        if (this.closeOnIdle || this.options.permits?.wanted()) this.closeThread(this.thread);
        else this.armIdle();
      }
      return;
    }
    // A closing thread finishes first; its exit pumps again.
    if (this.thread?.expectingExit) return;
    this.clearIdle();
    if (!this.thread) {
      if (!this.takePermit(long)) return;
      const thread = this.startThread();
      if (!thread) {
        this.releasePermit();
        return;
      }
    }
    if (long && permits && !permits.startLong(this)) {
      // Long tasks hold every thread they may: this idle thread closes, so
      // another profile's read can have its permit. Its exit pumps again, and
      // the long task then waits for a permit of its own.
      this.closeThread(this.thread!);
      return;
    }
    const request = this.queue.shift()!;
    this.running = request;
    this.thread!.send({
      v: HISTORY_WORKER_PROTOCOL,
      type: 'run',
      id: request.id,
      task: request.contract.name,
      payload: request.payload,
    });
    try {
      request.onStart?.();
    } catch {
      // A listener's failure is the listener's own.
    }
  }

  private startThread(): WorkerProcess | null {
    const entry = this.options.entry ?? usableDefaultEntry();
    if (!entry) {
      for (const request of this.queue.splice(0)) {
        this.settle(request, new HistoryError('history_worker_unavailable'));
      }
      return null;
    }
    const thread = new WorkerProcess(
      entry,
      this.options.resourceLimits ?? HISTORY_WORKER_RESOURCE_LIMITS,
      {
        message: (message) => this.onMessage(thread, message),
        invalid: () => this.onInvalid(thread),
      },
      this.options.compileCache === undefined ? {} : { compileCache: this.options.compileCache },
    );
    this.thread = thread;
    void thread.ended.then((end) => this.onExit(thread, end));
    return thread;
  }

  private onMessage(thread: WorkerProcess, message: FromWorker): void {
    const request = this.running;
    if (thread !== this.thread || !request || message.id !== request.id) {
      this.onInvalid(thread);
      return;
    }
    if (message.type === 'progress') {
      let value: unknown;
      try {
        value = request.contract.progress.parse(
          decodePayload(message.payload, HISTORY_PROGRESS_BYTES),
        );
      } catch {
        this.onInvalid(thread);
        return;
      }
      try {
        request.onProgress?.(value);
      } catch {
        // A listener's failure is the listener's own.
      }
      return;
    }
    this.running = null;
    // A retiring thread closes its own port. If something it left behind keeps it alive, the
    // drain deadline still ends it, so the requests waiting behind it move on.
    if (message.retiring) {
      thread.expectingExit = true;
      this.closeThread(thread);
    }
    if (message.type === 'failed') {
      const { code, ...details } = message.error;
      this.settle(request, new HistoryError(code, details));
    } else {
      let value: unknown;
      try {
        value = request.contract.output.parse(
          decodePayload(message.payload, HISTORY_MESSAGE_BYTES),
        );
      } catch {
        this.settle(request, new HistoryError('history_worker_bad_message'));
        this.closeThread(thread);
        return;
      }
      request.detach();
      request.resolve(value);
    }
    this.pump();
  }

  /** A thread that posts nonsense is not trusted with more work. */
  private onInvalid(thread: WorkerProcess): void {
    if (thread !== this.thread) return;
    if (this.running) {
      this.settle(this.running, new HistoryError('history_worker_bad_message'));
      this.running = null;
    }
    this.closeThread(thread);
  }

  private onExit(thread: WorkerProcess, end: WorkerEnd): void {
    if (this.deadline !== null) this.clock.clearTimeout(this.deadline);
    this.deadline = null;
    if (thread === this.thread) {
      this.thread = null;
      this.closeOnIdle = false;
      this.clearIdle();
      this.releasePermit();
      const failed = end !== 'closed' || this.running !== null;
      if (failed) {
        const error = new HistoryError('history_worker_failed', {
          reason: end === 'closed' ? 'exited' : end,
        });
        if (this.running) this.settle(this.running, error);
        this.running = null;
        for (const request of this.queue.splice(0)) this.settle(request, error);
      }
    }
    try {
      this.options.onExit?.(end, thread.workerId);
    } catch {
      // Observers cannot affect the worker.
    }
    if (!this.draining) this.pump();
  }

  private closeThread(thread: WorkerProcess): void {
    this.clearIdle();
    if (!thread.expectingExit) thread.close();
    if (this.deadline === null) {
      this.deadline = this.clock.setTimeout(() => {
        this.deadline = null;
        thread.kill();
      }, this.options.drainMs ?? HISTORY_DRAIN_TERMINATE_MS);
    }
  }

  /** True when this worker may start a thread now. Otherwise it waits for the pool's grant. */
  private takePermit(long: boolean): boolean {
    const permits = this.options.permits;
    if (!permits || this.permit === 'held') return true;
    if (this.permit === 'waiting') return false;
    this.permit = 'waiting';
    const granted = permits.acquire(
      this,
      () => {
        if (this.permit !== 'waiting') return;
        this.permit = 'held';
        if (this.draining || this.queue.length === 0 || this.thread) {
          this.releasePermit();
          return;
        }
        this.pump();
      },
      long,
    );
    if (granted) this.permit = 'held';
    return granted;
  }

  private withdrawPermit(): void {
    if (this.permit !== 'waiting') return;
    this.permit = 'none';
    this.options.permits?.withdraw(this);
  }

  private releasePermit(): void {
    if (this.permit !== 'held') return;
    this.permit = 'none';
    this.options.permits?.release(this);
  }

  private armIdle(): void {
    if (this.idleTimer !== null) return;
    this.idleTimer = this.clock.setTimeout(() => {
      this.idleTimer = null;
      if (this.thread && !this.running && this.queue.length === 0) this.closeThread(this.thread);
    }, this.options.idleMs ?? HISTORY_WORKER_IDLE_MS);
  }

  private clearIdle(): void {
    if (this.idleTimer === null) return;
    this.clock.clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private settle(request: Request, error: HistoryError): void {
    request.detach();
    request.reject(error);
  }
}

function usableDefaultEntry(): string | null {
  const entry = defaultHistoryWorkerEntry();
  // TypeScript source cannot be started as it is (entry-path.ts says why).
  return entry && entry.layout !== 'source' ? entry.path : null;
}

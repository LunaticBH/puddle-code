/**
 * One history worker thread (memory and history M3): starting it, validating
 * what it posts and knowing how it ended. The host above decides what it runs
 * and when it ends.
 */
import { Worker, type ResourceLimits } from 'node:worker_threads';
import {
  fromWorkerSchema,
  HISTORY_WORKER_PROTOCOL,
  toWorkerSchema,
  type FromWorker,
  type ToWorker,
} from './protocol.js';

/**
 * Bounds on each worker's own heap, so a runaway parse ends that thread with
 * `out_of_memory` instead of growing the daemon. The reader holds at most one
 * 8 MiB record and one 1 MiB string at a time, a reply is at most 4 MiB, and an
 * import keeps about 200 bytes for each of at most 100,000 conversations (about
 * 20 MiB) and the archive manifest's entries for as many chats (M4, measured
 * in its acceptance record). 256 MiB of old space leaves room for both, and is
 * a quarter of the smallest machine Puddle supports. A 32 MiB young generation keeps a parse
 * that allocates many short strings from collecting constantly. SQLite's page
 * cache is native memory and is not counted here.
 */
export const HISTORY_WORKER_RESOURCE_LIMITS: ResourceLimits = Object.freeze({
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 32,
  stackSizeMb: 4,
});

export type ThreadEnd = 'closed' | 'crashed' | 'exited' | 'out_of_memory';

export interface WorkerThreadEvents {
  message(message: FromWorker): void;
  /** The thread posted something that is not a valid message. */
  invalid(): void;
}

export class WorkerThread {
  private readonly worker: Worker;
  /** Kept from the start: `Worker.threadId` reads -1 once the thread has exited. */
  readonly threadId: number;
  private failure: 'crashed' | 'out_of_memory' | null = null;
  /** True once the host asked it to close or it said it would retire. */
  expectingExit = false;
  readonly ended: Promise<ThreadEnd>;

  constructor(entry: string, limits: ResourceLimits, events: WorkerThreadEvents) {
    this.worker = new Worker(entry, {
      // No loader or flag of the daemon's own reaches the thread.
      execArgv: [],
      resourceLimits: limits,
      workerData: { v: HISTORY_WORKER_PROTOCOL },
    });
    this.threadId = this.worker.threadId;
    this.worker.on('message', (raw: unknown) => {
      const parsed = fromWorkerSchema.safeParse(raw);
      if (parsed.success) events.message(parsed.data);
      else events.invalid();
    });
    this.worker.on('messageerror', () => events.invalid());
    this.worker.on('error', (error: unknown) => {
      const code = (error as { code?: unknown } | null)?.code;
      this.failure = code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'out_of_memory' : 'crashed';
    });
    this.ended = new Promise((resolve) => {
      this.worker.once('exit', () => {
        if (this.failure) resolve(this.failure);
        else resolve(this.expectingExit ? 'closed' : 'exited');
      });
    });
  }

  send(message: ToWorker): void {
    this.worker.postMessage(toWorkerSchema.parse(message));
  }

  /** Asks the thread to finish and close its port. */
  close(): void {
    this.expectingExit = true;
    this.send({ v: HISTORY_WORKER_PROTOCOL, type: 'close' });
  }

  /** The last resort, after a close that was not honoured within the drain deadline. */
  terminate(): void {
    this.expectingExit = true;
    void this.worker.terminate();
  }
}

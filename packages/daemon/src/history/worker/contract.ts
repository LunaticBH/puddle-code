/**
 * What a history worker task is (memory and history M3). A contract names the
 * task and validates its input, reply and progress. Both sides hold it: the
 * host checks the input before sending and the reply on arrival, and the
 * worker checks the input on arrival and the reply before sending. The task's
 * code lives only in the worker's entry module, so adding a task never means
 * editing the host: the entry registers it, and callers import its contract.
 */
import type { z } from 'zod';

export interface HistoryTaskContract<I = unknown, O = unknown, P = unknown> {
  readonly name: string;
  /**
   * A task that can run for hours, such as an import. The pool lets long tasks
   * hold at most all but one of its threads, so another profile's short read
   * always finds one (X2 review). Host side only: never sent to the worker.
   */
  readonly long?: boolean;
  readonly input: z.ZodType<I>;
  readonly output: z.ZodType<O>;
  readonly progress: z.ZodType<P>;
}

/** What a running task can see of its request. */
export interface HistoryTaskContext<P> {
  /** True once the host cancelled the request or the worker is draining. */
  readonly cancelled: boolean;
  /** Throws `history_worker_cancelled` when cancelled. Tasks call it at their safe boundaries. */
  throwIfCancelled(): void;
  /** Reports progress. Coalesced to a few events a second, and the last may be dropped. */
  progress(value: P): void;
}

export interface HistoryTask<I = unknown, O = unknown, P = unknown> {
  readonly contract: HistoryTaskContract<I, O, P>;
  run(input: I, context: HistoryTaskContext<P>): Promise<O>;
}

/**
 * A task the worker loads when a request first names it. Each cold start is a
 * fresh process, so what the entry evaluates is paid before the first reply:
 * the registry names its tasks and leaves their modules, contracts and native
 * dependencies until they are needed. `load` must give the task called `name`.
 */
export interface LazyHistoryTask {
  readonly name: string;
  load(): Promise<HistoryTask>;
}

/** What the runner serves: a task, or one it loads on first use. */
export type HistoryTaskEntry = HistoryTask | LazyHistoryTask;

export function defineContract<I, O, P>(
  contract: HistoryTaskContract<I, O, P>,
): HistoryTaskContract<I, O, P> {
  return contract;
}

export function defineTask<I, O, P>(task: HistoryTask<I, O, P>): HistoryTask<I, O, P> {
  return task;
}

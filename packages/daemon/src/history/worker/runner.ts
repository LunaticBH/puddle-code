/**
 * The worker process's side of the history worker (memory and history M3,
 * roadmap D17). It runs one task at a time, as the host sends them, and ends
 * the worker by closing its channel when the host asks, when the channel is
 * lost or the worker is asked to stop (`port.ts`), or when a task failed in
 * an unexpected way (its state can no longer be trusted, so the next request
 * gets a fresh worker).
 *
 * Expected failures (`HistoryError`, cancellation) leave the worker running.
 */
import { performance } from 'node:perf_hooks';
import { HistoryError, isHistoryError } from '../errors.js';
import type { HistoryTask, HistoryTaskContext, HistoryTaskEntry } from './contract.js';
import { processPort, type HistoryWorkerPort } from './port.js';
import {
  decodePayload,
  encodePayload,
  fromWorkerSchema,
  HISTORY_MESSAGE_BYTES,
  HISTORY_PROGRESS_BYTES,
  HISTORY_PROGRESS_INTERVAL_MS,
  HISTORY_WORKER_PROTOCOL,
  toWorkerSchema,
  wireError,
  type FromWorker,
} from './protocol.js';

interface Running {
  id: number;
  cancelled: boolean;
}

/** A registered task: ready, or loaded once when a request first names it. */
type Registered = HistoryTask | (() => Promise<HistoryTask>);

function register(entry: HistoryTaskEntry): [string, Registered] {
  if (!('load' in entry)) return [entry.contract.name, entry];
  const { name } = entry;
  let loaded: Promise<HistoryTask> | undefined;
  return [
    name,
    () =>
      (loaded ??= entry.load().then((task) => {
        if (task.contract.name !== name) throw new Error('history task loaded under another name');
        return task;
      })),
  ];
}

/**
 * Starts serving `tasks` on this worker process's channel. `beforeTask`
 * runs with each accepted task's name before the task does, so the entry can
 * drop state one task keeps that another must not share memory with.
 * `onClose` runs just before the worker ends, after its last task: the
 * entry closes files a task kept open (M8a: the history index), so a drained
 * profile's folder holds no open handle.
 */
export function runHistoryWorker(
  tasks: readonly HistoryTaskEntry[],
  beforeTask: (name: string) => void = () => {},
  onClose: () => void = () => {},
  port: HistoryWorkerPort = processPort(),
): void {
  const registry = new Map<string, Registered>();
  for (const entry of tasks) {
    const [name, registered] = register(entry);
    if (registry.has(name)) throw new Error('duplicate history task');
    registry.set(name, registered);
  }
  let running: Running | null = null;
  let closing = false;
  let ended = false;

  const post = (message: FromWorker) => {
    // A worker-side check too, so a bug here can never post an unbounded shape.
    port.post(fromWorkerSchema.parse(message));
  };
  const end = () => {
    if (ended) return;
    ended = true;
    try {
      onClose();
    } finally {
      port.close();
    }
  };
  const close = () => {
    closing = true;
    if (!running) end();
  };
  // The running task stops at its next safe boundary, then the worker ends.
  const stop = () => {
    if (running) running.cancelled = true;
    close();
  };
  port.onLost(stop);

  port.onMessage((raw: unknown) => {
    const parsed = toWorkerSchema.safeParse(raw);
    if (!parsed.success) {
      // Nothing can be answered without a valid id. Retire: the host sees the exit.
      close();
      return;
    }
    const message = parsed.data;
    if (message.type === 'close') {
      stop();
      return;
    }
    if (message.type === 'cancel') {
      if (running?.id === message.id) running.cancelled = true;
      return;
    }
    if (running || closing) {
      post({
        v: HISTORY_WORKER_PROTOCOL,
        type: 'failed',
        id: message.id,
        error: { code: 'history_worker_bad_message' },
        retiring: closing,
      });
      return;
    }
    const registered = registry.get(message.task);
    const current: Running = { id: message.id, cancelled: false };
    running = current;
    beforeTask(message.task);
    void execute(registered, message.payload, current, post, () => closing).then((retire) => {
      running = null;
      if (retire) closing = true;
      if (closing) end();
    });
  });
}

/** Runs one request and posts its reply. Resolves true when the worker must retire. */
async function execute(
  registered: Registered | undefined,
  payload: Uint8Array,
  current: Running,
  post: (message: FromWorker) => void,
  closing: () => boolean,
): Promise<boolean> {
  const fail = (error: HistoryError, retire: boolean) => {
    const retiring = retire || closing();
    post({
      v: HISTORY_WORKER_PROTOCOL,
      type: 'failed',
      id: current.id,
      error: wireError(error),
      retiring,
    });
    return retiring;
  };
  if (!registered) return fail(new HistoryError('history_worker_bad_message'), false);
  let task: HistoryTask;
  if (typeof registered === 'function') {
    try {
      task = await registered();
    } catch {
      // Its module could not load: no later request can trust this worker.
      return fail(new HistoryError('history_worker_task_failed'), true);
    }
  } else {
    task = registered;
  }
  let lastProgress = -Infinity;
  const context: HistoryTaskContext<unknown> = {
    get cancelled() {
      return current.cancelled;
    },
    throwIfCancelled() {
      if (current.cancelled) throw new HistoryError('history_worker_cancelled');
    },
    progress(value: unknown) {
      const now = performance.now();
      if (now - lastProgress < HISTORY_PROGRESS_INTERVAL_MS) return;
      const checked = task.contract.progress.parse(value);
      const bytes = encodePayload(
        checked,
        HISTORY_PROGRESS_BYTES,
        'history_worker_reply_too_large',
      );
      lastProgress = now;
      post({ v: HISTORY_WORKER_PROTOCOL, type: 'progress', id: current.id, payload: bytes });
    },
  };
  let input: unknown;
  try {
    input = task.contract.input.parse(decodePayload(payload, HISTORY_MESSAGE_BYTES));
  } catch {
    return fail(new HistoryError('history_worker_bad_message'), false);
  }
  let output: unknown;
  try {
    output = task.contract.output.parse(await task.run(input, context));
  } catch (error) {
    if (isHistoryError(error)) return fail(error, false);
    // An unexpected throw: its message may quote data, and its state is suspect.
    return fail(new HistoryError('history_worker_task_failed'), true);
  }
  let bytes: Uint8Array;
  try {
    bytes = encodePayload(output, HISTORY_MESSAGE_BYTES, 'history_worker_reply_too_large');
  } catch (error) {
    if (isHistoryError(error)) return fail(error, false);
    return fail(new HistoryError('history_worker_task_failed'), true);
  }
  const retiring = closing();
  post({ v: HISTORY_WORKER_PROTOCOL, type: 'done', id: current.id, payload: bytes, retiring });
  return retiring;
}

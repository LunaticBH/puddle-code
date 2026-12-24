/**
 * The history worker's task registry (memory and history, roadmap D17). A
 * worker is a fresh process at each cold start, so whatever its entry
 * evaluates is paid before the first reply. The registry names each task and
 * loads its module, contract and dependencies only when a request first names
 * it, so a start evaluates only what its first task needs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  defineContract,
  type HistoryTask,
  type HistoryTaskEntry,
} from '../../../src/history/worker/contract.js';
import type { HistoryWorkerPort } from '../../../src/history/worker/port.js';
import {
  decodePayload,
  encodePayload,
  HISTORY_MESSAGE_BYTES,
  HISTORY_WORKER_PROTOCOL,
  type FromWorker,
} from '../../../src/history/worker/protocol.js';
import { runHistoryWorker } from '../../../src/history/worker/runner.js';

const echoContract = defineContract({
  name: 'test-echo',
  input: z.object({ text: z.string() }).strict(),
  output: z.string(),
  progress: z.never(),
});

const echo: HistoryTask = {
  contract: echoContract as HistoryTask['contract'],
  run: async (input) => (input as { text: string }).text,
};

/** Every module that holds a task's code or its contract, relative to this file. */
const TASK_MODULES = [
  '../../../src/history/worker/tasks/self-test.js',
  '../../../src/history/worker/tasks/import-read.js',
  '../../../src/history/worker/tasks/import.js',
  '../../../src/history/worker/tasks/archive.js',
  '../../../src/history/worker/tasks/history-index.js',
  '../../../src/history/worker/tasks/continue.js',
  '../../../src/history/worker/tasks/contracts.js',
  '../../../src/history/worker/tasks/index-contracts.js',
  '../../../src/history/worker/tasks/continue-contracts.js',
] as const;

const REGISTRY = '../../../src/history/worker/tasks/index.js';

afterEach(() => {
  for (const path of TASK_MODULES) vi.doUnmock(path);
  vi.resetModules();
});

/** Records which task modules are evaluated, from now until the modules are reset. */
function watchTaskModules(): string[] {
  const evaluated: string[] = [];
  for (const path of TASK_MODULES) {
    vi.doMock(path, async (importOriginal) => {
      evaluated.push(path.split('/').pop()!);
      return importOriginal();
    });
  }
  return evaluated;
}

describe('the task registry', () => {
  it('evaluates no task or contract module until a request names it', async () => {
    vi.resetModules();
    const evaluated = watchTaskModules();
    const { HISTORY_TASKS, beforeHistoryTask } = (await import(REGISTRY)) as {
      HISTORY_TASKS: readonly HistoryTaskEntry[];
      beforeHistoryTask: (name: string) => void;
    };
    beforeHistoryTask('archive-list');
    beforeHistoryTask('import');
    expect(evaluated).toEqual([]);
    expect(HISTORY_TASKS.length).toBe(15);
  });

  it('loads only the module of the task a request names', async () => {
    vi.resetModules();
    const evaluated = watchTaskModules();
    const { HISTORY_TASKS } = (await import(REGISTRY)) as {
      HISTORY_TASKS: readonly HistoryTaskEntry[];
    };
    const entry = HISTORY_TASKS.find((task) => nameOf(task) === 'history-index-close');
    expect(entry && 'load' in entry).toBe(true);
    if (!entry || !('load' in entry)) return;
    const task = await entry.load();
    expect(task.contract.name).toBe('history-index-close');
    expect([...evaluated].sort()).toEqual(['history-index.js', 'index-contracts.js']);
  });

  it('names every task as its contract does, once', async () => {
    vi.resetModules();
    const { HISTORY_TASKS } = (await import(REGISTRY)) as {
      HISTORY_TASKS: readonly HistoryTaskEntry[];
    };
    const names = HISTORY_TASKS.map(nameOf);
    expect(new Set(names).size).toBe(names.length);
    for (const entry of HISTORY_TASKS) {
      const task = 'load' in entry ? await entry.load() : entry;
      expect(task.contract.name).toBe(nameOf(entry));
    }
  });
});

describe('the runner with lazily loaded tasks', () => {
  it('loads a task when a request first names it, and only once', async () => {
    let loads = 0;
    const worker = fakeWorker([
      {
        name: echoContract.name,
        load: async () => {
          loads++;
          return echo;
        },
      },
      { name: 'test-never', load: () => Promise.reject(new Error('never named')) },
    ]);
    expect(loads).toBe(0);
    expect(await worker.run(1, echoContract.name, { text: 'one' })).toEqual({
      type: 'done',
      value: 'one',
      retiring: false,
    });
    expect(await worker.run(2, echoContract.name, { text: 'two' })).toEqual({
      type: 'done',
      value: 'two',
      retiring: false,
    });
    expect(loads).toBe(1);
    expect(worker.closed()).toBe(false);
  });

  it('fails the request and retires the worker when a task module cannot load', async () => {
    const worker = fakeWorker([
      { name: 'test-broken', load: () => Promise.reject(new Error('cannot load')) },
    ]);
    expect(await worker.run(1, 'test-broken', {})).toEqual({
      type: 'failed',
      code: 'history_worker_task_failed',
      retiring: true,
    });
    expect(worker.closed()).toBe(true);
  });

  it('fails the request and retires the worker when a module holds another task', async () => {
    const worker = fakeWorker([{ name: 'test-misnamed', load: async () => echo }]);
    expect(await worker.run(1, 'test-misnamed', { text: 'x' })).toEqual({
      type: 'failed',
      code: 'history_worker_task_failed',
      retiring: true,
    });
    expect(worker.closed()).toBe(true);
  });

  it('answers an unknown task without loading anything', async () => {
    let loads = 0;
    const worker = fakeWorker([
      {
        name: 'test-known',
        load: () => {
          loads++;
          return Promise.reject(new Error('not this one'));
        },
      },
    ]);
    expect(await worker.run(1, 'test-unknown', {})).toEqual({
      type: 'failed',
      code: 'history_worker_bad_message',
      retiring: false,
    });
    expect(loads).toBe(0);
  });
});

function nameOf(entry: HistoryTaskEntry): string {
  return 'load' in entry ? entry.name : entry.contract.name;
}

type Outcome =
  | { type: 'done'; value: unknown; retiring: boolean }
  | { type: 'failed'; code: string; retiring: boolean };

/** Runs the real runner in this process on a port the test holds. */
function fakeWorker(tasks: readonly HistoryTaskEntry[]) {
  let deliver: (message: unknown) => void = () => {};
  let closed = false;
  const waiting = new Map<number, (outcome: Outcome) => void>();
  const port: HistoryWorkerPort = {
    onMessage(listener) {
      deliver = listener;
    },
    post(message) {
      const reply = message as FromWorker;
      if (reply.type === 'progress') return;
      const settle = waiting.get(reply.id);
      waiting.delete(reply.id);
      settle?.(
        reply.type === 'done'
          ? {
              type: 'done',
              value: decodePayload(reply.payload, HISTORY_MESSAGE_BYTES),
              retiring: reply.retiring,
            }
          : { type: 'failed', code: reply.error.code, retiring: reply.retiring },
      );
    },
    close() {
      closed = true;
    },
    onLost() {},
  };
  runHistoryWorker(
    tasks,
    () => {},
    () => {},
    port,
  );
  return {
    async run(id: number, task: string, input: unknown): Promise<Outcome> {
      const outcome = new Promise<Outcome>((resolve) => waiting.set(id, resolve));
      deliver({
        v: HISTORY_WORKER_PROTOCOL,
        type: 'run',
        id,
        task,
        payload: encodePayload(input, HISTORY_MESSAGE_BYTES, 'history_worker_input_too_large'),
      });
      const settled = await outcome;
      // The runner frees itself (or ends) just after it posts, as a real channel would see.
      await new Promise((resolve) => setImmediate(resolve));
      return settled;
    },
    closed: () => closed,
  };
}

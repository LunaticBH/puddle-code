import { threadId } from 'node:worker_threads';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { HistoryError } from '../../../src/history/errors.js';
import { historyWorkerEntry } from '../../../src/history/worker/entry-path.js';
import { HISTORY_MESSAGE_BYTES } from '../../../src/history/worker/protocol.js';
import { HISTORY_WORKER_THREADS } from '../../../src/history/worker/pool.js';
import { selfTestContract } from '../../../src/history/worker/tasks/contracts.js';
import { historyWorkerHarness, manualClock } from '../../helpers/history-worker.js';
import {
  bigReplyContract,
  echoContract,
  exitContract,
  outOfMemoryContract,
  spinContract,
  threadIdContract,
  throwContract,
  throwHoldingTimerContract,
  untilCancelledContract,
} from '../../helpers/history-worker-tasks.js';
import { expectLoopDelayGate, gateLoopDelay, judgeLoopDelay } from '../../helpers/loop-delay.js';
import { smokeHistoryWorker } from '../../../../../scripts/lib/history-worker-smoke.mjs';

const harness = historyWorkerHarness();

async function rejection(promise: Promise<unknown>): Promise<HistoryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HistoryError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

/**
 * Active handles and requests by type, without the test runner's own timers,
 * pipes and pending pipe writes, which come and go during a run. A worker thread and its port do
 * not appear in this list at all (checked on Node 24), so a thread's end is
 * shown by its `exit` event and the host's own count, and this list shows no
 * file, socket or request was left behind.
 */
function resources(): string[] {
  return process
    .getActiveResourcesInfo()
    .filter(
      (type) =>
        !['Timeout', 'Immediate', 'PipeWrap', 'TTYWrap', 'SimpleWriteWrap', 'WriteWrap'].includes(
          type,
        ),
    )
    .sort();
}

/** Resolves with the next thread's end. */
function nextExit(): {
  onExit: (end: string, id: number) => void;
  exited: Promise<{ end: string; id: number }>;
} {
  let resolve!: (value: { end: string; id: number }) => void;
  const exited = new Promise<{ end: string; id: number }>((r) => (resolve = r));
  return { onExit: (end, id) => resolve({ end, id }), exited };
}

describe('history worker', () => {
  it('opens better-sqlite3 and yauzl inside the worker and runs a statement there', async () => {
    const pool = harness.pool({ entry: harness.product });
    const result = await pool.run('a1b2c3d4e5', selfTestContract, {});
    expect(result.sqlite).toMatch(/^3\.\d+\.\d+$/);
    expect(result.fts5).toBe(true);
    expect(result.zip).toBe(true);
    expect(result.threadId).not.toBe(threadId);
  });

  it('passes the archive smoke check: the bundle self-tests and its process exits by itself', () => {
    // The same check scripts/build-tarball.mjs runs on the staged bundle with the staged Node.
    const line = smokeHistoryWorker(harness.product, process.execPath, { timeoutMs: 30_000 });
    expect(line).toMatch(/^puddle history worker ok sqlite 3\.\d+\.\d+$/);
  });

  it('starts on the first request and leaves no thread, handle or timer after the idle period', async () => {
    const clock = manualClock();
    const exit = nextExit();
    const before = resources();
    const pool = harness.pool({ clock, idleMs: 1_000, onExit: exit.onExit });
    expect(pool.threads()).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(resources()).toEqual(before);

    const worker = await pool.run('a1b2c3d4e5', threadIdContract, {});
    expect(pool.threads()).toBe(1);
    expect(clock.pending()).toBe(1); // the idle timer, armed only while the thread is idle

    clock.advance(999);
    expect(pool.threads()).toBe(1);
    clock.advance(1);
    const { end, id } = await exit.exited;
    expect(end).toBe('closed');
    expect(id).toBe(worker);
    expect(pool.threads()).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(resources()).toEqual(before);
  });

  it('keeps one thread for a burst of requests and restarts it after the idle end', async () => {
    const clock = manualClock();
    const exit = nextExit();
    const pool = harness.pool({ clock, idleMs: 1_000, onExit: exit.onExit });
    const first = await pool.run('a1b2c3d4e5', threadIdContract, {});
    clock.advance(500);
    expect(await pool.run('a1b2c3d4e5', threadIdContract, {})).toBe(first);
    clock.advance(500);
    expect(pool.threads()).toBe(1); // the second request reset the idle period
    clock.advance(500);
    await exit.exited;
    const second = await pool.run('a1b2c3d4e5', threadIdContract, {});
    expect(second).not.toBe(first);
  });

  it('runs one worker per profile', async () => {
    const pool = harness.pool();
    const [a, b] = await Promise.all([
      pool.run('aaaaaaaaaa', threadIdContract, {}),
      pool.run('bbbbbbbbbb', threadIdContract, {}),
    ]);
    expect(a).not.toBe(b);
    expect(pool.threads()).toBe(2);
  });

  it('keeps at most the cap of live threads, closing an idle one early and never a running one (X2, F20)', async () => {
    const pool = harness.pool({ threads: 2, idleMs: 60_000 });
    const a = new AbortController();
    const started: string[] = [];
    // Profile A runs until cancelled, profile B ends a task and stays warm.
    const running = pool.run(
      'aaaaaaaaaa',
      untilCancelledContract,
      {},
      {
        signal: a.signal,
        onProgress: () => started.push('a'),
      },
    );
    await vi.waitFor(() => expect(started).toEqual(['a']));
    const warm = await pool.run('bbbbbbbbbb', threadIdContract, {});
    expect(pool.threads()).toBe(2);

    // Profile C needs a slot: B's idle thread is closed early, A keeps running.
    const third = await pool.run('cccccccccc', threadIdContract, {});
    expect(third).not.toBe(warm);
    expect(pool.threads()).toBeLessThanOrEqual(2);

    // With A and C both busy, B waits in its own queue rather than starting a third thread.
    const c = new AbortController();
    const cStarted: string[] = [];
    const cRunning = pool.run(
      'cccccccccc',
      untilCancelledContract,
      {},
      {
        signal: c.signal,
        onProgress: () => cStarted.push('c'),
      },
    );
    await vi.waitFor(() => expect(cStarted).toEqual(['c']));
    let bStarted = false;
    const waiting = pool.run(
      'bbbbbbbbbb',
      threadIdContract,
      {},
      { onStart: () => (bStarted = true) },
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(bStarted).toBe(false);
    expect(pool.threads()).toBe(2);

    // A running task is never ended to make room: B starts once C ends.
    c.abort();
    await cRunning.catch(() => undefined);
    expect(await waiting).not.toBe(warm);
    expect(bStarted).toBe(true);
    expect(pool.threads()).toBeLessThanOrEqual(2);
    a.abort();
    await running.catch(() => undefined);
    expect(HISTORY_WORKER_THREADS).toBe(2);
  });

  it('keeps one thread for short tasks: a second long task waits while a third profile reads (X2 review)', async () => {
    const pool = harness.pool({ threads: 2, idleMs: 60_000 });
    // The same task as `untilCancelledContract`, declared long as an import is.
    const longTask = { ...untilCancelledContract, long: true };
    const a = new AbortController();
    const b = new AbortController();
    const started: string[] = [];
    // Both end cancelled: caught here, so a failed assertion leaves no unhandled rejection.
    const aRunning = pool
      .run('aaaaaaaaaa', longTask, {}, { signal: a.signal, onProgress: () => started.push('a') })
      .catch(() => undefined);
    await vi.waitFor(() => expect(started).toEqual(['a']));
    const bRunning = pool
      .run('bbbbbbbbbb', longTask, {}, { signal: b.signal, onProgress: () => started.push('b') })
      .catch(() => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    // Profile C's read is served at once, while B's import waits for A's to end.
    let read = false;
    const cRead = pool.run('cccccccccc', threadIdContract, {}).then((id) => {
      read = true;
      return id;
    });
    await vi.waitFor(() => expect(read).toBe(true), { timeout: 5_000 });
    expect(typeof (await cRead)).toBe('number');
    expect(started).toEqual(['a']);
    expect(pool.threads()).toBeLessThanOrEqual(2);

    // B starts once A ends, and C still reads beside it.
    a.abort();
    await aRunning;
    await vi.waitFor(() => expect(started).toEqual(['a', 'b']));
    expect(typeof (await pool.run('cccccccccc', threadIdContract, {}))).toBe('number');
    b.abort();
    await bRunning;
  });

  it('closes a warm thread that next wants a long task while the long slot is taken, so reads still run (X2 review)', async () => {
    const pool = harness.pool({ threads: 2, idleMs: 60_000 });
    const longTask = { ...untilCancelledContract, long: true };
    const a = new AbortController();
    const b = new AbortController();
    const started: string[] = [];
    const aRunning = pool
      .run('aaaaaaaaaa', longTask, {}, { signal: a.signal, onProgress: () => started.push('a') })
      .catch(() => undefined);
    await vi.waitFor(() => expect(started).toEqual(['a']));
    // B's short task warms the second thread, then B asks for a long one.
    await pool.run('bbbbbbbbbb', threadIdContract, {});
    expect(pool.threads()).toBe(2);
    const bRunning = pool
      .run('bbbbbbbbbb', longTask, {}, { signal: b.signal, onProgress: () => started.push('b') })
      .catch(() => undefined);
    await vi.waitFor(() => expect(pool.threads()).toBe(1));
    let read = false;
    const cRead = pool.run('cccccccccc', threadIdContract, {}).then((id) => {
      read = true;
      return id;
    });
    await vi.waitFor(() => expect(read).toBe(true), { timeout: 5_000 });
    expect(typeof (await cRead)).toBe('number');
    expect(started).toEqual(['a']);
    a.abort();
    await aRunning;
    await vi.waitFor(() => expect(started).toEqual(['a', 'b']));
    b.abort();
    await bRunning;
  });

  it('keeps the calling thread within the loop-delay gate while the worker blocks, and the gate catches a block on the calling thread', async (context) => {
    const blocked = await gateLoopDelay(async () => {
      const end = performance.now() + 100;
      while (performance.now() < end) {
        // A synchronous 100 ms loop on the calling thread.
      }
    });
    console.log(`calling thread blocked: ${blocked.verdict.summary}`);
    if (blocked.verdict.status === 'inconclusive') {
      context.skip(`the idle baseline breaks the gate: ${blocked.verdict.summary}`);
    }
    expect(blocked.verdict.status).toBe('fail');

    const pool = harness.pool();
    await pool.run('a1b2c3d4e5', threadIdContract, {}); // start the thread outside the measurement
    const inWorker = await gateLoopDelay(() => pool.run('a1b2c3d4e5', spinContract, { ms: 100 }));
    console.log(`worker blocked: ${inWorker.verdict.summary}`);
    expect(inWorker.result).toBeGreaterThan(0);
    expectLoopDelayGate(inWorker.verdict, (note) => context.skip(note));
  });

  it('rejects a task that throws with a typed error, without its text, and starts a new worker next', async () => {
    const pool = harness.pool();
    const first = await pool.run('a1b2c3d4e5', threadIdContract, {});
    const error = await rejection(pool.run('a1b2c3d4e5', throwContract, {}));
    expect(error.code).toBe('history_worker_task_failed');
    expect(error.message).not.toContain('must not cross');
    const next = await pool.run('a1b2c3d4e5', threadIdContract, {});
    expect(next).not.toBe(first);
  });

  it('terminates a retiring thread that does not exit after the drain deadline, so the queue moves on', async () => {
    const clock = manualClock();
    const exit = nextExit();
    const pool = harness.pool({ clock, drainMs: 1_000, onExit: exit.onExit });
    const first = await pool.run('a1b2c3d4e5', threadIdContract, {});
    const failing = pool.run('a1b2c3d4e5', throwHoldingTimerContract, {});
    const queued = pool.run('a1b2c3d4e5', threadIdContract, {});
    expect((await rejection(failing)).code).toBe('history_worker_task_failed');
    // The thread's timer keeps it alive after it closes its port: only the deadline ends it.
    expect(clock.pending()).toBe(1);
    clock.advance(1_000);
    expect((await exit.exited).id).toBe(first);
    const next = await queued;
    expect(next).not.toBe(first);
  });

  it('rejects the pending requests of a worker that exits early and starts a new worker next', async () => {
    const pool = harness.pool();
    const first = await pool.run('a1b2c3d4e5', threadIdContract, {});
    const exiting = pool.run('a1b2c3d4e5', exitContract, {});
    const queued = pool.run('a1b2c3d4e5', echoContract, { text: 'queued' });
    const error = await rejection(exiting);
    expect(error.code).toBe('history_worker_failed');
    expect(error.details.reason).toBe('exited');
    expect((await rejection(queued)).code).toBe('history_worker_failed');
    const next = await pool.run('a1b2c3d4e5', threadIdContract, {});
    expect(next).not.toBe(first);
  });

  it('rejects a worker that runs out of memory and keeps the daemon running', async () => {
    const pool = harness.pool({
      resourceLimits: { maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 4 },
    });
    const error = await rejection(pool.run('a1b2c3d4e5', outOfMemoryContract, {}));
    expect(error.code).toBe('history_worker_failed');
    expect(error.details.reason).toBe('out_of_memory');
    expect(await pool.run('a1b2c3d4e5', echoContract, { text: 'after' })).toBe('after');
  });

  it('refuses work beyond the queue limit with a typed busy error', async () => {
    const pool = harness.pool({ queueLimit: 2 });
    const controller = new AbortController();
    let started!: () => void;
    const running = pool.run(
      'a1b2c3d4e5',
      untilCancelledContract,
      {},
      { signal: controller.signal, onProgress: () => started() },
    );
    await new Promise<void>((resolve) => (started = resolve));
    const queued = [
      pool.run('a1b2c3d4e5', echoContract, { text: 'one' }),
      pool.run('a1b2c3d4e5', echoContract, { text: 'two' }),
    ];
    expect((await rejection(pool.run('a1b2c3d4e5', echoContract, { text: 'three' }))).code).toBe(
      'history_busy',
    );
    controller.abort();
    expect((await rejection(running)).code).toBe('history_worker_cancelled');
    expect(await Promise.all(queued)).toEqual(['one', 'two']);
  });

  it('calls onStart once, when a request leaves the queue for the thread, and never for a withdrawn one', async () => {
    const pool = harness.pool();
    const blocker = new AbortController();
    let started!: () => void;
    const blockerStarts: number[] = [];
    const blocking = pool.run(
      'a1b2c3d4e5',
      untilCancelledContract,
      {},
      {
        signal: blocker.signal,
        onStart: () => blockerStarts.push(1),
        onProgress: () => started(),
      },
    );
    await new Promise<void>((resolve) => (started = resolve));
    expect(blockerStarts).toEqual([1]);
    const starts: string[] = [];
    const withdrawn = new AbortController();
    const gone = pool.run(
      'a1b2c3d4e5',
      echoContract,
      { text: 'gone' },
      { signal: withdrawn.signal, onStart: () => starts.push('gone') },
    );
    const waiting = pool.run(
      'a1b2c3d4e5',
      echoContract,
      { text: 'waiting' },
      { onStart: () => starts.push('waiting') },
    );
    withdrawn.abort();
    expect((await rejection(gone)).code).toBe('history_worker_cancelled');
    expect(starts).toEqual([]);
    blocker.abort();
    expect((await rejection(blocking)).code).toBe('history_worker_cancelled');
    expect(await waiting).toBe('waiting');
    expect(starts).toEqual(['waiting']);
  });

  it('refuses a reply or an input over the message bound, never cutting it', async () => {
    const pool = harness.pool();
    const error = await rejection(
      pool.run('a1b2c3d4e5', bigReplyContract, { bytes: HISTORY_MESSAGE_BYTES + 1 }),
    );
    expect(error.code).toBe('history_worker_reply_too_large');
    expect(await pool.run('a1b2c3d4e5', bigReplyContract, { bytes: 1024 })).toHaveLength(1024);
    const tooLarge = await rejection(
      pool.run('a1b2c3d4e5', echoContract, { text: 'x'.repeat(HISTORY_MESSAGE_BYTES) }),
    );
    expect(tooLarge.code).toBe('history_worker_input_too_large');
  });

  it('drains: resolves only after the exit event, cancels the running task, and refuses later work', async () => {
    const exit = nextExit();
    let exited = false;
    const pool = harness.pool({
      onExit: (end, id) => {
        exited = true;
        exit.onExit(end, id);
      },
    });
    let started!: () => void;
    const running = pool.run(
      'a1b2c3d4e5',
      untilCancelledContract,
      {},
      {
        onProgress: () => started(),
      },
    );
    await new Promise<void>((resolve) => (started = resolve));
    const runningError = rejection(running);
    const queuedError = rejection(pool.run('a1b2c3d4e5', echoContract, { text: 'queued' }));
    const drained = pool.drain().then(() => exited);
    expect(await drained).toBe(true);
    expect((await runningError).code).toBe('history_worker_cancelled');
    expect((await queuedError).code).toBe('history_worker_draining');
    expect(pool.threads()).toBe(0);
    expect((await rejection(pool.run('a1b2c3d4e5', echoContract, { text: 'late' }))).code).toBe(
      'history_worker_draining',
    );
  });

  it('drains one profile: refuses that profile while its thread ends, leaves the others, then starts afresh', async () => {
    const exit = nextExit();
    const pool = harness.pool({ onExit: exit.onExit });
    const first = await pool.run('aaaaaaaaaa', threadIdContract, {});
    const other = await pool.run('bbbbbbbbbb', threadIdContract, {});
    const drained = pool.drainProfile('aaaaaaaaaa');
    // While the profile's thread ends (as before its folder is removed), nothing may reopen it.
    expect((await rejection(pool.run('aaaaaaaaaa', echoContract, { text: 'early' }))).code).toBe(
      'history_worker_draining',
    );
    await drained;
    expect((await exit.exited).id).toBe(first);
    expect(pool.threads()).toBe(1);
    expect(await pool.run('bbbbbbbbbb', threadIdContract, {})).toBe(other);
    const fresh = await pool.run('aaaaaaaaaa', threadIdContract, {});
    expect(fresh).not.toBe(first);
    expect(pool.threads()).toBe(2);
  });

  it('gives a thread up once its running and queued work has finished, cancelling none of it (M8b review)', async () => {
    // The idle timer never fires: only the release ends the thread.
    const pool = harness.pool({ clock: manualClock() });
    const first = await pool.run('aaaaaaaaaa', threadIdContract, {});
    const controller = new AbortController();
    let started = false;
    const running = pool
      .run(
        'aaaaaaaaaa',
        untilCancelledContract,
        {},
        { signal: controller.signal, onProgress: () => (started = true) },
      )
      .catch((error: unknown) => error);
    const queued = pool.run('aaaaaaaaaa', echoContract, { text: 'queued' });
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 20_000 });
    let released = false;
    const releasing = pool.releaseWhenIdle('aaaaaaaaaa').then(() => (released = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(released).toBe(false);
    expect(pool.threads()).toBe(1);
    // The running task ends by its own caller, and the queued one still runs on the same thread.
    controller.abort();
    expect(((await running) as HistoryError).code).toBe('history_worker_cancelled');
    expect(await queued).toBe('queued');
    await releasing;
    expect(pool.threads()).toBe(0);
    expect(await pool.run('aaaaaaaaaa', threadIdContract, {})).not.toBe(first);
    // A profile with no thread has nothing to give up.
    await pool.releaseWhenIdle('bbbbbbbbbb');
  });

  it('cancels a running task at its next boundary, and a queued or already aborted request at once', async () => {
    const pool = harness.pool();
    const controller = new AbortController();
    const running = pool.run(
      'a1b2c3d4e5',
      untilCancelledContract,
      {},
      {
        signal: controller.signal,
        onProgress: () => controller.abort(),
      },
    );
    expect((await rejection(running)).code).toBe('history_worker_cancelled');

    const blocker = new AbortController();
    let started!: () => void;
    const blocking = pool.run(
      'a1b2c3d4e5',
      untilCancelledContract,
      {},
      {
        signal: blocker.signal,
        onProgress: () => started(),
      },
    );
    await new Promise<void>((resolve) => (started = resolve));
    const queuedController = new AbortController();
    const queued = pool.run(
      'a1b2c3d4e5',
      echoContract,
      { text: 'never' },
      {
        signal: queuedController.signal,
      },
    );
    queuedController.abort();
    expect((await rejection(queued)).code).toBe('history_worker_cancelled');
    blocker.abort();
    expect((await rejection(blocking)).code).toBe('history_worker_cancelled');

    const aborted = new AbortController();
    aborted.abort();
    const fresh = harness.pool();
    expect(
      (
        await rejection(
          fresh.run('a1b2c3d4e5', echoContract, { text: 'x' }, { signal: aborted.signal }),
        )
      ).code,
    ).toBe('history_worker_cancelled');
    expect(fresh.threads()).toBe(0);
    // The worker is still usable after cancellations.
    expect(await pool.run('a1b2c3d4e5', echoContract, { text: 'still here' })).toBe('still here');
  });

  it('refuses to start TypeScript source as a worker', async () => {
    const pool = harness.pool({ entry: undefined });
    // Under vitest the default entry is the source layout, which needs a build first.
    expect((await rejection(pool.run('a1b2c3d4e5', echoContract, { text: 'x' }))).code).toBe(
      'history_worker_unavailable',
    );
    expect(pool.threads()).toBe(0);
  });
});

describe('loop-delay gate rule', () => {
  const delay = (p50Ms: number, p99Ms: number, maxMs: number) => ({
    p50Ms,
    p99Ms,
    maxMs,
    samples: 40,
  });
  const linuxIdle = delay(0.1, 0.5, 0.8);
  const windowsIdle = delay(14.6, 15.4, 15.6);

  it('passes work within the gate and fails work past it on a quiet machine', () => {
    expect(judgeLoopDelay(linuxIdle, delay(0.1, 3, 12), linuxIdle).status).toBe('pass');
    expect(judgeLoopDelay(linuxIdle, delay(0.1, 17, 20), linuxIdle).status).toBe('fail');
    expect(judgeLoopDelay(linuxIdle, delay(0.1, 2, 51), linuxIdle).status).toBe('fail');
  });

  it('takes the timer floor off, so a Windows tick is not counted as delay and a stall still is', () => {
    const tickOnly = judgeLoopDelay(windowsIdle, delay(14.6, 16.2, 30), windowsIdle);
    expect(tickOnly.floorMs).toBe(14.6);
    expect(tickOnly.status).toBe('pass');
    expect(judgeLoopDelay(windowsIdle, delay(14.6, 100.9, 100.9), windowsIdle).status).toBe('fail');
  });

  it('is inconclusive, never passing or failing, when an idle baseline alone breaks the gate', () => {
    const busy = delay(0.1, 40, 120);
    const verdict = judgeLoopDelay(busy, delay(0.1, 30, 90), linuxIdle);
    expect(verdict.status).toBe('inconclusive');
    expect(verdict.summary).toContain('idle before p99 40.0 ms');
    const skipped: string[] = [];
    expectLoopDelayGate(verdict, (note) => {
      skipped.push(note);
    });
    expect(skipped[0]).toMatch(/idle baseline alone breaks/);
    expect(() => expectLoopDelayGate(judgeLoopDelay(linuxIdle, busy, linuxIdle), () => {})).toThrow(
      /quiet machine/,
    );
  });
});

describe('history worker entry resolution', () => {
  const root = process.platform === 'win32' ? 'C:\\puddle' : '/puddle';
  const url = (...parts: string[]) => pathToFileURL(join(root, ...parts));
  const existing =
    (...files: string[][]) =>
    (path: string) =>
      files.some((parts) => join(root, ...parts) === path);

  it('finds the bundle beside the daemon bundle in a host archive', () => {
    const exists = existing(['daemon', 'history-worker.mjs'], ['daemon', 'puddled.mjs']);
    expect(historyWorkerEntry(url('daemon', 'puddled.mjs'), exists)).toEqual({
      layout: 'bundle',
      path: join(root, 'daemon', 'history-worker.mjs'),
    });
  });

  it('finds entry.js beside entry-path.js in the tsc output', () => {
    const exists = existing(['dist', 'history', 'worker', 'entry.js']);
    expect(historyWorkerEntry(url('dist', 'history', 'worker', 'entry-path.js'), exists)).toEqual({
      layout: 'dist',
      path: join(root, 'dist', 'history', 'worker', 'entry.js'),
    });
  });

  it('reports the TypeScript entry under vitest, which must be built before it runs', () => {
    expect(
      historyWorkerEntry(url('src', 'history', 'worker', 'entry-path.ts'), () => false),
    ).toEqual({ layout: 'source', path: join(root, 'src', 'history', 'worker', 'entry.ts') });
  });

  it('finds nothing when no entry is beside the module', () => {
    expect(historyWorkerEntry(url('daemon', 'puddled.mjs'), () => false)).toBeNull();
    expect(
      historyWorkerEntry(url('dist', 'history', 'worker', 'entry-path.js'), () => false),
    ).toBeNull();
  });
});

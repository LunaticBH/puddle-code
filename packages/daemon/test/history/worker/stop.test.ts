/**
 * Stopping a history worker can never take puddled down (memory and history,
 * roadmap D17, 2026-12-23). A worker is its own process: a worker stuck in
 * native code is killed after the drain deadline, which cannot touch the
 * daemon's heap, and a worker whose daemon has gone ends too. A separate file,
 * so a crash of the test process cannot hide the other files' results.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { HistoryError } from '../../../src/history/errors.js';
import { selfTestContract } from '../../../src/history/worker/tasks/contracts.js';
import { indexOpenContract } from '../../../src/history/worker/tasks/index-contracts.js';
import { indexWorld } from '../../helpers/history-index.js';
import { HISTORY_BUILD_ALIAS, historyWorkerHarness } from '../../helpers/history-worker.js';
import { expectLoopDelayGate, gateLoopDelay, LOOP_DELAY_GATE } from '../../helpers/loop-delay.js';
import {
  echoContract,
  lateBigReplyContract,
  limitsContract,
  sqliteSpinContract,
  untilCancelledContract,
} from '../../helpers/history-worker-tasks.js';

const harness = historyWorkerHarness();
const daemon = fileURLToPath(new URL('../../../', import.meta.url));

async function rejection(promise: Promise<unknown>): Promise<HistoryError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HistoryError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

/** Whether a process with this id exists. Reads only: signal 0 sends nothing. */
function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

describe('stopping a history worker', () => {
  it(
    'stops a worker stuck inside one long SQLite statement, and the daemon lives on',
    { timeout: 60_000 },
    async () => {
      const pool = harness.pool({ drainMs: 200 });
      let started = false;
      // About 18 s of SQLite on the machine this was written on: far past the deadline.
      const stuck = rejection(
        pool.run(
          'a1b2c3d4e5',
          sqliteSpinContract,
          { rows: 100_000_000 },
          { onProgress: () => (started = true) },
        ),
      );
      await vi.waitFor(() => expect(started).toBe(true), { timeout: 20_000, interval: 10 });
      const t0 = performance.now();
      await pool.drainProfile('a1b2c3d4e5');
      const drainMs = performance.now() - t0;
      console.log(`drain of a worker inside a SQLite statement: ${drainMs.toFixed(0)} ms`);
      expect(drainMs).toBeLessThan(5_000);
      const error = await stuck;
      expect(error.code).toBe('history_worker_failed');
      expect(await pool.run('a1b2c3d4e5', echoContract, { text: 'after' })).toBe('after');
    },
  );

  it('runs a worker as its own process', async () => {
    const pool = harness.pool({ entry: harness.product });
    const result = await pool.run('a1b2c3d4e5', selfTestContract, {});
    expect(result.pid).not.toBe(process.pid);
    expect(Number.isSafeInteger(result.workerId) && result.workerId > 0).toBe(true);
  });

  it('starts no thread in puddled, and the worker code starts no process', async () => {
    const src = join(daemon, 'src');
    const threads: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(ts|mts|js|mjs)$/.test(entry.name)) {
          if (/['"](node:)?worker_threads['"]/.test(readFileSync(path, 'utf8'))) {
            threads.push(relative(src, path).split(sep).join('/'));
          }
        }
      }
    };
    walk(src);
    expect(threads).toEqual([]);

    // Everything a worker loads, except the module that starts workers.
    const bundled = await build({
      entryPoints: [
        join(src, 'history/worker/runner.ts'),
        join(src, 'history/worker/port.ts'),
        join(src, 'history/worker/tasks/index.ts'),
      ],
      bundle: true,
      write: false,
      metafile: true,
      outdir: join(daemon, 'node_modules', '.history-worker-metafile'),
      platform: 'node',
      target: 'node22',
      format: 'esm',
      external: ['better-sqlite3'],
      alias: HISTORY_BUILD_ALIAS,
      logLevel: 'silent',
    });
    const processes: string[] = [];
    for (const [file, input] of Object.entries(bundled.metafile.inputs)) {
      for (const imported of input.imports) {
        if (/^(node:)?child_process$/.test(imported.path)) processes.push(file);
      }
    }
    expect(processes).toEqual([]);
  });

  it('keeps the memory and stack limits a worker had as a thread', async () => {
    const pool = harness.pool();
    const limits = await pool.run('a1b2c3d4e5', limitsContract, {});
    const mib = limits.heapLimit / (1024 * 1024);
    console.log(`worker heap limit ${mib.toFixed(0)} MiB, recursion depth ${limits.depth}`);
    expect(mib).toBeGreaterThanOrEqual(256);
    expect(mib).toBeLessThanOrEqual(400);
    expect(limits.depth).toBeGreaterThan(40_000);
  });

  it('delivers a large reply the worker posts just before it ends for a drain', async () => {
    const pool = harness.pool();
    const bytes = 3 * 1024 * 1024;
    let started = false;
    const reply = pool.run(
      'a1b2c3d4e5',
      lateBigReplyContract,
      { bytes, waitMs: 300 },
      { onProgress: () => (started = true) },
    );
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 20_000, interval: 10 });
    // The task ignores the drain's cancel, replies in full and the worker then ends.
    await pool.drainProfile('a1b2c3d4e5');
    const text = await reply;
    expect(text).toHaveLength(bytes);
  });

  it('ends a worker whose daemon has gone', { timeout: 30_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-history-orphan-'));
    const exitFile = join(dir, 'exit-code');
    // On Windows the worker sits inside one long SQLite statement, which a
    // closed channel cannot reach: only the kill-on-close job ends it within
    // the wait. On POSIX there is no such job, and the worker must notice its
    // channel close and end by itself.
    const mode = process.platform === 'win32' ? 'native' : 'cancellable';
    const daemonStandIn = spawn(process.execPath, [harness.orphan, harness.test, mode], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PUDDLE_TEST_HISTORY_EXIT_FILE: exitFile },
    });
    let out = '';
    daemonStandIn.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    daemonStandIn.stderr.resume();
    const ended = new Promise<void>((resolve) => daemonStandIn.once('close', () => resolve()));
    try {
      await vi.waitFor(() => expect(out).toMatch(/pid \d+\nrunning\n/), {
        timeout: 20_000,
        interval: 20,
      });
      const pid = Number(/pid (\d+)/.exec(out)![1]);
      expect(exists(pid)).toBe(true);
      daemonStandIn.kill('SIGKILL');
      await ended;
      await vi.waitFor(() => expect(exists(pid)).toBe(false), { timeout: 5_000, interval: 20 });
      if (process.platform !== 'win32') {
        // It ended by itself, cancelling its task, not by a crash.
        await vi.waitFor(() => expect(existsSync(exitFile)).toBe(true), { timeout: 5_000 });
        expect(readFileSync(exitFile, 'utf8')).toBe('0');
      }
    } finally {
      // Only the stand-in this test started, by its own handle.
      daemonStandIn.kill('SIGKILL');
      await ended;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Windows delivers no SIGTERM to another process: process.kill ends it at once.
  it.skipIf(process.platform === 'win32')(
    'treats SIGTERM from the service manager as a close: the task is cancelled and the index closed',
    async () => {
      let ends: string[] = [];
      const pool = harness.pool({ onExit: (end) => (ends = [...ends, end]) });
      const w = indexWorld(pool);
      try {
        expect(
          await w.run(indexOpenContract, { profilesDir: w.profilesDir, profile: w.profile }),
        ).toMatchObject({ state: 'ready' });
        const { pid } = await w.run(limitsContract, {});
        let started = false;
        const running = rejection(
          w.run(untilCancelledContract, {}, { onProgress: () => (started = true) }),
        );
        await vi.waitFor(() => expect(started).toBe(true), { timeout: 20_000, interval: 10 });
        process.kill(pid, 'SIGTERM');
        expect((await running).code).toBe('history_worker_cancelled');
        await vi.waitFor(() => expect(ends).toEqual(['closed']), { timeout: 5_000 });
        await new Promise((resolve) => setImmediate(resolve));
        expect(pool.threads()).toBe(0);
        expect(exists(pid)).toBe(false);
        expect(readdirSync(join(w.profilesDir, w.profile, 'history', 'index'))).toEqual([
          'index.sqlite',
        ]);
      } finally {
        await w.dispose();
      }
    },
  );

  it('keeps the daemon thread within the loop-delay gate while a worker starts cold', async (context) => {
    // spawn() is synchronous, so a cold start holds the daemon's thread once.
    // With so few samples its p99 is that one stall. On Linux it measured about
    // 2 ms, well inside section 4.3's gate, and a start 20 ms heavier fails it.
    // On Windows spawn() alone took 8 to 57 ms, and this case measured 29 to
    // 80 ms less the timer floor (2026-12-23), so section 4.3's 50 ms maximum
    // would fail most runs there. The Windows limit is 100 ms. Run alone, a
    // start 70 to 80 ms heavier failed it every time. Beside other files,
    // growth up to about 80 ms can pass. The acceptance record has the numbers.
    const gate = process.platform === 'win32' ? { p99Ms: 100, maxMs: 100 } : LOOP_DELAY_GATE;
    const pool = harness.pool({ entry: harness.product });
    const { result, verdict } = await gateLoopDelay(
      () => pool.run('c0ffee00aa', selfTestContract, {}),
      gate,
    );
    console.log(`cold worker start: ${verdict.summary}`);
    expect(result.pid).not.toBe(process.pid);
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  });

  it('measures a cold start to the first reply', { timeout: 60_000 }, async () => {
    const pool = harness.pool({ entry: harness.product });
    const cold: number[] = [];
    for (let i = 0; i < 5; i++) {
      const profile = `c0ffee000${i}`;
      const t0 = performance.now();
      await pool.run(profile, selfTestContract, {});
      cold.push(performance.now() - t0);
      await pool.drainProfile(profile);
    }
    console.log(`cold start to first reply, median of 5: ${median(cold).toFixed(1)} ms`);
    expect(median(cold)).toBeLessThan(5_000);
  });
});

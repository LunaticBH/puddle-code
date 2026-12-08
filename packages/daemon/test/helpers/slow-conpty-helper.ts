import { fileURLToPath } from 'node:url';
import {
  ConptyHelper,
  type ConptyConsole,
  type ConptyJobs,
  type ConsoleScan,
} from '../../src/pty/conpty-jobs.js';

/**
 * ConPTY helpers (src/pty/conpty-jobs.ts) that answer late or never, for
 * the Windows teardown tests' bounds: a PTY's exit must be reported within
 * SessionService.kill's limits whatever the helper does.
 */

/** The real helper, each answer about a PTY `ms` late, as on a loaded host. */
export function slowHelper(ms: number): ConptyJobs {
  const inner = new ConptyHelper();
  const late = <T>(work: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => setTimeout(() => work().then(resolve, reject), ms));
  return {
    ready: () => inner.ready(),
    track: async (pid, window) => {
      const held = await inner.track(pid, window);
      if (!held) return null;
      const slow: ConptyConsole = {
        rootCreatedAtMs: held.rootCreatedAtMs,
        host: held.host,
        alive: () => late(() => held.alive()),
        scan: (options) => late(() => held.scan(options)),
        terminate: (keys) => late(() => held.terminate(keys)),
        release: () => held.release(),
      };
      return slow;
    },
  };
}

/**
 * The real helper, still starting for `ms`, as after one was lost: nothing is
 * held before then. (The prebuilt helper itself starts in well under a
 * second, too soon for a test to read the process table meanwhile.)
 */
export function startingHelper(ms: number): ConptyJobs {
  const inner = new ConptyHelper();
  const started = new Promise<void>((resolve) => setTimeout(resolve, ms));
  return {
    ready: () => started.then(() => inner.ready()),
    track: (pid, window) => started.then(() => inner.track(pid, window)),
  };
}

/** A scan PtyManager asked for: when, how, and what the helper answered. */
export interface AskedScan {
  atMs: number;
  attach: boolean;
  attachByMs: number | undefined;
  scan: ConsoleScan | null;
}

/**
 * The real helper, each scan with an attach deadline taken up `ms` late, as
 * by a helper short of CPU; every scan is noted in `asked`, in the order
 * PtyManager asked for them.
 *
 * The lateness is injected rather than waited out: the request reaches the
 * real helper at once, its deadline moved `ms` earlier, so the helper's own
 * clock is already past it when it takes the request up (conpty-helper.cs
 * compares `NowMs() > attachBy` before attaching). A real wait would race the
 * stop's 1.5 s bound on the scan against how long the helper's answer takes
 * on a loaded host: past the bound the stop closes the console unanswered,
 * the case sees no scan of its own, and it fails for timing alone.
 */
export function lateListingHelper(ms: number, asked: AskedScan[]): ConptyJobs {
  const inner = new ConptyHelper();
  return {
    ready: () => inner.ready(),
    track: async (pid, window) => {
      const held = await inner.track(pid, window);
      if (!held) return null;
      const late: ConptyConsole = {
        rootCreatedAtMs: held.rootCreatedAtMs,
        host: held.host,
        alive: () => held.alive(),
        scan: async (options) => {
          const entry: AskedScan = {
            atMs: Date.now(),
            attach: options.attach,
            attachByMs: options.attachByMs,
            scan: null,
          };
          asked.push(entry);
          const late =
            options.attach && options.attachByMs !== undefined
              ? { ...options, attachByMs: options.attachByMs - ms }
              : options;
          entry.scan = await held.scan(late);
          return entry.scan;
        },
        terminate: (keys) => held.terminate(keys),
        release: () => held.release(),
      };
      return late;
    },
  };
}

const fake = fileURLToPath(new URL('./fake-conpty-helper.mjs', import.meta.url));

/** A helper that cannot start, as when a policy blocks the executable. */
export function refusedHelper(): ConptyJobs {
  return new ConptyHelper({ worker: { file: process.execPath, args: [fake, 'fail'] } });
}

/** A helper that starts and never answers about a PTY. */
export function silentHelper(): ConptyJobs {
  return { ready: async () => true, track: () => new Promise(() => {}) };
}

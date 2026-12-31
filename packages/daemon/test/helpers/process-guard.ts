import { fileURLToPath } from 'node:url';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import { isConptyHelper as isConptyHelperIn } from '../../src/pty/conpty-jobs.js';
import { CONPTY_HELPER_CACHE } from './conpty-helper.global.js';
import {
  isGenericWorkerHelper,
  stopStrays as stopStraysIn,
  type GuardProcesses,
} from '../../../shared/test/helpers/process-guard/guard.js';
import { onTeardown } from '../../../shared/test/helpers/process-guard/teardowns.js';

/**
 * Keeps the daemon test suite from leaving processes behind (docs/engineering/host/windows-native.md,
 * decision 8): Windows ends nothing with its parent, so an agent, shell or
 * daemon a test forgets to stop would run on after the suite.
 *
 * - Helpers that start PTYs, daemons or fake agents may register their
 *   teardown with `onTeardown` (the shared teardowns.ts, re-exported here).
 *   `process-guard.setup.ts` runs every registered teardown after each test
 *   file, on every platform.
 * - On Windows that setup file then stops whatever the test file still left
 *   running below its worker (a ConPTY host, a PTY root, a child daemon),
 *   naming each.
 * - On Windows `process-guard.global.ts` gives each run a temporary directory
 *   of its own, and fails the run if any process whose command line names it
 *   is still alive at the end.
 *
 * Off Windows nothing here reads the process table or stops a process.
 */

export {
  onTeardown,
  report,
  runTeardowns,
  teardownsRegistered,
} from '../../../shared/test/helpers/process-guard/teardowns.js';
export {
  describeProcess,
  names,
  stopNaming,
  type GuardProcesses,
} from '../../../shared/test/helpers/process-guard/guard.js';

/** What stopPtys needs of a PtyManager (structural, so this module never loads node-pty). */
export interface PtyOwner {
  killAll(stream?: string, signal?: string): void;
  liveCount(): number;
  /** Windows: the teardowns that outlasted their PTYs' deadlines. */
  settleTeardowns?(ms: number): Promise<void>;
}

async function drained(ptys: PtyOwner, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (ptys.liveCount() > 0) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

/**
 * Closes every live PTY as daemon shutdown does, then forces what remains;
 * on Windows each PTY reports its exit only once what was attached to its
 * console is stopped.
 */
export async function stopPtys(ptys: PtyOwner): Promise<void> {
  if (ptys.liveCount() > 0) {
    ptys.killAll();
    if (!(await drained(ptys, 5000))) {
      ptys.killAll(undefined, 'SIGKILL');
      await drained(ptys, 15_000);
    }
  }
  await ptys.settleTeardowns?.(15_000);
}

/** stopPtys after this test file; `before` runs first (a service's beginShutdown). */
export function stopPtysAfterFile(ptys: PtyOwner, before?: () => void): void {
  onTeardown(async () => {
    before?.();
    await stopPtys(ptys);
  });
}

/** The daemon package's built binaries, where the prebuilt ConPTY helper lands. */
const DIST_BIN = fileURLToPath(new URL('../../dist/bin', import.meta.url));

/** Where a ConPTY helper this run may start lives. */
export interface HelperDirectories {
  /** The run's temporary directory; PUDDLE_TEST_RUN_DIR by default. */
  runDir?: string;
  /** The daemon build's `dist\bin`. */
  distBin?: string;
  /** The test run's compiled helpers (conpty-helper.global.ts). */
  cache?: string;
}

/**
 * Whether `entry` is a prebuilt ConPTY helper (`puddle-conpty.exe`) run
 * from this test run's directory, the daemon's `dist\bin` or the test
 * run's helper cache: the helper's own `isConptyHelper`, judged by image
 * name and path only.
 */
export function isConptyHelper(
  entry: Pick<WindowsProcess, 'name' | 'executablePath'>,
  directories: HelperDirectories = {},
): boolean {
  const runDir = directories.runDir ?? process.env.PUDDLE_TEST_RUN_DIR ?? '';
  return isConptyHelperIn(entry, [
    directories.distBin ?? DIST_BIN,
    directories.cache ?? CONPTY_HELPER_CACHE,
    runDir,
  ]);
}

/**
 * Helpers a worker keeps that end with it, not leaks: the shared guard's
 * (the process table's PowerShell worker and esbuild's service) and the
 * ConPTY helper.
 */
export function isWorkerHelper(entry: WindowsProcess, directories?: HelperDirectories): boolean {
  return isGenericWorkerHelper(entry) || isConptyHelper(entry, directories);
}

/**
 * Windows: stops every process this worker started since `sinceMs` that is
 * still running, with its descendants, apart from the worker's own helpers;
 * resolves with what it stopped. Every ConPTY host and PTY root is a
 * child of the process that spawned the PTY, and every child daemon of the
 * test that started it.
 */
export function stopStrays(
  sinceMs: number,
  source: GuardProcesses = {},
): Promise<WindowsProcess[]> {
  return stopStraysIn(sinceMs, source, (entry) => isWorkerHelper(entry));
}

import { fileURLToPath } from 'node:url';
import {
  listWindowsProcesses,
  stopWindowsProcessTree,
  type WindowsProcess,
  type WindowsProcessListOptions,
} from '@puddle/shared/node/platform';
import { isConptyHelper as isConptyHelperIn } from '../../src/pty/conpty-jobs.js';
import { CONPTY_HELPER_CACHE } from './conpty-helper.global.js';
import { onTeardown } from './teardowns.js';

/**
 * Keeps the daemon test suite from leaving processes behind (docs/windows.md,
 * decision 8): Windows ends nothing with its parent, so an agent, shell or
 * daemon a test forgets to stop would run on after the suite.
 *
 * - Helpers that start PTYs, daemons or fake agents may register their
 *   teardown with `onTeardown` (teardowns.ts, re-exported here).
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

export { onTeardown, report, runTeardowns, teardownsRegistered } from './teardowns.js';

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
 * Helpers a worker keeps that end with it, not leaks: the process table's
 * PowerShell worker (which also idles out), the ConPTY helper and esbuild's
 * service.
 */
export function isWorkerHelper(entry: WindowsProcess, directories?: HelperDirectories): boolean {
  const name = entry.name.toLowerCase();
  const line = entry.commandLine ?? '';
  return (
    (name === 'powershell.exe' &&
      /-NonInteractive -ExecutionPolicy Bypass -Command -\s*$/i.test(line)) ||
    isConptyHelper(entry, directories) ||
    (name === 'esbuild.exe' && /\s--service=\S+/.test(line))
  );
}

/**
 * One line naming a leftover process. Long enough to keep the temporary
 * directory inside the command line, which names the test that started it.
 */
export function describeProcess(entry: WindowsProcess): string {
  const line = (entry.commandLine ?? entry.name).replace(/\s+/g, ' ');
  return `${entry.pid} parent ${entry.ppid} ${line.length > 600 ? `${line.slice(0, 597)}...` : line}`;
}

/** Where the guard reads the process table and how it ends a process; tests substitute both. */
export interface GuardProcesses {
  processes?: (options?: WindowsProcessListOptions) => Promise<WindowsProcess[]>;
  terminate?: (pid: number) => void;
  /** The process the guard runs in; this one by default. */
  self?: number;
}

/**
 * Windows: stops every process this worker started since `sinceMs` that is
 * still running, with its descendants, apart from the worker's own helpers;
 * resolves with what it stopped. Every ConPTY host and PTY root is a
 * child of the process that spawned the PTY, and every child daemon of the
 * test that started it.
 */
export async function stopStrays(
  sinceMs: number,
  source: GuardProcesses = {},
): Promise<WindowsProcess[]> {
  const processes = source.processes ?? listWindowsProcesses;
  const selfPid = source.self ?? process.pid;
  const table = await processes({ fresh: true });
  const self = table.find((entry) => entry.pid === selfPid);
  if (!self?.createdAtMs) return [];
  const since = Math.max(sinceMs, self.createdAtMs);
  const strays = table.filter(
    (entry) =>
      entry.ppid === selfPid &&
      entry.createdAtMs !== null &&
      entry.createdAtMs >= since &&
      !isWorkerHelper(entry),
  );
  const stopped: WindowsProcess[] = [];
  for (const stray of strays) {
    stopped.push(
      ...(await stopWindowsProcessTree(stray.pid, {
        processes,
        root: { createdAtMs: stray.createdAtMs },
        ...(source.terminate ? { terminate: source.terminate } : {}),
      })),
    );
  }
  return stopped;
}

/**
 * A command line or path as `names` compares it: without case, every file
 * URL turned back into the path it holds (`file:///C:/a%20b` is `c:/a b`),
 * and every run of separators, of either kind, made one backslash. So the
 * forward-slash, doubled-backslash (JSON or C string escapes) and file URL
 * spellings of a path read alike.
 */
function comparable(text: string): string {
  return text
    .replace(/file:\/\/\/?([^\s"']*)/gi, (_url, path: string) => {
      try {
        return decodeURIComponent(path);
      } catch {
        return path;
      }
    })
    .toLowerCase()
    .replace(/[\\/]+/g, '\\');
}

/**
 * Whether `commandLine` names `directory` or a path inside it: the whole
 * path, without case and whichever way its separators are written (see
 * `comparable`), ended by a separator, a quote, white space or the end of
 * the line. `C:\Temp\puddle-run-ab` is not named by `C:\Temp\puddle-run-abc`.
 */
export function names(commandLine: string, directory: string): boolean {
  const line = comparable(commandLine);
  const marker = comparable(directory).replace(/\\$/, '');
  if (marker === '') return false;
  for (let at = line.indexOf(marker); at !== -1; at = line.indexOf(marker, at + 1)) {
    const next = line.charAt(at + marker.length);
    if (next === '' || /[\\"'\s]/.test(next)) return true;
  }
  return false;
}

/**
 * Windows: stops every process whose command line names `directory`, with
 * its descendants; resolves with what it stopped. Only a command line that
 * names the directory's whole path counts (`names`), so a developer's other
 * processes are never matched.
 */
export async function stopNaming(
  directory: string,
  source: GuardProcesses = {},
): Promise<WindowsProcess[]> {
  const processes = source.processes ?? listWindowsProcesses;
  const selfPid = source.self ?? process.pid;
  const table = await processes({ fresh: true });
  const named = table.filter(
    (entry) =>
      entry.pid !== selfPid && entry.commandLine != null && names(entry.commandLine, directory),
  );
  const stopped: WindowsProcess[] = [];
  for (const entry of named) {
    if (stopped.some((done) => done.pid === entry.pid && done.createdAtMs === entry.createdAtMs)) {
      continue;
    }
    stopped.push(
      ...(await stopWindowsProcessTree(entry.pid, {
        processes,
        root: { createdAtMs: entry.createdAtMs },
        ...(source.terminate ? { terminate: source.terminate } : {}),
      })),
    );
  }
  return stopped;
}

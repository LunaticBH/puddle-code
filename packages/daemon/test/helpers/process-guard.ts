import { fileURLToPath } from 'node:url';
import {
  listWindowsProcesses,
  stopWindowsProcessTree,
  type WindowsProcess,
  type WindowsProcessListOptions,
} from '@puddle/shared/node/platform';

/**
 * Keeps the daemon test suite from leaving processes behind (docs/windows.md,
 * decision 8): Windows ends nothing with its parent, so an agent, shell or
 * daemon a test forgets to stop would run on after the suite.
 *
 * - Helpers that start PTYs, daemons or fake agents may register their
 *   teardown with `onTeardown`. `process-guard.setup.ts` runs every
 *   registered teardown after each test file, on every platform.
 * - On Windows that setup file then stops whatever the test file still left
 *   running below its worker (a ConPTY host, a PTY root, a child daemon),
 *   naming each.
 * - On Windows `process-guard.global.ts` gives each run a temporary directory
 *   of its own, and fails the run if any process whose command line names it
 *   is still alive at the end.
 *
 * Off Windows nothing here reads the process table or stops a process.
 */

type Teardown = () => void | Promise<void>;

/**
 * Straight to the worker's stderr: Vitest may drop console output a file's
 * last hook writes as its worker winds down.
 */
export function report(message: string): void {
  process.stderr.write(`[process guard] ${message}\n`);
}

const TEARDOWNS = Symbol.for('puddle.test.teardowns');

/** Shared through globalThis: one registry per worker, however modules are loaded. */
function teardowns(): { pending: Set<Teardown>; used: boolean } {
  const scope = globalThis as { [TEARDOWNS]?: { pending: Set<Teardown>; used: boolean } };
  return (scope[TEARDOWNS] ??= { pending: new Set(), used: false });
}

/** Runs `teardown` after this test file, unless the returned function cancels it first. */
export function onTeardown(teardown: Teardown): () => void {
  const registry = teardowns();
  registry.used = true;
  registry.pending.add(teardown);
  return () => {
    registry.pending.delete(teardown);
  };
}

/** Whether this test file registered a teardown, run or cancelled since. */
export function teardownsRegistered(): boolean {
  return teardowns().used;
}

/** Every registered teardown, the latest first; a failure is reported, not thrown. */
export async function runTeardowns(): Promise<void> {
  const registry = teardowns();
  const pending = [...registry.pending].reverse();
  registry.pending.clear();
  registry.used = false;
  for (const teardown of pending) {
    try {
      await teardown();
    } catch (err) {
      report(`test teardown failed: ${(err as Error).message}`);
    }
  }
}

/** The daemon package's built binaries, where the prebuilt ConPTY helper lands. */
const DIST_BIN = fileURLToPath(new URL('../../dist/bin', import.meta.url));

/** Windows paths compare without case, whichever separator they use. */
const windowsPath = (path: string) =>
  path
    .toLowerCase()
    .replace(/[\\/]+/g, '\\')
    .replace(/\\$/, '');

function within(path: string, directory: string): boolean {
  return windowsPath(path).startsWith(`${windowsPath(directory)}\\`);
}

/**
 * Whether `entry` is a prebuilt ConPTY helper (`puddle-conpty.exe`) run from
 * this test run's directory or the daemon's `dist\bin`. A local stand-in until
 * the helper's own module exists (stage 2 plan, S2-3), judged by image name and
 * path only.
 */
export function isConptyHelper(
  entry: Pick<WindowsProcess, 'name' | 'executablePath'>,
  directories: { runDir?: string; distBin?: string } = {},
): boolean {
  if (entry.name.toLowerCase() !== 'puddle-conpty.exe') return false;
  const image = entry.executablePath;
  if (!image) return false;
  const runDir = directories.runDir ?? process.env.PUDDLE_TEST_RUN_DIR;
  const distBin = directories.distBin ?? DIST_BIN;
  return within(image, distBin) || (runDir !== undefined && runDir !== '' && within(image, runDir));
}

/**
 * Helpers a worker keeps that end with it, not leaks: the process table's
 * PowerShell worker (which also idles out), the ConPTY helper and esbuild's
 * service.
 */
export function isWorkerHelper(
  entry: WindowsProcess,
  directories?: { runDir?: string; distBin?: string },
): boolean {
  const name = entry.name.toLowerCase();
  const line = entry.commandLine ?? '';
  return (
    (name === 'powershell.exe' &&
      /-NonInteractive -ExecutionPolicy Bypass -Command -\s*$/i.test(line)) ||
    isConptyHelper(entry, directories) ||
    (name === 'esbuild.exe' && /\s--service=\S+/.test(line))
  );
}

export function describeProcess(entry: WindowsProcess): string {
  const line = (entry.commandLine ?? entry.name).replace(/\s+/g, ' ');
  return `${entry.pid} ${line.length > 160 ? `${line.slice(0, 157)}...` : line}`;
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
 * Whether `commandLine` names `directory` or a path inside it: the whole
 * path, without case, ended by a separator, a quote, white space or the end
 * of the line. `C:\Temp\puddle-run-ab` is not named by `C:\Temp\puddle-run-abc`.
 */
export function names(commandLine: string, directory: string): boolean {
  const line = commandLine.toLowerCase();
  const marker = directory.toLowerCase();
  for (let at = line.indexOf(marker); at !== -1; at = line.indexOf(marker, at + 1)) {
    const next = line.charAt(at + marker.length);
    if (next === '' || /[\\/"'\s]/.test(next)) return true;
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

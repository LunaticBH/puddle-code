import {
  listWindowsProcesses,
  stopWindowsProcessTree,
  type WindowsProcess,
  type WindowsProcessListOptions,
} from '../../../src/node/platform.js';

/**
 * Keeps a test suite from leaving processes behind (docs/engineering/host/windows-native.md,
 * decision 8): Windows ends nothing with its parent, so an agent, shell,
 * daemon or fake ssh a test forgets to stop would run on after the suite.
 * Shared by the daemon, CLI and connector projects.
 *
 * - Helpers that start children may register their teardown with
 *   `onTeardown` (teardowns.ts). Each project's setup file runs every
 *   registered teardown after each test file, on every platform.
 * - On Windows that setup file then stops whatever the test file still left
 *   running below its worker, naming each (`stopStrays`).
 * - On Windows the run guard (run-guard.ts) gives each run a temporary
 *   directory of its own, and fails the run if any process whose command
 *   line names it is still alive at the end (`stopNaming`).
 *
 * Off Windows nothing here reads the process table or stops a process.
 */

/**
 * Helpers a worker keeps that end with it, not leaks: the process table's
 * PowerShell worker (which also idles out) and esbuild's service. A project
 * adds its own (the daemon adds the ConPTY helper).
 */
export function isGenericWorkerHelper(entry: WindowsProcess): boolean {
  const name = entry.name.toLowerCase();
  const line = entry.commandLine ?? '';
  return (
    (name === 'powershell.exe' &&
      /-NonInteractive -ExecutionPolicy Bypass -Command -\s*$/i.test(line)) ||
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
 * still running, with its descendants, apart from the worker's own helpers
 * (`isHelper`); resolves with what it stopped.
 */
export async function stopStrays(
  sinceMs: number,
  source: GuardProcesses = {},
  isHelper: (entry: WindowsProcess) => boolean = isGenericWorkerHelper,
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
      !isHelper(entry),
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

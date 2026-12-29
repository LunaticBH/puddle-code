import {
  listWindowsProcesses,
  WINDOWS_PROCESS_TABLE_QUERY_MS,
  WINDOWS_PROCESS_TABLE_START_MS,
  type WindowsProcess,
  type WindowsProcessListOptions,
} from '@puddle/shared/node/platform';
import { CONPTY_HELPER_IMAGE } from '../../pty/conpty-helper-path.js';
import { windowsDisplayCommand, windowsProcessCommand } from '../../pty/foreground-process.js';
import type { ProcessRow } from './preflight.js';

/**
 * The migration preflight's process table on a Windows host (SPEC §5,
 * "Migration preflight"). Windows has no `ps`, so it reads the shared hidden
 * PowerShell worker the port scanner and terminal monitors already use
 * (`listWindowsProcesses`), never a PowerShell of its own. Measured on a busy
 * Windows 11 machine (2026-12-09, about 426 processes, five rounds): 1.8 to
 * 1.9 s when the worker has to start and 0.49 to 0.56 s when it is already
 * running. The worker exits after 30 s idle. Nothing calls this on a timer:
 * the dialog's read and the one check per ended limited turn are its only
 * callers.
 */

/**
 * A read that takes longer is reported as `inspection_failed`. A fresh
 * snapshot may first wait for one query another caller already started (the
 * worker answers one at a time), and the worker may have had to start
 * first, so the bound is the worker's start bound, its query bound twice,
 * and a second for the hand-over: a slow but working table is never
 * mistaken for a failure. The worker's own bounds end any start or query
 * sooner.
 */
export const WINDOWS_READ_TIMEOUT_MS =
  WINDOWS_PROCESS_TABLE_START_MS + 2 * WINDOWS_PROCESS_TABLE_QUERY_MS + 1_000;

/**
 * Console hosts are part of how Windows runs a console programme, not work
 * the session started: `conhost.exe` (each windowless console has one),
 * `OpenConsole.exe` (a ConPTY host) and Puddle's own ConPTY helper.
 */
const CONSOLE_HOSTS = new Set(['conhost.exe', 'openconsole.exe', CONPTY_HELPER_IMAGE]);

/**
 * One row per process, with its creation time so the preflight can refuse a
 * recycled pid. `command` is `windowsProcessCommand`'s `ps args`-shaped text,
 * the image name alone when Windows withholds the command line, which helpers
 * and adapters match. `display` is the same with backslashes kept, which the
 * review shows. `elapsed` is whole seconds before `nowMs`, null without a
 * creation time.
 */
export function windowsProcessRows(
  processes: readonly WindowsProcess[],
  nowMs: number,
): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>();
  for (const entry of processes) {
    if (CONSOLE_HOSTS.has(entry.name.toLowerCase())) continue;
    rows.set(entry.pid, {
      pid: entry.pid,
      parent: entry.ppid,
      elapsed:
        entry.createdAtMs === null
          ? null
          : Math.max(0, Math.floor((nowMs - entry.createdAtMs) / 1000)),
      command: windowsProcessCommand(entry),
      display: windowsDisplayCommand(entry),
      createdAtMs: entry.createdAtMs,
      executablePath: entry.executablePath ?? null,
    });
  }
  return rows;
}

export interface WindowsReadOptions {
  /** The shared worker's table by default. */
  list?: (options: WindowsProcessListOptions) => Promise<readonly WindowsProcess[]>;
  timeoutMs?: number;
  now?: () => number;
}

/**
 * One snapshot begun after this call (`fresh`), so it sees every process
 * started before the owner state the caller already holds. Rejects when the
 * worker fails or does not answer within the bound, waiting behind an
 * earlier query included. A late answer still fills the worker's short
 * cache, and the worker's own bounds end a start or a query that hangs.
 */
export function readWindowsProcessTable(
  options: WindowsReadOptions = {},
): Promise<Map<number, ProcessRow>> {
  const timeoutMs = options.timeoutMs ?? WINDOWS_READ_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const list = options.list ?? listWindowsProcesses;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`The process table did not answer within ${timeoutMs} ms`)),
      timeoutMs,
    );
    list({ fresh: true }).then(
      (processes) => {
        clearTimeout(timer);
        resolve(windowsProcessRows(processes, now()));
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

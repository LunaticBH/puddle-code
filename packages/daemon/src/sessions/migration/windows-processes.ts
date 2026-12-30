import {
  listWindowsProcesses,
  WINDOWS_PROCESS_TABLE_QUERY_MS,
  WINDOWS_PROCESS_TABLE_START_MS,
  type WindowsProcess,
  type WindowsProcessListOptions,
} from '@puddle/shared/node/platform';
import { CONPTY_HELPER_IMAGE } from '../../pty/conpty-helper-path.js';
import { windowsDisplayCommand, windowsProcessCommand } from '../../pty/foreground-process.js';
import {
  readSharedFastProcesses,
  type FastProcessSource,
  type FastProcessTable,
} from './fast-processes.js';
import type { ProcessRow } from './preflight.js';

/**
 * The migration preflight's process table on a Windows host (SPEC §5,
 * "Migration preflight"). Windows has no `ps`. The table is read first
 * through the daemon's helper for console reads (fast-processes.ts), which
 * reports the rows the WMI `Win32_Process` query reports. Measured on
 * Windows 11 (2026-12-29, about 450 processes): 15 to 19 ms warm, against
 * 406 to 466 ms for the WMI query in a running PowerShell worker. On doubt
 * it reads that query through the shared hidden PowerShell worker the port
 * scanner and terminal monitors use (`listWindowsProcesses`), never a
 * PowerShell of its own. Nothing calls this on a timer: the dialog's read
 * and the one check per ended limited turn are its only callers.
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

/**
 * Fast reads that take longer, all attempts together, count as failed, and
 * the WMI query is read instead: the helper's own start and answer bounds
 * (conpty-jobs.ts) and a second for the hand-over, so a slow but working
 * helper is never cut short. A working helper answers in milliseconds. One
 * bound for all attempts keeps a check's whole wait at this and the WMI
 * read's bound (2026-12-29: each attempt had its own, about 77 s in all).
 */
export const WINDOWS_FAST_READ_TIMEOUT_MS = 15_000 + 5_000 + 1_000;

/**
 * How many fast reads one check makes before it reads the WMI query: another
 * only when the last had a row it could not read, such as a process that
 * exited while it was read. Measured on Windows 11 (2026-12-29): 1 table in
 * 150 had such a row on a quiet machine, and 19 rows in 10 tables while four
 * short-lived processes started for each table. A read takes about 16 ms,
 * the WMI query about 450 ms.
 */
const FAST_ATTEMPTS = 3;

export interface WindowsReadOptions {
  /** The WMI query of the shared worker by default. */
  list?: (options: WindowsProcessListOptions) => Promise<readonly WindowsProcess[]>;
  /**
   * The fast table read first (fast-processes.ts); null reads only the
   * WMI query. The daemon's helper by default, unless `list` is given: a
   * caller that supplies the WMI table reads only that one.
   */
  fast?: FastProcessSource | null;
  /** Bound on all fast reads together; WINDOWS_FAST_READ_TIMEOUT_MS by default. */
  fastTimeoutMs?: number;
  /** Bound on the WMI read; WINDOWS_READ_TIMEOUT_MS by default. */
  timeoutMs?: number;
  now?: () => number;
}

/**
 * One snapshot begun after this call (`fresh`), so it sees every process
 * started before the owner state the caller already holds. The fast table
 * first, read again when it had a row it could not read, up to
 * FAST_ATTEMPTS times. On any other doubt (no helper, a failed or late
 * answer, rubbish, or a last table still with an unread row) the WMI query
 * of the shared worker is read instead,
 * which rejects when the worker fails or does not answer within its bound,
 * waiting behind an earlier query included. A late WMI answer still fills
 * the worker's short cache, and the worker's own bounds end a start or a
 * query that hangs.
 */
export async function readWindowsProcessTable(
  options: WindowsReadOptions = {},
): Promise<Map<number, ProcessRow>> {
  const now = options.now ?? Date.now;
  const fast =
    options.fast !== undefined ? options.fast : options.list ? null : readSharedFastProcesses;
  if (fast) {
    const processes = await readFast(fast, options.fastTimeoutMs ?? WINDOWS_FAST_READ_TIMEOUT_MS);
    if (processes) return windowsProcessRows(processes, now());
  }
  return readWmiTable(options);
}

/**
 * A complete fast table, or null when the WMI query must be read instead. One
 * deadline bounds every attempt together, and no attempt starts after it.
 */
async function readFast(
  source: FastProcessSource,
  timeoutMs: number,
): Promise<readonly WindowsProcess[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    for (let attempt = 0; attempt < FAST_ATTEMPTS; attempt++) {
      const answer: Promise<FastProcessTable | null> = source().then(
        (table) => table,
        () => null,
      );
      const table = await Promise.race([answer, deadline]);
      if (table === null) return null;
      if (table.unread === 0) return table.processes;
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readWmiTable(options: WindowsReadOptions): Promise<Map<number, ProcessRow>> {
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

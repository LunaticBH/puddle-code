import { windowsProcessEntry, type WindowsProcess } from '@puddle/shared/node/platform';
import { terminalConsoleHelper } from './windows-consoles.js';

/**
 * The migration preflight's fast process table on a Windows host (SPEC §5,
 * "Migration preflight"). The daemon's helper for console reads
 * (terminalConsoleHelper) reads the table through the Windows API
 * (conpty-helper.cs, `PuddleProcessTable`): the same rows the WMI query of
 * the shared PowerShell worker returns, in about 16 ms where that query
 * takes about 450 ms. The check reads the consoles through that same helper
 * just before, so it costs no extra process.
 *
 * Nothing here is trusted on doubt: an answer that is not a complete,
 * well-formed table is no table at all, and a table with a row the helper
 * could not read says so. The caller then falls back to the WMI query
 * (windows-processes.ts).
 */

/** One answer: its rows, and how many of them the helper could not read. */
export interface FastProcessTable {
  readonly processes: readonly WindowsProcess[];
  /** Rows kept but marked unread (`"u":1`): a process that exited or was replaced meanwhile. */
  readonly unread: number;
}

/** A fast table; null when there is none to trust (no helper, no answer, or rubbish). */
export type FastProcessSource = () => Promise<FastProcessTable | null>;

const isId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isText = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

/**
 * The helper's JSON array as rows, or null for anything short of a whole,
 * well-formed table: not JSON, not an array, a row with a field missing or
 * of the wrong type, the same pid twice, or no row for `selfPid`, a process
 * known to run throughout (this one), so that an empty or partial answer
 * never reads as a table.
 */
export function parseFastProcessTable(json: string, selfPid: number): FastProcessTable | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const processes: WindowsProcess[] = [];
  const pids = new Set<number>();
  let unread = 0;
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const { p, q, n, t, c, e, u } = entry as Record<string, unknown>;
    if (!isId(p) || !isId(q) || typeof n !== 'string') return null;
    if (t !== null && !(typeof t === 'number' && Number.isSafeInteger(t))) return null;
    if (!isText(c) || !isText(e) || (u !== undefined && u !== 1)) return null;
    if (pids.has(p)) return null;
    pids.add(p);
    if (u === 1) unread++;
    processes.push(
      windowsProcessEntry({
        pid: p,
        ppid: q,
        name: n,
        commandLine: c,
        createdAtMs: t,
        executablePath: e,
      }),
    );
  }
  if (!pids.has(selfPid)) return null;
  return { processes: Object.freeze(processes), unread };
}

/** The daemon's helper for console reads, asked for the table. */
export const readSharedFastProcesses: FastProcessSource = async () => {
  const json = await terminalConsoleHelper().processTable();
  return json === null ? null : parseFastProcessTable(json, process.pid);
};

/**
 * Starts that helper ahead of the check, without a request. The console
 * read just before the table would start it too: this only keeps the
 * table's source started before anything is read, as the WMI worker was.
 */
export function prepareSharedFastProcesses(): void {
  void terminalConsoleHelper().ready();
}

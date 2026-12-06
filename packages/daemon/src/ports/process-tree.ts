import { execFile } from 'node:child_process';
import {
  listWindowsProcesses,
  type WindowsProcess,
  type WindowsProcessListOptions,
} from '@puddle/shared/node/platform';
import type { RuntimeState } from '@puddle/shared';
import {
  bornAfter,
  readProcessSnapshot,
  windowsProcessCommand,
  type ProcessEntry,
} from '../pty/foreground-process.js';

/**
 * Parses `ps -axo pid=,ppid=` output (identical flags/columns on macOS and
 * Linux — one code path) into a ppid → children map. Malformed lines are
 * skipped rather than throwing: a stray header or truncated line shouldn't
 * take down port detection.
 */
export function parsePsOutput(stdout: string): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\d+)$/.exec(trimmed);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const siblings = children.get(ppid);
    if (siblings) siblings.push(pid);
    else children.set(ppid, [pid]);
  }
  return children;
}

export interface DescendantsOptions {
  platform?: NodeJS.Platform;
  /** The Windows process table; the shared worker by default. */
  windowsProcesses?: () => Promise<readonly WindowsProcess[]>;
}

/**
 * Every pid reachable from `roots` (inclusive) by following child links, via
 * a single host-wide `ps` snapshot and a BFS. Empty roots short-circuits
 * without exec'ing anything — exited/interrupted sessions cost nothing.
 *
 * Pid reuse between the `ps` snapshot and the caller's use of the result is
 * an accepted race (SPEC §9): the window is milliseconds and the worst case
 * is a stale/missing port entry, not a security issue.
 *
 * Windows has no `ps` (Git Bash's MSYS one reports MSYS pids), so the shared
 * Win32_Process table is read instead (windowsDescendants).
 */
export function descendantsOf(
  roots: number[],
  opts: DescendantsOptions = {},
): Promise<Set<number>> {
  if (roots.length === 0) return Promise.resolve(new Set());
  if ((opts.platform ?? process.platform) === 'win32') {
    return (opts.windowsProcesses ?? listWindowsProcesses)().then((table) =>
      windowsDescendants(roots, table),
    );
  }
  return new Promise((resolve, reject) => {
    execFile('ps', ['-axo', 'pid=,ppid='], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        reject(err);
        return;
      }
      const childrenOf = parsePsOutput(stdout);
      const seen = new Set<number>(roots);
      const queue = [...roots];
      while (queue.length > 0) {
        const pid = queue.shift()!;
        for (const child of childrenOf.get(pid) ?? []) {
          if (seen.has(child)) continue;
          seen.add(child);
          queue.push(child);
        }
      }
      resolve(seen);
    });
  });
}

/**
 * The BFS above over a Windows process table. A dead parent's pid is never
 * re-parented on Windows and is soon reused, so a child is followed only
 * when it is not older than its parent (bornAfter): otherwise an unrelated
 * process could adopt a recycled PTY pid's orphans, and their ports would
 * become proxyable through the session. A root missing from the table (a
 * sidecar that has exited, or a PTY spawned after the table was read) has no
 * creation time to check against, so its children are not followed.
 */
export function windowsDescendants(
  roots: readonly number[],
  table: readonly WindowsProcess[],
): Set<number> {
  const byPid = new Map(table.map((entry) => [entry.pid, entry]));
  const childrenOf = new Map<number, WindowsProcess[]>();
  for (const entry of table) {
    // pid 0 (System Idle) lists itself as its own parent.
    if (entry.pid === entry.ppid) continue;
    const siblings = childrenOf.get(entry.ppid);
    if (siblings) siblings.push(entry);
    else childrenOf.set(entry.ppid, [entry]);
  }
  const seen = new Set<number>(roots);
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    const parent = byPid.get(pid);
    if (!parent) continue;
    for (const child of childrenOf.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      if (!bornAfter(child, parent)) continue;
      seen.add(child.pid);
      queue.push(child.pid);
    }
  }
  return seen;
}

/** One process below a session's terminals or sidecars (processesBelow). */
export interface ListedProcess {
  pid: number;
  parent: number;
  /**
   * `ps args`-shaped text: the POSIX `args` column, or on Windows the image
   * name without `.exe` followed by the rest of its command line with `\`
   * turned into `/` (windowsProcessCommand), which is what adapters match.
   */
  command: string;
  /** Windows only: the raw command line, null when Windows withholds it. */
  commandLine?: string | null;
  /** Windows only: creation time in Unix ms, null when Windows withholds it. */
  createdAtMs?: number | null;
}

export interface ProcessesBelowOptions {
  platform?: NodeJS.Platform;
  /** The Windows process table; a fresh read of the shared worker's by default. */
  windowsProcesses?: (options: WindowsProcessListOptions) => Promise<readonly WindowsProcess[]>;
  /** The POSIX `ps` snapshot; readProcessSnapshot by default. Tests substitute fixtures. */
  posixProcesses?: () => Promise<Map<number, ProcessEntry>>;
}

/**
 * The pids whose processes processesBelow walks from for one runtime: its
 * terminals' PTY roots and its provider sidecars (shared runtime protocol).
 */
export function runtimeProcessRoots(state: Pick<RuntimeState, 'terminals' | 'agent'>): number[] {
  const roots = new Set<number>();
  for (const terminal of state.terminals) if (terminal.pid !== null) roots.add(terminal.pid);
  for (const pid of state.agent?.sidecar_pids ?? []) roots.add(pid);
  return [...roots];
}

/**
 * Every process below `roots` (the roots themselves excluded), parents before
 * children, with its command line. It reads one host-wide snapshot: `ps` on
 * macOS and Linux, and on Windows a fresh read of the shared Win32_Process
 * table, walked as windowsDescendants does, so a child older than its parent
 * (a recycled pid's orphan) and the children of a root missing from the
 * table are never listed. Empty roots read nothing.
 *
 * Pid reuse between the snapshot and the caller's use of the result is the
 * same accepted race as descendantsOf. The result is host-private process
 * data: callers decide what of it may leave the daemon.
 */
export async function processesBelow(
  roots: readonly number[],
  opts: ProcessesBelowOptions = {},
): Promise<ListedProcess[]> {
  if (roots.length === 0) return [];
  const rootSet = new Set(roots);
  if ((opts.platform ?? process.platform) === 'win32') {
    const table = await (opts.windowsProcesses ?? listWindowsProcesses)({ fresh: true });
    const byPid = new Map(table.map((entry) => [entry.pid, entry]));
    const listed: ListedProcess[] = [];
    for (const pid of windowsDescendants(roots, table)) {
      const entry = byPid.get(pid);
      if (rootSet.has(pid) || !entry) continue;
      listed.push({
        pid,
        parent: entry.ppid,
        command: windowsProcessCommand(entry),
        commandLine: entry.commandLine,
        createdAtMs: entry.createdAtMs,
      });
    }
    return listed;
  }
  const snapshot = await (opts.posixProcesses ?? (() => readProcessSnapshot(opts.platform)))();
  const childrenOf = new Map<number, ProcessEntry[]>();
  for (const entry of snapshot.values()) {
    if (entry.pid === entry.parent) continue;
    const siblings = childrenOf.get(entry.parent);
    if (siblings) siblings.push(entry);
    else childrenOf.set(entry.parent, [entry]);
  }
  const seen = new Set<number>(roots);
  const queue = [...roots];
  const listed: ListedProcess[] = [];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    for (const child of childrenOf.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      queue.push(child.pid);
      listed.push({ pid: child.pid, parent: child.parent, command: child.command });
    }
  }
  return listed;
}

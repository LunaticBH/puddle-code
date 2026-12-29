import { execFile } from 'node:child_process';
import { listWindowsProcesses, type WindowsProcess } from '@puddle/shared/node/platform';

export interface ProcessEntry {
  pid: number;
  parent: number;
  group: number;
  foregroundGroup: number;
  tty: string;
  state: string;
  command: string;
  /**
   * Windows only: creation time in Unix ms (null when Windows withholds it).
   * Windows never re-parents orphans and reuses pids quickly, so a parent
   * link is trusted only when the child is not older than its parent.
   */
  createdAtMs?: number | null;
}

/** Shared macOS/Linux ps columns; malformed/incomplete records are ignored. */
export function parseProcessSnapshot(stdout: string): Map<number, ProcessEntry> {
  const entries = new Map<number, ProcessEntry>();
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const entry: ProcessEntry = {
      pid: Number(match[1]),
      parent: Number(match[2]),
      group: Number(match[3]),
      foregroundGroup: Number(match[4]),
      tty: match[5]!,
      state: match[6]!,
      command: match[7]!,
    };
    entries.set(entry.pid, entry);
  }
  return entries;
}

/**
 * A Windows process table as ProcessEntry records. Windows has no terminals,
 * process groups or job states, so those fields are empty; `command` takes the
 * shape adapters match on POSIX (see windowsProcessCommand).
 */
export function windowsProcessSnapshot(
  processes: readonly WindowsProcess[],
): Map<number, ProcessEntry> {
  const entries = new Map<number, ProcessEntry>();
  for (const proc of processes) {
    entries.set(proc.pid, {
      pid: proc.pid,
      parent: proc.ppid,
      group: 0,
      foregroundGroup: 0,
      tty: '',
      state: '',
      command: windowsProcessCommand(proc),
      createdAtMs: proc.createdAtMs,
    });
  }
  return entries;
}

/**
 * `ps args`-shaped text for a Windows process: the image name without `.exe`
 * in lower case, then the rest of its command line with `\` turned into `/`.
 * `"C:\Program Files\nodejs\node.exe" C:\npm\node_modules\@openai\codex\bin\codex.js`
 * becomes `node C:/npm/node_modules/@openai/codex/bin/codex.js`, so the
 * adapters' executable and entry-point matching applies unchanged. Only the
 * image name is known for another user's or a protected process. It is for
 * matching only: a `\n` inside a quoted argument reads `/n` here, so text a
 * person sees comes from windowsDisplayCommand.
 */
export function windowsProcessCommand(proc: WindowsProcess): string {
  return windowsCommandText(proc, (rest) => rest.replaceAll('\\', '/'));
}

/**
 * The same text with the rest of the command line exactly as Windows
 * reports it, backslashes and quotes kept: what a review shows a person.
 */
export function windowsDisplayCommand(proc: WindowsProcess): string {
  return windowsCommandText(proc, (rest) => rest);
}

function windowsCommandText(proc: WindowsProcess, rest: (text: string) => string): string {
  const line = proc.commandLine?.trim() ?? '';
  const first = /^(?:"[^"]*"|\S+)/.exec(line)?.[0] ?? '';
  const tail = rest(line.slice(first.length).trim());
  return tail === '' ? proc.command : `${proc.command} ${tail}`;
}

/**
 * Whether `child` can really be `parent`'s child: a child started before its
 * recorded parent was created belongs to an earlier holder of the parent's pid.
 * Unknown times are trusted, as POSIX trusts every parent link.
 */
export function bornAfter(
  child: Pick<ProcessEntry, 'createdAtMs'>,
  parent: Pick<ProcessEntry, 'createdAtMs'>,
): boolean {
  const childTime = child.createdAtMs ?? null;
  const parentTime = parent.createdAtMs ?? null;
  return childTime === null || parentTime === null || childTime >= parentTime;
}

/** The Windows process table; the shared worker's by default. */
export type WindowsProcessesSource = () => Promise<readonly WindowsProcess[]>;

/** One bounded asynchronous snapshot for all terminal sessions, never sent to clients. */
export function readProcessSnapshot(
  platform: NodeJS.Platform = process.platform,
  windowsProcesses: WindowsProcessesSource = listWindowsProcesses,
): Promise<Map<number, ProcessEntry>> {
  if (platform === 'win32') return windowsProcesses().then(windowsProcessSnapshot);
  return processSnapshot(['-axo', PROCESS_COLUMNS], 16 * 1024 * 1024);
}

const PROCESS_COLUMNS = 'pid=,ppid=,pgid=,tpgid=,tty=,stat=,args=';

/** One monitor's serialised inspections; every result must still contain its exact PTY root. */
export class TerminalProcessReader {
  private cached: { pid: number; generation: string; tty: string } | null = null;
  /** Windows: the root's creation time, verified for this exact PTY generation. */
  private windowsRoot: { pid: number; generation: string; createdAtMs: number | null } | null =
    null;
  private disposed = false;
  private readonly platform: NodeJS.Platform;
  private readonly windowsProcesses: WindowsProcessesSource;

  constructor(
    options: { platform?: NodeJS.Platform; windowsProcesses?: WindowsProcessesSource } = {},
  ) {
    this.platform = options.platform ?? process.platform;
    this.windowsProcesses = options.windowsProcesses ?? listWindowsProcesses;
  }

  dispose(): void {
    this.disposed = true;
    this.cached = null;
    this.windowsRoot = null;
  }

  async read(rootPid: number, generation: string): Promise<Map<number, ProcessEntry>> {
    if (!Number.isSafeInteger(rootPid) || rootPid <= 0)
      throw new Error('Invalid terminal root PID');
    if (this.disposed) return new Map();
    if (this.platform === 'win32') return this.readWindows(rootPid, generation);
    try {
      // A verified tty normally needs one scoped scan. Retain the three-second
      // cadence: backgrounded agents still need timely child-exit observation.
      const cached = this.cached;
      this.cached = null;
      if (cached?.pid === rootPid && cached.generation === generation) {
        const entries = await processSnapshot(
          ['-t', cached.tty, '-o', PROCESS_COLUMNS],
          512 * 1024,
        );
        if (this.disposed) return new Map();
        if (entries.get(rootPid)?.tty === cached.tty) {
          this.cached = cached;
          return new Map([...entries].filter(([, entry]) => entry.tty === cached.tty));
        }
      }
      // A missing/moved root invalidates the cached tty. Re-establish it before
      // accepting any process set, including after a terminal generation change.
      const root = (
        await processSnapshot(['-p', String(rootPid), '-o', PROCESS_COLUMNS], 64 * 1024)
      ).get(rootPid);
      if (this.disposed || !root || !/^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,127}$/.test(root.tty))
        return new Map();
      const entries = await processSnapshot(['-t', root.tty, '-o', PROCESS_COLUMNS], 512 * 1024);
      if (this.disposed || entries.get(rootPid)?.tty !== root.tty) return new Map();
      this.cached = { pid: rootPid, generation, tty: root.tty };
      return new Map([...entries].filter(([, entry]) => entry.tty === root.tty));
    } catch (error) {
      this.cached = null;
      // Propagate failure; an empty successful snapshot could imply child exit.
      throw error;
    }
  }

  /**
   * Windows has no terminals to scope a scan by: one table read, kept to the
   * root and its creation-consistent descendants. The root's creation time
   * is retained for its whole PTY generation, through reads that miss the
   * root, find another holder of its pid or fail, so a later holder of a
   * recycled root pid is never taken for it: such a result is empty, never a
   * process set. Only a new pid or generation, or dispose, forgets it.
   */
  private async readWindows(
    rootPid: number,
    generation: string,
  ): Promise<Map<number, ProcessEntry>> {
    const entries = windowsProcessSnapshot(await this.windowsProcesses());
    if (this.disposed) return new Map();
    const root = entries.get(rootPid);
    if (!root) return new Map();
    const createdAtMs = root.createdAtMs ?? null;
    const known = this.windowsRoot;
    if (known?.pid === rootPid && known.generation === generation) {
      // Another process now holds the root's pid: the root has gone.
      if (known.createdAtMs !== createdAtMs) return new Map();
    } else {
      this.windowsRoot = { pid: rootPid, generation, createdAtMs };
    }
    return windowsDescendantEntries(rootPid, entries);
  }
}

/**
 * `rootPid` and every process below it whose parent link is
 * creation-consistent (bornAfter), from one Windows table.
 */
function windowsDescendantEntries(
  rootPid: number,
  entries: ReadonlyMap<number, ProcessEntry>,
): Map<number, ProcessEntry> {
  const children = childrenByParent(entries.values());
  const found = new Map<number, ProcessEntry>([[rootPid, entries.get(rootPid)!]]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = found.get(queue.shift()!)!;
    for (const child of children.get(parent.pid) ?? []) {
      if (found.has(child.pid) || !bornAfter(child, parent)) continue;
      found.set(child.pid, child);
      queue.push(child.pid);
    }
  }
  return found;
}

function childrenByParent(entries: Iterable<ProcessEntry>): Map<number, ProcessEntry[]> {
  const children = new Map<number, ProcessEntry[]>();
  for (const entry of entries) {
    // pid 0 (System Idle) lists itself as its own parent.
    if (entry.pid === entry.parent) continue;
    const siblings = children.get(entry.parent);
    if (siblings) siblings.push(entry);
    else children.set(entry.parent, [entry]);
  }
  return children;
}

function processSnapshot(args: string[], maxBuffer: number): Promise<Map<number, ProcessEntry>> {
  return new Promise((resolve, reject) => {
    // windows-hide-exempt: POSIX only (ps; Windows reads the process table)
    execFile(
      'ps',
      ['-ww', ...args],
      { encoding: 'utf8', timeout: 2000, maxBuffer },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(parseProcessSnapshot(stdout));
      },
    );
  });
}

/**
 * Foreground jobs and their ancestors, restricted to this PTY's descendants.
 * Keeping ancestors preserves the agent icon while it runs a foreground tool;
 * a background/suspended job or another terminal's agent cannot claim it.
 */
export function* foregroundProcesses(
  rootPid: number,
  entries: ReadonlyMap<number, ProcessEntry>,
  platform: NodeJS.Platform = process.platform,
): Generator<ProcessEntry[], undefined, unknown> {
  if (platform === 'win32') {
    yield* descendantPaths(rootPid, entries);
    return;
  }
  const root = entries.get(rootPid);
  if (!root || /^\?+$/.test(root.tty) || root.foregroundGroup <= 0) return;
  // A bounded ps result can still describe a deep chain with quadratically many
  // ancestor references. Yield one path at a time and bound total traversal too.
  let visits = 0;
  const visit = () => {
    if (++visits > 65_536)
      throw new Error('Terminal process ancestry inspection exceeded capacity');
  };
  for (const entry of entries.values()) {
    visit();
    if (entry.tty !== root.tty || entry.group !== root.foregroundGroup) continue;
    const path: ProcessEntry[] = [];
    const seen = new Set<number>();
    let current: ProcessEntry | undefined = entry;
    while (current && !seen.has(current.pid)) {
      visit();
      if (current.tty !== root.tty || /[TtZ]/.test(current.state)) break;
      seen.add(current.pid);
      path.push(current);
      if (current.pid === rootPid) {
        yield path.reverse();
        break;
      }
      current = entries.get(current.parent);
    }
  }
}

/**
 * Windows has no job control, so every descendant of the PTY's root counts as
 * foreground: each root-to-leaf path below `rootPid` is yielded, following
 * only creation-consistent links (bornAfter), and the caller's one-agent rule
 * settles ambiguity. Traversal is bounded as on POSIX.
 */
function* descendantPaths(
  rootPid: number,
  entries: ReadonlyMap<number, ProcessEntry>,
): Generator<ProcessEntry[], undefined, unknown> {
  const root = entries.get(rootPid);
  if (!root) return;
  const children = childrenByParent(entries.values());
  let visits = 0;
  const visit = () => {
    if (++visits > 65_536)
      throw new Error('Terminal process ancestry inspection exceeded capacity');
  };
  const stack: ProcessEntry[][] = [[root]];
  while (stack.length > 0) {
    visit();
    const path = stack.pop()!;
    const parent = path[path.length - 1]!;
    const next = (children.get(parent.pid) ?? []).filter((child) => {
      visit();
      return !path.some((entry) => entry.pid === child.pid) && bornAfter(child, parent);
    });
    if (next.length === 0) yield path;
    else for (const child of next.reverse()) stack.push([...path, child]);
  }
}

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { win32 } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { system32Path } from './environment.js';
import { WINDOWS_START_STALL_MS } from './windows-start-bounds.js';

/**
 * The Windows replacement for `ps` (docs/engineering/host/windows-native.md, decision 8): one
 * persistent, hidden Windows PowerShell worker answering `Win32_Process`
 * queries over stdin/stdout, so callers pay PowerShell's start-up once rather
 * than on every scan.
 *
 * Measured on Windows 11 (Node 24, ~390 processes, ~190 KB of JSON): the
 * first call, which starts the worker, takes 400-470 ms; warm calls take
 * 75-110 ms. Concurrent calls share one query, results are reused for
 * 250 ms, and an idle worker exits after 30 s.
 *
 * Starting the worker and answering a query have separate bounds. Measured
 * on 2026-12-10 on a Windows 11 build 26300 machine with 32 logical cores:
 * on a quiet machine PowerShell wrote its first output 467 to 542 ms after
 * it was started and a first query took 620 to 720 ms more. While tests
 * wrote and ran newly built executables beside it, starting any programme
 * sometimes stalled (cmd.exe up to 5.1 s, PowerShell's first output up to
 * 16.2 s), while the query itself never took longer and a worker that was
 * already running never took more than 1.5 s. The cause of the stall is not
 * established. So the worker writes a ready line once its setup has run,
 * and a query's bound counts only from the moment it was written to a ready
 * worker.
 */

export interface WindowsProcess {
  readonly pid: number;
  readonly ppid: number;
  /** As Windows reports it, e.g. `node.exe`. */
  readonly name: string;
  /** `name` without `.exe`, in lower case: the form process recognition compares. */
  readonly command: string;
  /** Null when Windows withholds it: another user's or a protected process. */
  readonly commandLine: string | null;
  /** Creation time in Unix milliseconds; null for the idle and system pseudo-processes. */
  readonly createdAtMs: number | null;
  /**
   * Its image's full path, which tells a GUI programme (peSubsystem). Null
   * when Windows withholds it (another user's or a protected process);
   * absent from a table that does not read it.
   */
  readonly executablePath?: string | null;
}

/**
 * How long a new worker may take to write its ready line, after which it is
 * stopped and the next call starts another. Starting a programme on Windows
 * was seen to stall for up to 16.2 s (see above), so this allows such a
 * stall with margin. It is spent only while a worker starts: no worker is
 * started ahead of a query, nor kept for longer than before.
 */
export const WINDOWS_PROCESS_TABLE_START_MS = WINDOWS_START_STALL_MS;

/**
 * How long one query to a ready worker may take, counted from the moment it
 * was written, after which the worker is replaced. A first query took at
 * most 720 ms and a running worker at most 1.5 s in the measurements above.
 */
export const WINDOWS_PROCESS_TABLE_QUERY_MS = 8_000;

export interface WindowsProcessTableOptions {
  /** The worker to run; Windows PowerShell 5.1 by default. Tests substitute a fake. */
  worker?: { file: string; args: readonly string[] };
  /** How long a result is reused; 250 ms by default. */
  cacheMs?: number;
  /**
   * Bound on one query, counted from when it was written to a ready worker,
   * after which the worker is replaced; WINDOWS_PROCESS_TABLE_QUERY_MS by default.
   */
  timeoutMs?: number;
  /**
   * Bound on a new worker's start, up to its ready line, after which it is
   * stopped and replaced on the next call; WINDOWS_PROCESS_TABLE_START_MS by default.
   */
  startTimeoutMs?: number;
  /** Idle time before the worker exits; 30 s by default. */
  idleMs?: number;
  /** Bound on one answer; 16 MiB by default. */
  maxOutputBytes?: number;
}

const POWERSHELL_ARGS = [
  '-NoLogo',
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
  '-Command',
  '-',
];

/**
 * The worker's setup, then its ready line. The marker carries the worker's
 * random token and is assembled from parts, so its text never appears in
 * what the worker is sent and nothing else can be taken for it.
 */
function setup(token: string): string {
  return (
    "$ProgressPreference = 'SilentlyContinue'; $ErrorActionPreference = 'Stop'; " +
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; ' +
    `[Console]::Out.Write('__PUDDLE_PROCESS_TABLE_READY_' + '${token}' + '__' + [char]10); ` +
    '[Console]::Out.Flush()\n'
  );
}

/** The ready line a worker with `token` writes once its setup has run. */
const readyLine = (token: string) => `__PUDDLE_PROCESS_TABLE_READY_${token}__\n`;

/** One line: compact JSON (or `{"error": …}`), then a newline, the marker and a newline. */
function query(marker: string): string {
  return (
    'try { $r = @(Get-CimInstance -ClassName Win32_Process -Property ' +
    'ProcessId,ParentProcessId,Name,CommandLine,CreationDate,ExecutablePath | ForEach-Object { ' +
    '[pscustomobject]@{ p = $_.ProcessId; q = $_.ParentProcessId; n = $_.Name; ' +
    'c = $_.CommandLine; e = $_.ExecutablePath; t = $(if ($_.CreationDate) { ' +
    '([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null }) } }); ' +
    '[Console]::Out.Write((ConvertTo-Json -InputObject $r -Compress -Depth 2)) } ' +
    'catch { [Console]::Out.Write(\'{"error":\' + ' +
    "(ConvertTo-Json -InputObject ([string]$_.Exception.Message) -Compress) + '}') }; " +
    `[Console]::Out.Write([string][char]10 + '${marker}' + [char]10); [Console]::Out.Flush()\n`
  );
}

export interface WindowsProcessListOptions {
  /**
   * Only a snapshot begun after this call, never a cached or already running
   * one: what stopping a process tree needs to see the children started
   * before it stopped their parents.
   */
  fresh?: boolean;
}

export class WindowsProcessTable {
  private readonly options: Required<WindowsProcessTableOptions>;
  private worker: TableWorker | null = null;
  private inflight: Promise<readonly WindowsProcess[]> | null = null;
  private inflightStartedAt = 0;
  private cached: { at: number; startedAt: number; processes: readonly WindowsProcess[] } | null =
    null;
  private idle: NodeJS.Timeout | null = null;

  constructor(options: WindowsProcessTableOptions = {}) {
    this.options = {
      worker: options.worker ?? {
        file: system32Path(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe')),
        args: POWERSHELL_ARGS,
      },
      cacheMs: options.cacheMs ?? 250,
      timeoutMs: options.timeoutMs ?? WINDOWS_PROCESS_TABLE_QUERY_MS,
      startTimeoutMs: options.startTimeoutMs ?? WINDOWS_PROCESS_TABLE_START_MS,
      idleMs: options.idleMs ?? 30_000,
      maxOutputBytes: options.maxOutputBytes ?? 16 * 1024 * 1024,
    };
  }

  /**
   * Every process, as one snapshot. Rejects when the worker does not start
   * in time, or the query fails or times out.
   */
  async list(options: WindowsProcessListOptions = {}): Promise<WindowsProcess[]> {
    const since = performance.now();
    for (;;) {
      const cached = this.cached;
      if (
        cached &&
        (options.fresh
          ? cached.startedAt >= since
          : performance.now() - cached.at < this.options.cacheMs)
      ) {
        return [...cached.processes];
      }
      if (this.inflight && (!options.fresh || this.inflightStartedAt >= since)) {
        return [...(await this.inflight)];
      }
      if (this.inflight) {
        // The worker answers one query at a time: wait for the older one.
        await this.inflight.catch(() => undefined);
        continue;
      }
      const startedAt = performance.now();
      this.inflightStartedAt = startedAt;
      this.inflight = this.query(startedAt).finally(() => {
        this.inflight = null;
      });
    }
  }

  /**
   * Starts the worker when none runs, without a query, so a read soon after
   * need not wait for PowerShell to start: a caller with other work to do
   * before its snapshot begins lets the start overlap that work. It queries
   * nothing, so it cannot answer a fresh read. A worker that is not asked
   * stops when idle, as after a query, and holds nothing open meanwhile.
   */
  prepare(): void {
    if (this.inflight || (this.worker && !this.worker.dead)) return;
    this.start();
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), this.options.idleMs);
    this.idle.unref();
  }

  /** Stops the worker now; a later `list` starts a new one. */
  close(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.worker?.stop();
    this.worker = null;
  }

  private async query(startedAt: number): Promise<readonly WindowsProcess[]> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const worker = this.worker && !this.worker.dead ? this.worker : this.start();
    try {
      const body = await worker.request(this.options.timeoutMs, this.options.maxOutputBytes);
      const processes = parseProcesses(body);
      this.cached = { at: performance.now(), startedAt, processes };
      return processes;
    } finally {
      this.idle = setTimeout(() => this.close(), this.options.idleMs);
      this.idle.unref();
    }
  }

  private start(): TableWorker {
    const worker = new TableWorker(this.options.worker, this.options.startTimeoutMs, () => {
      if (this.worker === worker) this.worker = null;
    });
    this.worker = worker;
    return worker;
  }
}

let shared: WindowsProcessTable | null = null;

/** Every process on this Windows machine, from the shared persistent worker. */
export function listWindowsProcesses(
  options: WindowsProcessListOptions = {},
): Promise<WindowsProcess[]> {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('The Windows process table is only available on Windows'));
  }
  shared ??= new WindowsProcessTable();
  return shared.list(options);
}

/**
 * Starts the shared worker ahead of a read (`WindowsProcessTable.prepare`).
 * Does nothing off Windows.
 */
export function prepareWindowsProcesses(): void {
  if (process.platform !== 'win32') return;
  shared ??= new WindowsProcessTable();
  shared.prepare();
}

/** Prints the SID the process `PUDDLE_PID` runs as, or nothing when Windows will not say. */
const OWNER = [
  "$ErrorActionPreference = 'Stop'",
  '$p = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = " + [uint32]$env:PUDDLE_PID)',
  'if ($p) {',
  '  $o = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid',
  '  if ($o.ReturnValue -eq 0) { [Console]::Out.Write($o.Sid) }',
  '}',
].join('\n');

/**
 * The SID a Windows process runs as, through `Win32_Process.GetOwnerSid`:
 * null when no such process runs or Windows withholds its owner (a protected
 * process). Rejects when PowerShell fails.
 */
export function windowsProcessOwnerSid(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return Promise.reject(new RangeError(`Invalid process id: ${pid}`));
  }
  return new Promise((resolve, reject) => {
    execFile(
      system32Path(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe')),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', OWNER],
      {
        env: { ...process.env, PUDDLE_PID: String(pid) },
        windowsHide: true,
        timeout: 30_000,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error) return reject(error);
        const sid = stdout.trim();
        resolve(/^S-1-\d+(?:-\d+)+$/.test(sid) ? sid : null);
      },
    );
  });
}

/**
 * What is known about the root of a Windows process tree, beyond its pid.
 * Windows never re-parents an orphan and soon reuses a dead process's pid,
 * so a parent link only counts when the child is not older than its parent,
 * and below a root that has exited only when the child was created during
 * the root's lifetime.
 */
export interface ProcessTreeRoot {
  readonly pid: number;
  /** Its creation time, from an earlier table: tells the root from a later holder of its pid. */
  readonly createdAtMs?: number | null;
  /** A lower bound on its creation time: the clock just before it was started. */
  readonly startedAtMs?: number;
  /** An upper bound on its creation time: a holder of its pid created later is another process. */
  readonly createdBeforeMs?: number;
  /** It has exited, at or before this time: whoever holds its pid now is another process. */
  readonly exitedAtMs?: number;
  /**
   * Should it have exited, it did so before this time: a process naming its
   * pid created later is a child of a later holder of that pid.
   */
  readonly exitedBeforeMs?: number;
}

/**
 * Slack between this process's clock and the creation times Windows
 * records: measured within 10 ms of each other on Windows 11.
 */
const CLOCK_SLACK_MS = 100;

/**
 * The tree below `root` in one table, the root itself first when it is
 * still running, parents always before their children.
 *
 * A running root is the table's holder of its pid, when that holder was
 * created when the root was (`createdAtMs`), or not before it was started
 * (`startedAtMs`) nor after `createdBeforeMs`. A root that has exited is gone
 * from the table, but its children still name its pid: they are the
 * processes naming it that were created after it was started and before
 * both any later holder of its pid was and the root's exit (`exitedAtMs`,
 * `exitedBeforeMs`). Without a creation time or a start time nothing tells a
 * dead root's children from an earlier holder's, so there are none; without
 * an exit bound and with no holder, every later process naming the pid
 * counts. A process whose creation time is unknown is never followed: only
 * the idle and system pseudo-processes lack one. A process below the root
 * that `spare` names is left out, with everything below it; the root never is.
 */
export function windowsProcessTree(
  table: readonly WindowsProcess[],
  root: ProcessTreeRoot,
  spare?: (entry: WindowsProcess) => boolean,
): WindowsProcess[] {
  const byPid = new Map(table.map((entry) => [entry.pid, entry]));
  const holder = byPid.get(root.pid);
  const running =
    holder !== undefined &&
    holder.createdAtMs !== null &&
    root.exitedAtMs === undefined &&
    (root.createdAtMs !== undefined && root.createdAtMs !== null
      ? holder.createdAtMs === root.createdAtMs
      : (root.startedAtMs === undefined ||
          holder.createdAtMs >= root.startedAtMs - CLOCK_SLACK_MS) &&
        (root.createdBeforeMs === undefined ||
          holder.createdAtMs <= root.createdBeforeMs + CLOCK_SLACK_MS));
  if (running) return [holder, ...windowsDescendantsOf(table, [holder], undefined, spare)];
  const from =
    root.createdAtMs ??
    (root.startedAtMs === undefined ? undefined : root.startedAtMs - CLOCK_SLACK_MS);
  if (from === undefined) return [];
  const until = Math.min(
    holder !== undefined ? (holder.createdAtMs ?? -Infinity) : Infinity,
    (root.exitedAtMs ?? Infinity) + CLOCK_SLACK_MS,
    (root.exitedBeforeMs ?? Infinity) + CLOCK_SLACK_MS,
  );
  const orphans = table.filter(
    (entry) =>
      entry.ppid === root.pid &&
      entry.pid !== root.pid &&
      entry.createdAtMs !== null &&
      entry.createdAtMs >= from &&
      entry.createdAtMs < until &&
      !spare?.(entry),
  );
  return [...orphans, ...windowsDescendantsOf(table, orphans, undefined, spare)];
}

/**
 * Every descendant of `parents` (processes from this or an earlier table,
 * running or not) in `table`, by creation-consistent links, parents first,
 * excluding the parents themselves. A parent that has exited keeps its
 * children up to the creation of whichever process holds its pid now, and
 * up to `exitedBefore(parent)`, a time by which it is known to have exited
 * should it have: after that its pid may have named a process that has
 * exited too, whose children name it as well. A parent with neither keeps
 * every later child naming its pid. A process `spare` names is left out,
 * and so is everything below it.
 */
export function windowsDescendantsOf(
  table: readonly WindowsProcess[],
  parents: readonly WindowsProcess[],
  exitedBefore?: (parent: WindowsProcess) => number | undefined,
  spare?: (entry: WindowsProcess) => boolean,
): WindowsProcess[] {
  const byPid = new Map(table.map((entry) => [entry.pid, entry]));
  const childrenOf = new Map<number, WindowsProcess[]>();
  for (const entry of table) {
    if (entry.pid === entry.ppid) continue; // the idle process is its own parent
    const siblings = childrenOf.get(entry.ppid);
    if (siblings) siblings.push(entry);
    else childrenOf.set(entry.ppid, [entry]);
  }
  const key = (entry: WindowsProcess) => `${entry.pid}@${entry.createdAtMs}`;
  const seen = new Set(parents.map(key));
  const found: WindowsProcess[] = [];
  const queue = [...parents];
  while (queue.length > 0) {
    const parent = queue.shift()!;
    if (parent.createdAtMs === null) continue;
    const holder = byPid.get(parent.pid);
    const until =
      holder?.createdAtMs === parent.createdAtMs
        ? Infinity // still running: nothing else can hold its pid
        : Math.min(
            holder === undefined ? Infinity : (holder.createdAtMs ?? -Infinity),
            (exitedBefore?.(parent) ?? Infinity) + CLOCK_SLACK_MS,
          );
    for (const child of childrenOf.get(parent.pid) ?? []) {
      if (child.createdAtMs === null || seen.has(key(child))) continue;
      if (child.createdAtMs < parent.createdAtMs || child.createdAtMs >= until) continue;
      seen.add(key(child));
      if (spare?.(child)) continue;
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

interface PendingQuery {
  /** Written to the worker: false while it waits for the worker to be ready. */
  sent: boolean;
  timeoutMs: number;
  marker: string;
  end: string;
  text: string;
  bytes: number;
  maxBytes: number;
  decoder: StringDecoder;
  settle: (error: Error | null, body?: string) => void;
}

/**
 * The worker process. Its handles hold the event loop only while a query is
 * outstanding, including one waiting for the worker to be ready, so an idle
 * worker never keeps the host process alive; when the host exits,
 * PowerShell reads end-of-file on stdin and exits too. A query is written
 * only once the worker has written its ready line, and its bound counts from
 * then; the start has its own bound.
 */
class TableWorker {
  dead = false;
  private readonly child: ChildProcess;
  private readonly token = randomBytes(8).toString('hex');
  private sequence = 0;
  private stderr = '';
  private pending: PendingQuery | null = null;
  private ready = false;
  /** What the worker wrote before its ready line, its tail only. */
  private startup = '';
  private readonly startupDecoder = new StringDecoder('utf8');
  private startTimer: NodeJS.Timeout | null;
  private queryTimer: NodeJS.Timeout | null = null;

  constructor(
    spec: { file: string; args: readonly string[] },
    private readonly startTimeoutMs: number,
    private readonly onExit: () => void,
  ) {
    this.child = spawn(spec.file, [...spec.args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdin!.on('error', () => this.stop());
    this.child.stdout!.on('error', () => this.stop());
    this.child.stderr!.on('error', () => {});
    this.child.stdout!.on('data', (chunk: Buffer) => this.receive(chunk));
    this.child.stderr!.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-2048);
    });
    this.child.on('error', (err) => this.exited(err.message));
    this.child.on('exit', (code) => this.exited(`exit code ${code}`));
    this.startTimer = setTimeout(() => this.startFailed(), startTimeoutMs);
    this.child.stdin!.write(setup(this.token));
    this.reference(false);
  }

  request(timeoutMs: number, maxBytes: number): Promise<string> {
    if (this.dead) return Promise.reject(new Error('The process table worker has exited'));
    if (this.pending) return Promise.reject(new Error('The process table worker is busy'));
    const marker = `__PUDDLE_PROCESS_TABLE_END_${this.token}_${++this.sequence}__`;
    return new Promise((resolve, reject) => {
      this.pending = {
        sent: false,
        timeoutMs,
        marker,
        end: `\n${marker}\n`,
        text: '',
        bytes: 0,
        maxBytes,
        decoder: new StringDecoder('utf8'),
        settle: (error, body) => {
          if (this.queryTimer) clearTimeout(this.queryTimer);
          this.queryTimer = null;
          this.pending = null;
          this.reference(false);
          if (error) reject(error);
          else resolve(body!);
        },
      };
      this.reference(true);
      if (this.ready) this.send();
    });
  }

  stop(): void {
    if (!this.dead) this.child.kill();
    this.exited('stopped');
  }

  /** Writes the waiting query to the ready worker; its bound starts now. */
  private send(): void {
    const pending = this.pending;
    if (!pending || pending.sent) return;
    pending.sent = true;
    this.queryTimer = setTimeout(() => {
      this.pending?.settle(
        new Error(`The process table query timed out after ${pending.timeoutMs} ms`),
      );
      this.stop();
    }, pending.timeoutMs);
    this.child.stdin!.write(query(pending.marker));
  }

  private startFailed(): void {
    this.startTimer = null;
    if (this.ready || this.dead) return;
    const detail = this.stderr.trim();
    this.pending?.settle(
      new Error(
        `The process table worker did not start within ${this.startTimeoutMs} ms` +
          (detail ? `: ${detail}` : ''),
      ),
    );
    this.stop();
  }

  private receive(chunk: Buffer): void {
    if (!this.ready) {
      const line = readyLine(this.token);
      // The line may straddle chunks: search from just before the new text.
      const from = Math.max(0, this.startup.length - line.length);
      this.startup += this.startupDecoder.write(chunk);
      if (this.startup.indexOf(line, from) === -1) {
        this.startup = this.startup.slice(-2 * line.length);
        return;
      }
      // Nothing else is expected before the first query is written.
      this.ready = true;
      this.startup = '';
      if (this.startTimer) clearTimeout(this.startTimer);
      this.startTimer = null;
      this.send();
      return;
    }
    const pending = this.pending;
    if (!pending?.sent) return; // nothing is expected between queries
    pending.bytes += chunk.length;
    if (pending.bytes > pending.maxBytes) {
      pending.settle(new Error(`The process table answer exceeded ${pending.maxBytes} bytes`));
      this.stop();
      return;
    }
    // The marker may straddle chunks: search from just before the new text.
    const from = Math.max(0, pending.text.length - pending.end.length);
    pending.text += pending.decoder.write(chunk);
    const at = pending.text.indexOf(pending.end, from);
    if (at !== -1) pending.settle(null, pending.text.slice(0, at));
  }

  private exited(reason: string): void {
    if (this.dead) return;
    this.dead = true;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
    this.reference(false);
    const detail = this.stderr.trim();
    this.pending?.settle(
      new Error(`The process table worker stopped (${reason})${detail ? `: ${detail}` : ''}`),
    );
    this.onExit();
  }

  /**
   * The child and its pipes, and the start bound while a query waits for the
   * worker to be ready: held only while a query is outstanding.
   */
  private reference(on: boolean): void {
    const handles = [this.child, this.child.stdin, this.child.stdout, this.child.stderr];
    for (const handle of handles as Array<{ ref?: () => void; unref?: () => void } | null>) {
      if (on) handle?.ref?.();
      else handle?.unref?.();
    }
    if (on && !this.ready) this.startTimer?.ref();
    else this.startTimer?.unref();
  }
}

function parseProcesses(body: string): readonly WindowsProcess[] {
  const parsed: unknown = JSON.parse(body);
  if (!Array.isArray(parsed)) {
    const message = (parsed as { error?: unknown } | null)?.error;
    throw new Error(`The process table query failed: ${String(message ?? 'unexpected answer')}`);
  }
  const processes: WindowsProcess[] = [];
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { p, q, n, c, e, t } = entry as Record<string, unknown>;
    if (!isId(p) || !isId(q) || typeof n !== 'string') continue;
    processes.push(
      windowsProcessEntry({
        pid: p,
        ppid: q,
        name: n,
        commandLine: typeof c === 'string' ? c : null,
        createdAtMs: typeof t === 'number' && Number.isFinite(t) ? t : null,
        executablePath: typeof e === 'string' ? e : null,
      }),
    );
  }
  return Object.freeze(processes);
}

/**
 * One row as every Windows table builds it, whatever it was read from: the
 * derived `command`, and an empty path read as none. Another source of the
 * same rows builds them here, so what is matched and fingerprinted cannot
 * drift between sources.
 */
export function windowsProcessEntry(row: {
  pid: number;
  ppid: number;
  name: string;
  commandLine: string | null;
  createdAtMs: number | null;
  executablePath: string | null;
}): WindowsProcess {
  return Object.freeze({
    pid: row.pid,
    ppid: row.ppid,
    name: row.name,
    command: row.name.replace(/\.exe$/i, '').toLowerCase(),
    commandLine: row.commandLine,
    createdAtMs: row.createdAtMs,
    executablePath: row.executablePath === '' ? null : row.executablePath,
  });
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

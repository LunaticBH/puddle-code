import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { CONPTY_HELPER_IMAGE, conptyHelperPath } from './conpty-helper-path.js';

/**
 * The ConPTY helper (docs/engineering/host/windows-native.md, decision 8): what tells the daemon
 * which processes are attached to each PTY's console, so that a PTY's end
 * ends exactly those, as a hang-up ends a POSIX terminal's session.
 *
 * Windows records, for every process, the console host it is attached to
 * (NtQueryInformationProcess, ProcessConsoleHostProcess; cleared when it
 * frees its console, but left as it was when the host is terminated, so it
 * counts only for a process created after the host), and a console lists
 * its own processes (GetConsoleProcessList, from a process attached to it
 * for a moment). A PTY's console host is the headless `conhost.exe` its
 * root runs in: the root names it; should the root have gone already, the
 * daemon, which notes every spawn, picks the one only this spawn could have
 * created (chooseHost). A process that left the console (a GUI programme
 * and all it starts, a detached process, one started in a console of its
 * own such as PowerShell's `Start-Process`) is not attached to it and is
 * never named here, as `nohup`, `setsid` and GUI launches survive a
 * hang-up; nor is a GUI programme that attached to it of its own accord,
 * or anything that programme started.
 *
 * The helper holds every process it names open (a SYNCHRONIZE handle), the
 * root and the console host from just after `pty.spawn` and each member
 * from when it was listed, so that a pid it names can never be another
 * process's by the time the daemon acts on it: it ends only processes it
 * holds. It runs no job objects: what it names is the console's, however a
 * process got there, and nothing it holds ends with it.
 *
 * Node has no API for any of this, so the helper is a small prebuilt
 * executable, `puddle-conpty.exe` (conpty-helper.cs, compiled by the .NET
 * Framework that ships with Windows; found beside the daemon's modules,
 * conpty-helper-path.ts), one hidden process per process that holds PTYs or
 * stops consoles (the daemon, each runtime owner, the supervisor), started
 * as a libuv child so that it ends with that process. It answers requests
 * on stdin, where numbers are all that cross. It starts in a fraction of a
 * second; a request takes a few milliseconds. Where it cannot start (a
 * policy that blocks the executable), what holds PTYs falls back on what
 * node-pty itself can do. Kept under its first name, the job host's:
 * `ConptyJobs` is what the daemon passes.
 */

/** A process attached to a PTY's console, held open by the helper. */
export interface ConsoleMember {
  pid: number;
  /** Its creation time, Unix ms, as Windows records it. */
  createdAtMs: number;
  /** Its key for `terminate`. */
  key: string;
  /** Its image is a GUI programme (PE subsystem 2): never ended. */
  gui: boolean;
  /**
   * A GUI programme started it, or one of its ancestors below the PTY's
   * root (one that attached to the console and started console
   * programmes in it): never ended either.
   */
  guiStarted: boolean;
  /**
   * The console host Windows last recorded for it: 0 for none, -1 when
   * Windows will not say. Windows leaves it as it was when a host is
   * terminated, so it names this console only for a process created after
   * the host was.
   */
  consoleHost: number;
  /** The console's own process list named it (only when the scan attached to it). */
  listed: boolean;
}

export interface ConsoleScan {
  rootAlive: boolean;
  hostAlive: boolean;
  /** Every process attached to the console, the root included while it runs. */
  members: ConsoleMember[];
}

/** One PTY as the helper holds it; every method never rejects. */
export interface ConptyConsole {
  /** The root's creation time; null when it had already exited, or its pid named another process. */
  readonly rootCreatedAtMs: number | null;
  /** The PTY's headless console host, held open; null when it could not be told apart. */
  readonly host: { pid: number; createdAtMs: number } | null;
  /** Whether the root and the console host still run; null when the helper did not answer. */
  alive(): Promise<{ root: boolean; host: boolean } | null>;
  /**
   * What is attached to the console now, each process held open from now on.
   * With `attach`, the helper also reads the console's own list, attaching
   * to it for a moment: never while the console is being closed, whose
   * close would end the helper with its members. Nor once `attachByMs`
   * (Unix ms) has passed, or later than ATTACH_MARGIN_MS before the
   * helper's own bound on the answer: whoever asked may have given up on
   * it by then and closed the console. While the host is not told apart,
   * it reads the root's console only when this PTY's spawn could have
   * created it (never the parent's, which a GUI root may attach to), and
   * names only what was created after that host. Null when it did not answer.
   */
  scan(options: { attach: boolean; attachByMs?: number }): Promise<ConsoleScan | null>;
  /**
   * Ends held processes: members by key, `root`, `host` (never a GUI member,
   * nor one a GUI programme started). Resolves with how many.
   */
  terminate(keys: readonly string[]): Promise<number>;
  /** Lets go of every process held for this PTY (once its teardown is over). */
  release(): void;
}

/** When `pty.spawn` began and returned, by this process's clock. */
export interface SpawnWindow {
  startedAtMs: number;
  spawnedAtMs: number;
}

export interface ConptyJobs {
  /**
   * Holds the root `pid`, provided this process created it between `fromMs`
   * and `toMs` (Unix ms; a process created at any other time holds a pid
   * the root has given up) and no other spawn of this process's could have
   * (attributeRoot), and its console host: the one the root runs in, or,
   * should the root have exited already, the headless host this process
   * created that only this spawn could have (chooseHost). Resolves null
   * when the helper is not available or did not answer in time.
   */
  track(
    pid: number,
    createdWithin: { fromMs: number; toMs: number; startedAtMs?: number; spawnedAtMs?: number },
  ): Promise<ConptyConsole | null>;
  /** Resolves once the helper can take requests, or cannot start; never rejects. */
  ready(): Promise<boolean>;
  /**
   * This process's creation time (Unix ms, as Windows records it), which
   * with its pid names it in the owner's roots record (pty-roots.ts); null
   * when the helper is not available, did not answer or could not show it.
   * Optional, so that test stand-ins may leave it out.
   */
  created?(): Promise<number | null>;
}

/** A process the supervisor asked about (ConsoleInspector.classify). */
export interface ClassifiedProcess {
  pid: number;
  createdAtMs: number;
  key: string;
  gui: boolean;
  /** The console host it is attached to: 0 for none (a detached process), -1 unknown. */
  consoleHost: number;
}

/** What the resident supervisor asks of a helper of its own (supervision/reap-daemon.ts). */
export interface ConsoleInspector {
  ready(): Promise<boolean>;
  /**
   * Holds the console host a crashed daemon `parentPid` recorded, if it
   * still is that process (`createdAtMs`, a headless conhost.exe child of
   * that daemon); `'gone'` when the helper answered that it no longer is;
   * null on no answer (or a request it could not make), which never says
   * that the host has gone. With it the PTY's `root`, while it still is the
   * process recorded (the console's `rootCreatedAtMs` says whether it is
   * held).
   */
  adopt(host: {
    pid: number;
    createdAtMs: number;
    parentPid: number;
    root?: { pid: number; createdAtMs: number };
  }): Promise<ConptyConsole | 'gone' | null>;
  /**
   * Holds each process still running as created then and says what it is,
   * for `terminate` on the returned console; null on no answer.
   */
  classify(
    processes: readonly { pid: number; createdAtMs: number }[],
  ): Promise<{ console: ConptyConsole; processes: ClassifiedProcess[] } | null>;
}

/**
 * A terminal root another process spawned (a runtime owner's) and its
 * console host, as the helper holds them for a read (`consoleOf`): only what
 * is attached to that console can be read, nothing can be ended.
 */
export interface HeldConsole {
  /** The root's creation time, Unix ms, as Windows records it. */
  readonly rootCreatedAtMs: number;
  /** The headless console host it runs in, held open. */
  readonly host: { pid: number; createdAtMs: number };
  /**
   * What is attached to the console now, each process held open, from the
   * console's own list read through the root (attaching to it for a moment,
   * as a scan does), or by a whole scan when that list cannot be read; null
   * when the helper did not answer or the hold was released.
   */
  members(): Promise<ConsoleScan | null>;
  /** Lets go of every process held for this read. */
  release(): void;
}

/** What the migration preflight asks of the daemon's own helper (sessions/migration/windows-consoles.ts). */
export interface ConsoleReader {
  /**
   * Holds the root `pid`, provided it runs and was created no later than
   * `notAfterMs` (Unix ms; one created later holds a pid the root gave up),
   * with the headless console host its parent created for it. `'gone'` when
   * no process runs as `pid`, `'other'` when one created later does (or a
   * console host), `'none'` when the root runs in no such host (a GUI
   * programme, or one in a console of its own); null when the helper is not
   * available or did not answer (an executable built before this request
   * answers `error usage`, which counts as none).
   */
  consoleOf(
    pid: number,
    notAfterMs: number,
  ): Promise<HeldConsole | 'gone' | 'other' | 'none' | null>;
}

/**
 * The helper's first line: `ready <protocol version>`. A helper that greets
 * otherwise (an executable built from an older source) is refused, as one
 * that cannot start is (conpty-helper.cs, `Greeting`).
 */
export const CONPTY_HELPER_GREETING = 'ready 3';

/** Windows paths compare without case, whichever separator they use. */
const windowsPath = (path: string) =>
  path
    .toLowerCase()
    .replace(/[\\/]+/g, '\\')
    .replace(/\\$/, '');

/**
 * Whether a process is a ConPTY helper: its image is `puddle-conpty.exe` in
 * one of `directories` (the test suites' process guard leaves it be, as it
 * ends with the process that started it).
 */
export function isConptyHelper(
  entry: { name: string; executablePath: string | null },
  directories: readonly string[],
): boolean {
  if (entry.name.toLowerCase() !== CONPTY_HELPER_IMAGE) return false;
  const image = entry.executablePath;
  if (!image) return false;
  return directories.some(
    (directory) => directory !== '' && windowsPath(image).startsWith(`${windowsPath(directory)}\\`),
  );
}

/** The job a process was started in, as the helper reads it (`inheritedJob`). */
export interface InheritedJob {
  /** It is in a job. */
  inJob: boolean;
  /**
   * Closing a job it is in ends it: the helper's own job, which is the
   * caller's or one above it. A kill-on-close job above the one read is not
   * seen, so false never proves that no job up the chain kills on close.
   */
  killOnClose: boolean;
  /** A process in the job read may start children outside it. */
  breakawayAllowed: boolean;
}

/**
 * Why a job reading is unknown (`inheritedJob`): the helper did not start,
 * did not answer once started, or answered without a job it could show.
 */
export type InheritedJobUnknown = 'not-started' | 'not-answered' | 'not-shown';

/**
 * The job this process was started in, or null when that is unknown: the
 * helper could not start or answer within its bounds (`answerMs`, 5 s by default), or
 * could not show that what it read is this process's job. Whoever asks must
 * treat null as unknown, never as "no job".
 *
 * The helper is started detached, so that libuv puts it in no job of its
 * own, and is told this process's pid. It lands in this process's job only
 * when that job keeps its children: libuv's own job (that of any
 * non-detached libuv child) and any job with silent breakaway let them
 * leave, and the helper then sits in a job further up, or in none. So it
 * answers only what it can show (conpty-helper.cs, `Job`): no job when this
 * process is in none; a kill-on-close job when its own job kills on close
 * (closing it ends this process too); this process's own job when its job
 * allows breakaway openly; otherwise unknown. Only one job is read, so a
 * kill-on-close job further up the chain is missed. Windows only.
 *
 * The helper reads this process's job when asked, not when it starts. A
 * process can be in a job after its own first ordinary libuv child even
 * though it was started in none: observed on 2026-12-10 with Node 24.14.1
 * (libuv 1.51.0) on Windows 11 build 26300, where a node process outside
 * every job read `ok 0 0 0` before that child and `unknown` after it (the
 * process in a job, the detached helper in none). Why, and whether Node
 * 22.21.1 does the same, is not established. So a process takes this
 * reading once at its entry, before any ordinary child, and reuses it
 * (entry-job.ts); nothing else should call this.
 *
 * With `startMs`, the helper has that long to start and greet and then
 * `answerMs` to answer, since starting a programme on Windows can stall for
 * seconds while the answer itself never slowed (docs/engineering/host/windows-native.md, decision 8).
 * Without it, `answerMs` bounds both together. Whenever the answer is null,
 * `unknown` is told why: the helper did not start (it could not be started,
 * exited or greeted as another version first, or did not greet within its
 * start bound), did not answer after it greeted, or answered without a job
 * it could show is this process's. An answer that shows a job, however it
 * kills, is never unknown.
 */
export function inheritedJob(
  options: {
    worker?: { file: string; args: readonly string[] };
    startMs?: number;
    answerMs?: number;
    unknown?: (why: InheritedJobUnknown) => void;
  } = {},
): Promise<InheritedJob | null> {
  const worker = options.worker ?? { file: conptyHelperPath(), args: [] };
  const answerMs = options.answerMs ?? 5_000;
  let child: ChildProcess;
  try {
    child = spawn(worker.file, [...worker.args], {
      detached: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    options.unknown?.('not-started');
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let greeted = false;
    let settled = false;
    const finish = (answer: InheritedJob | null, why: InheritedJobUnknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin!.end();
      // It exits once its input closes; one that does not answer is stopped.
      if (answer === null && child.exitCode === null) child.kill();
      if (answer === null) options.unknown?.(why);
      resolve(answer);
    };
    const silent = () => (greeted ? 'not-answered' : 'not-started');
    let timer = setTimeout(() => finish(null, silent()), options.startMs ?? answerMs);
    child.on('error', () => finish(null, silent()));
    child.on('exit', () => finish(null, silent()));
    child.stdin!.on('error', () => {});
    child.stdout!.on('error', () => {});
    const lines = createInterface({ input: child.stdout! });
    lines.on('line', (line) => {
      if (!greeted) {
        greeted = line === CONPTY_HELPER_GREETING;
        if (!greeted) return finish(null, 'not-started');
        if (options.startMs !== undefined) {
          clearTimeout(timer);
          timer = setTimeout(() => finish(null, 'not-answered'), answerMs);
        }
        child.stdin!.write(`1 job ${process.pid}\n`);
        return;
      }
      const match = /^1 ok ([01]) ([01]) ([01])$/.exec(line);
      finish(
        match
          ? {
              inJob: match[1] === '1',
              killOnClose: match[2] === '1',
              breakawayAllowed: match[3] === '1',
            }
          : null,
        'not-shown',
      );
    });
  });
}

export interface ConptyHelperOptions {
  /** The helper to run; the prebuilt executable (conpty-helper-path.ts) by default. Tests substitute a fake. */
  worker?: { file: string; args: readonly string[] };
  /** Bound on the helper's start, up to its greeting; 15 s by default. */
  startMs?: number;
  /** Bound on one answer, after which that request counts as failed; 5 s by default. */
  answerMs?: number;
  /** Told once when a helper that held processes exits: the PTYs it held are no longer told apart. */
  onLost?: (reason: string) => void;
  /** The process that spawns the PTYs, whose child every ConPTY host is; this one by default. */
  parentPid?: number;
  /**
   * Ends the helper (by closing its input) once it has had no request
   * outstanding and held nothing for this long; the next request starts
   * another. Never by default: a helper that holds PTYs lives with its process.
   */
  idleExitMs?: number;
}

/** How long after a helper that could not start (missing, blocked, or of another version) none is tried. */
const RETRY_MS = 5 * 60_000;

/**
 * How long before whoever asked for a scan stops waiting for it the helper
 * stops attaching to the console (`scan`'s `attachByMs`): once it has
 * stopped waiting, it may close the console, whose close would end a
 * helper attached to it, and with the helper every hold it has. Attached,
 * the helper reads the console's list and lets go within a few
 * milliseconds; the margin is for a helper short of CPU meanwhile.
 */
export const ATTACH_MARGIN_MS = 500;

function count(answer: string | null): number {
  const value = answer?.startsWith('ok ') ? Number(answer.slice(3)) : 0;
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** `pid:created:subsystem:host[:listed:guiStarted]` fields; null for anything malformed. */
function fields(item: string, size: number): number[] | null {
  const parts = item.split(':').map(Number);
  return parts.length === size && parts.every((part) => Number.isSafeInteger(part)) ? parts : null;
}

/** A `scan` or `members` reply; null for no answer. */
function parseScan(reply: string | null): ConsoleScan | null {
  if (!reply?.startsWith('ok ')) return null;
  const [, root, hostAlive, ...items] = reply.split(' ');
  const members: ConsoleMember[] = [];
  for (const item of items) {
    const parts = fields(item, 6);
    if (!parts) continue;
    const [pid, createdAtMs, subsystem, consoleHost, listed, guiStarted] = parts as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    members.push({
      pid,
      createdAtMs,
      key: `${pid}@${createdAtMs}`,
      gui: subsystem === 2,
      guiStarted: guiStarted === 1,
      consoleHost,
      listed: listed === 1,
    });
  }
  return { rootAlive: root === '1', hostAlive: hostAlive === '1', members };
}

/**
 * How much nearer the spawn a process is attributed to must be than any
 * other spawn. Measured on Windows 11: `pty.spawn` takes 35-50 ms; it
 * creates the console host 3-15 ms in and the root at its very end
 * (Windows' creation times and this clock agree within a few ms), so a
 * host or root of a neighbouring spawn is some 30 ms further away.
 */
export const ATTRIBUTION_MARGIN_MS = 10;

/** How far apart spawns are remembered for attributing each other's processes. */
const SPAWN_MEMORY_MS = 120_000;

/** This process's recent ConPTY spawns, every PtyManager's and every helper's. */
const spawns: SpawnWindow[] = [];

/**
 * Remembers a ConPTY spawn of this process, so that no process it created
 * is taken for another spawn's (PtyManager notes each one; `track` too),
 * forgetting those long before or after it. Returns the window as
 * remembered.
 */
export function noteConptySpawn(window: SpawnWindow): SpawnWindow {
  for (let index = spawns.length - 1; index >= 0; index--) {
    if (Math.abs(spawns[index]!.spawnedAtMs - window.spawnedAtMs) > SPAWN_MEMORY_MS) {
      spawns.splice(index, 1);
    }
  }
  const known = spawns.find(
    (each) => each.startedAtMs === window.startedAtMs && each.spawnedAtMs === window.spawnedAtMs,
  );
  if (known) return known;
  const noted = { startedAtMs: window.startedAtMs, spawnedAtMs: window.spawnedAtMs };
  spawns.push(noted);
  return noted;
}

/** Whether `atMs` is nearer `edge` of `own` than that of every other spawn, by the margin. */
function nearest(
  atMs: number,
  own: SpawnWindow,
  others: readonly SpawnWindow[],
  edge: keyof SpawnWindow,
): boolean {
  const mine = Math.abs(atMs - own[edge]);
  return others.every(
    (other) => other === own || Math.abs(atMs - other[edge]) - mine >= ATTRIBUTION_MARGIN_MS,
  );
}

/**
 * Whether a root created at `createdAtMs` is `own`'s: node-pty creates the
 * root at the very end of `pty.spawn`, so it is nearer that spawn's end than
 * any other's. A later process of this daemon that took a root's pid (another
 * PTY's root, say) is not.
 */
export function attributeRoot(
  createdAtMs: number,
  own: SpawnWindow,
  others: readonly SpawnWindow[],
): boolean {
  return nearest(createdAtMs, own, others, 'spawnedAtMs');
}

/**
 * The console host of the spawn `own`: the one its root runs in (`named`,
 * created before the root), else the one candidate nearer `own`'s start than
 * any other spawn's and than any other candidate (node-pty creates the host
 * first thing in `pty.spawn`), by the margin; null when none is, as when
 * this PTY's own host has exited and the candidates are other spawns'.
 */
export function chooseHost(
  candidates: readonly { pid: number; createdAtMs: number }[],
  named: number,
  rootCreatedAtMs: number | null,
  own: SpawnWindow,
  others: readonly SpawnWindow[],
): { pid: number; createdAtMs: number } | null {
  if (rootCreatedAtMs !== null && named > 0) {
    const host = candidates.find((candidate) => candidate.pid === named);
    if (host && host.createdAtMs <= rootCreatedAtMs) return host;
  }
  const distance = (candidate: { createdAtMs: number }) =>
    Math.abs(candidate.createdAtMs - own.startedAtMs);
  const fitting = candidates
    .filter((candidate) => nearest(candidate.createdAtMs, own, others, 'startedAtMs'))
    .sort((a, b) => distance(a) - distance(b));
  const [best, next] = fitting;
  if (!best) return null;
  return next && distance(next) - distance(best) < ATTRIBUTION_MARGIN_MS ? null : best;
}

/**
 * The helper process (see the module comment). It is started on first use,
 * or by `ready()`. Its handles hold the event loop only while it starts or a
 * request is outstanding, so an idle helper never keeps its process alive.
 * A helper that exits takes its holds with it and ends nothing; the next
 * request starts another.
 */
export class ConptyHelper implements ConptyJobs, ConsoleInspector, ConsoleReader {
  private readonly worker: { file: string; args: readonly string[] } | undefined;
  private readonly startMs: number;
  private readonly answerMs: number;
  private readonly onLost: ((reason: string) => void) | undefined;
  private readonly parentPid: number;
  private readonly idleExitMs: number | undefined;
  /** The one-shot timer that ends an idle helper (idleExitMs), while one is due. */
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** Until a helper ended for being idle has exited: no request is sent to it. */
  private ending: Promise<void> | null = null;
  private child: ChildProcess | null = null;
  private started: Promise<boolean> | null = null;
  private starting = false;
  /** A helper that never became ready is not tried again before this. */
  private retryAfter = 0;
  private sequence = 0;
  /** Which helper this is: a hold is only ever used with the helper that has it. */
  private generation = 0;
  /** PTYs held and not yet released. */
  private held = 0;
  private readonly waiting = new Map<string, (reply: string | null) => void>();

  constructor(options: ConptyHelperOptions = {}) {
    this.worker = options.worker;
    this.startMs = options.startMs ?? 15_000;
    this.answerMs = options.answerMs ?? 5_000;
    this.onLost = options.onLost;
    this.parentPid = options.parentPid ?? process.pid;
    this.idleExitMs = options.idleExitMs;
  }

  /** The helper's pid while it runs (tests). */
  get pid(): number | undefined {
    return this.child?.pid;
  }

  ready(): Promise<boolean> {
    // A helper that has exited holds nothing any more: a new one may start.
    if (this.started && !this.child && !this.starting && Date.now() >= this.retryAfter) {
      this.started = null;
    }
    return (this.started ??= this.start());
  }

  async created(): Promise<number | null> {
    // The helper answers only for its parent, which is always this process.
    const reply = await this.ask(`created ${process.pid}`);
    const match = /^ok ([1-9][0-9]*)$/.exec(reply ?? '');
    const value = match ? Number(match[1]) : NaN;
    return Number.isSafeInteger(value) ? value : null;
  }

  async track(
    pid: number,
    createdWithin: { fromMs: number; toMs: number; startedAtMs?: number; spawnedAtMs?: number },
  ): Promise<ConptyConsole | null> {
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    const id = `t${++this.sequence}`;
    const { fromMs, toMs } = createdWithin;
    const middle = (fromMs + toMs) / 2;
    const own = noteConptySpawn({
      startedAtMs: createdWithin.startedAtMs ?? middle,
      spawnedAtMs: createdWithin.spawnedAtMs ?? createdWithin.startedAtMs ?? middle,
    });
    const reply = await this.ask(
      `track ${id} ${pid} ${Math.floor(fromMs)} ${Math.ceil(toMs)} ${this.parentPid}`,
    );
    const [state, rootCreated, named, ...listed] = (reply ?? '').split(' ');
    if (!['ok', 'gone', 'other'].includes(state ?? '')) {
      if (reply !== null) void this.ask(`release ${id}`);
      return null;
    }
    // Every spawn whose host the helper saw has been noted by now: the
    // helper read the process table after it was created, and each spawn
    // notes itself as `pty.spawn` returns.
    const others = [...spawns];
    const rootAtMs = Number(rootCreated);
    const rootOk =
      state === 'ok' && Number.isSafeInteger(rootAtMs) && attributeRoot(rootAtMs, own, others);
    const candidates = listed.flatMap((item) => {
      const [hostPid, hostCreated] = item.split('@').map(Number);
      return Number.isSafeInteger(hostPid) && Number.isSafeInteger(hostCreated)
        ? [{ pid: hostPid!, createdAtMs: hostCreated! }]
        : [];
    });
    const host = chooseHost(candidates, Number(named), rootOk ? rootAtMs : null, own, others);
    const claimed = await this.ask(
      `claim ${id} ${rootOk ? 1 : 0} ${host?.pid ?? 0} ${host?.createdAtMs ?? 0}`,
    );
    const [ok, hostPid, hostCreated] = (claimed ?? '').split(' ');
    if (ok !== 'ok') {
      if (claimed !== null) void this.ask(`release ${id}`);
      return null;
    }
    const held = Number(hostPid);
    return this.console(
      id,
      rootOk ? rootAtMs : null,
      Number.isSafeInteger(held) && held > 0
        ? { pid: held, createdAtMs: Number(hostCreated) }
        : null,
    );
  }

  async adopt(host: {
    pid: number;
    createdAtMs: number;
    parentPid: number;
    root?: { pid: number; createdAtMs: number };
  }): Promise<ConptyConsole | 'gone' | null> {
    const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
    const values = [host.pid, host.createdAtMs, host.parentPid];
    if (!values.every(positive)) return null;
    const root =
      host.root && positive(host.root.pid) && positive(host.root.createdAtMs) ? host.root : null;
    const id = `a${++this.sequence}`;
    const reply = await this.ask(
      `adopt ${id} ${values.join(' ')} ${root?.pid ?? 0} ${root?.createdAtMs ?? 0}`,
    );
    if (reply === 'gone') {
      void this.ask(`release ${id}`);
      return 'gone';
    }
    if (!reply?.startsWith('ok ')) return null;
    const [, hostCreated, rootCreated] = reply.split(' ').map(Number);
    return this.console(id, root && positive(rootCreated!) ? rootCreated! : null, {
      pid: host.pid,
      createdAtMs: hostCreated!,
    });
  }

  async classify(
    processes: readonly { pid: number; createdAtMs: number }[],
  ): Promise<{ console: ConptyConsole; processes: ClassifiedProcess[] } | null> {
    const id = `c${++this.sequence}`;
    const keys = processes
      .filter((entry) => Number.isSafeInteger(entry.pid) && entry.pid > 0)
      .filter((entry) => Number.isSafeInteger(entry.createdAtMs))
      .map((entry) => `${entry.pid}@${entry.createdAtMs}`);
    const reply = await this.ask(`classify ${id} ${keys.join(' ')}`.trimEnd());
    if (reply === null || (reply !== 'ok' && !reply.startsWith('ok '))) return null;
    const classified: ClassifiedProcess[] = [];
    for (const item of reply.split(' ').slice(1)) {
      const parts = fields(item, 4);
      if (!parts) continue;
      const [pid, createdAtMs, subsystem, consoleHost] = parts as [number, number, number, number];
      classified.push({
        pid,
        createdAtMs,
        key: `${pid}@${createdAtMs}`,
        gui: subsystem === 2,
        consoleHost,
      });
    }
    return { console: this.console(id, null, null), processes: classified };
  }

  async consoleOf(
    pid: number,
    notAfterMs: number,
  ): Promise<HeldConsole | 'gone' | 'other' | 'none' | null> {
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(notAfterMs)) return null;
    const id = `r${++this.sequence}`;
    // Which helper is asked: the one ready now.
    if (!(await this.ready())) return null;
    const asked = this.generation;
    const reply = await this.ask(`console ${id} ${pid} ${Math.floor(notAfterMs)}`);
    // The helper holds nothing for these.
    if (reply === 'gone' || reply === 'other' || reply === 'none') return reply;
    const match = /^ok ([1-9][0-9]*) ([1-9][0-9]*) ([1-9][0-9]*)$/.exec(reply ?? '');
    if (!match) {
      // Unanswered in time, the helper may still hold the root and its host
      // once it gets to the request: let go of them (an id it does not hold
      // answers ok). A helper that has since exited held nothing.
      if (reply !== null || (asked === this.generation && this.child !== null))
        void this.ask(`release ${id}`);
      return null;
    }
    const host = { pid: Number(match[2]), createdAtMs: Number(match[3]) };
    const generation = this.generation;
    const held = this.console(id, Number(match[1]), host);
    let released = false;
    return {
      rootCreatedAtMs: Number(match[1]),
      host,
      members: async () => {
        if (released || generation !== this.generation || this.child === null) return null;
        // As a scan's: the helper attaches no later than this request's own bound allows.
        const by = Math.floor(Date.now() + this.answerMs - ATTACH_MARGIN_MS);
        return parseScan(await this.ask(`members ${id} ${by}`));
      },
      release: () => {
        released = true;
        held.release();
      },
    };
  }

  /**
   * One snapshot of the whole process table, begun when the helper takes
   * the request up (conpty-helper.cs, `PuddleProcessTable`): the JSON array
   * it wrote, not yet checked (sessions/migration/fast-processes.ts). Null
   * when the helper is not available, fails the request or does not answer
   * in time; an executable built before this request answers `error usage`.
   */
  async processTable(): Promise<string | null> {
    const reply = await this.ask('processes');
    return reply?.startsWith('ok [') ? reply.slice(3) : null;
  }

  private console(
    id: string,
    rootCreatedAtMs: number | null,
    host: { pid: number; createdAtMs: number } | null,
  ): ConptyConsole {
    const generation = this.generation;
    this.held++;
    let released = false;
    // A helper that has exited holds nothing: its PTY is no longer told apart.
    const current = () => !released && generation === this.generation && this.child !== null;
    return {
      rootCreatedAtMs,
      host,
      alive: async () => {
        if (!current()) return null;
        const reply = await this.ask(`alive ${id}`);
        const [ok, root, hostAlive] = (reply ?? '').split(' ');
        return ok === 'ok' ? { root: root === '1', host: hostAlive === '1' } : null;
      },
      scan: async ({ attach, attachByMs }) => {
        if (!current()) return null;
        // No later than the caller's deadline, nor than this request's own
        // bound (ask's, which starts no earlier than now) allows: a number,
        // 0 for no attach at all.
        const asked =
          attachByMs !== undefined && Number.isFinite(attachByMs) ? attachByMs : Infinity;
        const by = attach
          ? Math.floor(Math.min(asked, Date.now() + this.answerMs - ATTACH_MARGIN_MS))
          : 0;
        return parseScan(await this.ask(`scan ${id} ${attach ? 1 : 0} ${by}`));
      },
      terminate: async (keys) => {
        if (!current() || keys.length === 0) return 0;
        const valid = keys.filter((key) => /^(root|host|\d+@\d+)$/.test(key));
        return valid.length === 0 ? 0 : count(await this.ask(`terminate ${id} ${valid.join(' ')}`));
      },
      release: () => {
        if (released) return;
        released = true;
        if (generation !== this.generation) return;
        this.held = Math.max(0, this.held - 1);
        if (this.child !== null) void this.ask(`release ${id}`);
      },
    };
  }

  /** One request; null when the helper is not available, fails it or does not answer in time. */
  private ask(command: string): Promise<string | null> {
    const id = String(++this.sequence);
    this.disarmIdle();
    return (this.ending ?? Promise.resolve())
      .then(() => this.ready())
      .then((up) => {
        const child = this.child;
        if (!up || child === null) return null;
        return new Promise<string | null>((resolve) => {
          // A slow answer fails this request only: stopping the helper would let every hold go.
          const timer = setTimeout(() => settle(null), this.answerMs);
          const settle = (answer: string | null) => {
            clearTimeout(timer);
            this.waiting.delete(id);
            this.reference();
            this.armIdle();
            resolve(answer !== null && answer.startsWith('error') ? null : answer);
          };
          this.waiting.set(id, settle);
          this.reference();
          child.stdin!.write(`${id} ${command}\n`, (err) => {
            if (err) settle(null);
          });
        });
      });
  }

  private start(): Promise<boolean> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      // Resolved at each start, so that a test run's helper (set up after
      // this module loads) is the one started.
      const worker = this.worker ?? { file: conptyHelperPath(), args: [] };
      try {
        child = spawn(worker.file, [...worker.args], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch {
        this.retryAfter = Date.now() + RETRY_MS;
        resolve(false);
        return;
      }
      this.child = child;
      this.generation++;
      this.starting = true;
      let up = false;
      let gone = false;
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        if (!this.starting) return;
        this.starting = false;
        up = ok;
        this.reference();
        resolve(ok);
      };
      // Until it is ready it holds nothing: stopping it then lets nothing go.
      const timer = setTimeout(() => {
        child.kill();
        if (this.child === child) this.child = null;
        this.retryAfter = Date.now() + RETRY_MS;
        finish(false);
      }, this.startMs);
      let stderr = '';
      child.stderr!.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-2048);
      });
      child.stdin!.on('error', () => {});
      child.stdout!.on('error', () => {});
      child.stderr!.on('error', () => {});
      createInterface({ input: child.stdout! }).on('line', (line) => {
        if (!up) {
          if (line === CONPTY_HELPER_GREETING) {
            finish(true);
          } else if (this.starting) {
            // Another version's executable: never spoken to.
            stderr = `${stderr}greeted ${JSON.stringify(line.slice(0, 64))}, not ${CONPTY_HELPER_GREETING}`;
            child.kill();
          }
          return;
        }
        const space = line.indexOf(' ');
        if (space > 0) this.waiting.get(line.slice(0, space))?.(line.slice(space + 1));
      });
      const exited = (reason: string) => {
        if (gone) return;
        gone = true;
        if (this.child === child) this.child = null;
        if (!up) this.retryAfter = Date.now() + RETRY_MS;
        finish(false);
        for (const settle of [...this.waiting.values()]) settle(null);
        if (this.held > 0) {
          this.held = 0;
          this.onLost?.(`${reason}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
        }
      };
      child.on('error', (err) => exited(err.message));
      child.on('exit', (code) => exited(`exit code ${String(code)}`));
      this.reference();
    });
  }

  private disarmIdle(): void {
    if (this.idle !== null) clearTimeout(this.idle);
    this.idle = null;
  }

  /** Starts the idle bound (idleExitMs) once nothing is outstanding or held. */
  private armIdle(): void {
    const child = this.child;
    if (this.idleExitMs === undefined || child === null || this.starting) return;
    if (this.waiting.size > 0 || this.held > 0 || this.ending !== null) return;
    this.disarmIdle();
    this.idle = setTimeout(() => this.retire(child), this.idleExitMs);
    this.idle.unref();
  }

  /**
   * Ends an idle helper by closing its input, as the end of its process
   * does: it exits at the end of its input, and every handle it has closes
   * with it. Should it not exit within the start bound, it is ended by the
   * handle this process holds, never by its pid.
   */
  private retire(child: ChildProcess): void {
    this.idle = null;
    if (child !== this.child || this.waiting.size > 0 || this.held > 0) return;
    const ending = new Promise<void>((resolve) => {
      const late = setTimeout(() => child.kill(), this.startMs);
      late.unref();
      child.once('exit', () => {
        clearTimeout(late);
        resolve();
      });
    });
    const done = ending.then(() => {
      if (this.ending === done) this.ending = null;
    });
    this.ending = done;
    child.stdin!.end();
  }

  private reference(): void {
    const child = this.child;
    if (!child) return;
    const on = this.starting || this.waiting.size > 0;
    const handles = [child, child.stdin, child.stdout, child.stderr];
    for (const handle of handles as Array<{ ref?: () => void; unref?: () => void } | null>) {
      if (on) handle?.ref?.();
      else handle?.unref?.();
    }
  }
}

let shared: ConptyHelper | null = null;

/** This process's helper, shared by every PtyManager in it (and by the supervisor's reap). */
export function sharedConptyJobs(): ConptyHelper {
  return (shared ??= new ConptyHelper({
    onLost: (reason) =>
      console.warn(
        `the ConPTY helper exited (${reason}); the PTYs it held end with what node-pty can close`,
      ),
  }));
}

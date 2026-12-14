import pty from 'node-pty';
import {
  guardConsoleListKill,
  hangUpConsole,
  onRootExit,
  releaseConoutWorker,
} from './conpty-console-list.js';
import {
  ATTACH_MARGIN_MS,
  noteConptySpawn,
  sharedConptyJobs,
  type ConptyConsole,
  type ConptyJobs,
} from './conpty-jobs.js';
import { endConsole, endRootByPid, ExitDeadline, guiAttached } from './conpty-teardown.js';
import { writePtyRoots, type PtyRootRecord, type PtyRootsOwner } from './pty-roots.js';
import { planPtySpawn } from './pty-spawn.js';

/**
 * The Windows half of PtyManager (stage 2 plan, S2-4): how a ConPTY starts,
 * is sized and ends. PtyManager calls in here only on win32; its POSIX path
 * never reaches this module, which loads node-pty but starts nothing until
 * it is called.
 *
 * Windows has no hang-up. Ending a PTY ends what is attached to its console
 * and nothing else (conpty-teardown.ts): a `Start-Process` child, a detached
 * process, one in a console of its own and a GUI programme (with what it
 * started) run on, as `nohup`, `setsid` and GUI launches outlive a POSIX
 * hang-up. The exit is reported at most STOP_BOUND_MS after a stop and
 * KILL_BOUND_MS after a SIGKILL. No signal is ever passed to node-pty, whose
 * Windows `kill(signal)` throws inside a deferred callback.
 */

/**
 * What a ConPTY needs of the PtyManager entry that holds it. Never called
 * synchronously from `spawn` or `attach`.
 */
export interface ConptyOwner {
  /** The size remembered for this PTY, while it is still the manager's live entry. */
  size(): { cols: number; rows: number } | undefined;
  /** Reports the exit, once; the manager flushes held output first. */
  exited(exitCode: number): void;
}

/** A spawned ConPTY, before PtyManager attaches its bookkeeping. */
export interface ConptySpawn {
  proc: pty.IPty;
  startedAtMs: number;
  spawnedAtMs: number;
  /** The program node-pty was handed, as planPtySpawn resolved it (K25). */
  program?: string;
}

/** One live ConPTY, as PtyManager drives it. */
export interface ConptyTerminal {
  /** Output arrived: false once the exit is reported, when it goes nowhere. */
  data(): boolean;
  /** node-pty reported the exit: the console's output has drained. */
  drained(exitCode: number | undefined): void;
  /** `kill`'s signal: SIGKILL ends the root at once, anything else closes the console. */
  stop(signal: string | undefined): void;
  /** Sizes the pseudoconsole, unless it already has that size. */
  resize(cols: number, rows: number): void;
  /** The repaint after a lifecycle stream switch. */
  redraw(cols: number, rows: number): void;
}

/** PtyManager's Windows seam; tests substitute a fake. */
export interface ConptyPtys {
  /**
   * Waits, within a bound, for the ConPTY helper, and with a roots record
   * for the owner's identity. Rejects when the helper is required and could
   * not start, or a roots record cannot name its owner.
   */
  prepare(): Promise<void>;
  spawn(
    file: string,
    args: string[],
    opts: { cwd: string; env?: Record<string, string>; unsetEnv?: readonly string[] },
    size: { cols: number; rows: number },
  ): ConptySpawn;
  attach(
    spawned: ConptySpawn,
    size: { cols: number; rows: number },
    owner: ConptyOwner,
  ): ConptyTerminal;
  /** Waits, up to `ms`, for the teardowns still ending what exited PTYs' consoles held. */
  settle(ms: number): Promise<void>;
}

export interface ConptyLifecycleOptions {
  /** Where to record the live ConPTYs (pty-roots.ts); runtime owners pass one, the daemon none. */
  rootsFile?: string;
  /** The ConPTY helper: this process's shared one by default; null runs without one. */
  jobs?: ConptyJobs | null;
  /**
   * Refuse PTYs when the helper cannot start (runtime owners): `prepare`
   * rejects, naming the cause. Without it a PTY is ended by what node-pty
   * can close (the console's close and hang-up), with a warning.
   */
  requireHelper?: boolean;
  /** node-pty's spawn (tests). */
  spawn?: typeof pty.spawn;
}

/**
 * ConPTY bookkeeping. node-pty on Windows queues write/resize/kill until the
 * first output chunk and then runs them inside its socket listener, where a
 * throw (resizing a PTY that exited meanwhile) is uncaught and ends the
 * process. Resizes are therefore held here until the PTY is ready, and the
 * pseudoconsole is closed at most once (`closed`): a second `kill()` reaches
 * a closed native handle.
 *
 * `size` is the pseudoconsole's current size. ResizePseudoConsole repaints the
 * whole screen even when the size is unchanged, which would duplicate a
 * viewer's just-replayed snapshot as live output, so an unchanged size is
 * never re-applied.
 *
 * `startedAtMs` and `spawnedAtMs` bracket `pty.spawn`, which creates the root
 * and the console host: with them the ConPTY helper tells this PTY's root and
 * host apart and holds them open (`console`, conpty-jobs.ts). `exitedAtMs` is
 * when node-pty's thread saw the root exit; `drained` settles once node-pty
 * has reported the exit, a second after the console's output went quiet.
 * `closing` is set once a stop has begun to close the pseudoconsole,
 * `scanning` while the helper is attached to it just before, `spareGui` when
 * that found a GUI programme attached to it (or something one started
 * there), which the console's close would end: the console is then never
 * closed, and the teardown ends the rest itself. `killing` is set once a
 * SIGKILL has come; `settling` once the teardown has begun. `deadline` is
 * when the exit is reported at the latest, whatever the helper does.
 */
interface ConptyState {
  ready: boolean;
  closed: boolean;
  closedAtMs: number;
  size: { cols: number; rows: number };
  startedAtMs: number;
  spawnedAtMs: number;
  console: Promise<ConptyConsole | null>;
  /** `console` once it has settled; undefined until then. */
  held: ConptyConsole | null | undefined;
  /** node-pty's own callback reports the root's exit here (onRootExit). */
  hooked: boolean;
  exitedAtMs: number | undefined;
  exitCode: number | undefined;
  rootExited: Deferred;
  drained: Deferred;
  closing: boolean;
  scanning: boolean;
  spareGui: boolean;
  killing: boolean;
  settling: boolean;
  /** The teardown is over: the helper holds nothing for this PTY any more. */
  released: boolean;
  reported: boolean;
  deadline: ExitDeadline;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/**
 * Bounds on reporting a ConPTY's exit, the stopping going on after it: from
 * the first stop request, from a SIGKILL, and from the root's own exit when
 * nobody asked. SessionService.kill sends SIGKILL 4 s after its stop and
 * gives up 2 s later, so a stop answers within that even when the ConPTY
 * helper is slow, wedged or missing: only node-pty's own calls stand between
 * a SIGKILL and the exit.
 */
export const STOP_BOUND_MS = 4500;
export const KILL_BOUND_MS = 250;
export const CONPTY_TEARDOWN_MS = 5000;

/**
 * After a stop closed the console, how long what was attached to it may
 * take to handle CTRL_CLOSE_EVENT and exit, before what is left is ended.
 */
export const CLOSE_GRACE_MS = 3000;

/** A grace ends at least this long before the deadline, so that the teardown can end what is left. */
const END_MARGIN_MS = 300;

/** Bound on reading the console's processes before a stop closes it (the helper answers in ~30 ms). */
export const SNAPSHOT_BOUND_MS = 1500;

/** Bound on waiting for the ConPTY helper (the prebuilt one starts in well under a second). */
const JOBS_READY_BOUND_MS = 5000;

/** Between this process's clock and the creation times Windows records (measured within 10 ms). */
const CLOCK_SLACK_MS = 100;

/** Resolves with `work`'s value, or `late` once `ms` passes or it rejects; never rejects. */
export function within<T>(work: Promise<T>, ms: number, late: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(late), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(late);
      },
    );
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ConptyLifecycle implements ConptyPtys {
  private readonly rootsFile: string | undefined;
  private readonly jobs: ConptyJobs | null;
  private readonly requireHelper: boolean;
  private readonly spawnPty: typeof pty.spawn;
  /** The teardowns still ending what exited PTYs' consoles held. */
  private readonly teardowns = new Set<Promise<unknown>>();
  /**
   * Every PTY whose teardown is not over, for the roots record: one whose
   * exit is reported stays while its teardown still ends what its console
   * held, so that a reap after this process dies can end the rest.
   */
  private readonly attached = new Set<ConptyPty>();
  /** This process as the roots record names it; null until known, or when it cannot be. */
  private owner: PtyRootsOwner | null = null;
  /** The attempt in flight to name this process; null between attempts. */
  private identifying: Promise<PtyRootsOwner | null> | null = null;
  private warned = false;

  constructor(options: ConptyLifecycleOptions = {}) {
    this.rootsFile = options.rootsFile;
    this.jobs = options.jobs === undefined ? sharedConptyJobs() : options.jobs;
    this.requireHelper = options.requireHelper ?? false;
    this.spawnPty = options.spawn ?? pty.spawn;
    // Started now, so that the first PTY's root is held before it can exit.
    void this.jobs?.ready();
    if (this.rootsFile !== undefined) void this.identified();
  }

  /**
   * This process's name for the roots record, once known. A failed attempt
   * (the helper was not ready yet, or its answer was lost) is forgotten, so
   * that the next PTY asks again of a helper that has since recovered.
   */
  private identified(): Promise<PtyRootsOwner | null> {
    if (this.owner !== null) return Promise.resolve(this.owner);
    if (this.identifying === null) {
      const attempt: Promise<PtyRootsOwner | null> = this.identify()
        .catch(() => null)
        .then((owner) => {
          if (this.identifying === attempt) this.identifying = null;
          return owner;
        });
      this.identifying = attempt;
    }
    return this.identifying;
  }

  /** Names this process for the roots record, then writes it, empty, owner first. */
  private async identify(): Promise<PtyRootsOwner | null> {
    const jobs = this.jobs;
    if (!jobs?.created || !(await jobs.ready())) return null;
    const createdAtMs = await jobs.created();
    if (createdAtMs === null) return null;
    this.owner = { pid: process.pid, createdAtMs };
    this.record();
    return this.owner;
  }

  async prepare(): Promise<void> {
    const ready = this.jobs ? await within(this.jobs.ready(), JOBS_READY_BOUND_MS, false) : false;
    if (!ready && this.requireHelper) {
      throw new Error(
        this.jobs
          ? 'the ConPTY helper (puddle-conpty.exe) could not start, so this terminal could ' +
              'not be ended safely; it may be missing or blocked by policy'
          : 'no ConPTY helper is available, so this terminal could not be ended safely',
      );
    }
    if (!ready && !this.warned) {
      this.warned = true;
      console.warn(
        'the ConPTY helper is unavailable; PTYs end with what node-pty can close ' +
          '(the console close and hang-up)',
      );
    }
    if (this.rootsFile === undefined) return;
    const owner = await within(this.identified(), JOBS_READY_BOUND_MS, null);
    if (owner === null) {
      throw new Error(
        'the ConPTY helper could not name this process, so its terminals cannot be recorded',
      );
    }
  }

  spawn(
    file: string,
    args: string[],
    opts: { cwd: string; env?: Record<string, string>; unsetEnv?: readonly string[] },
    size: { cols: number; rows: number },
  ): ConptySpawn {
    const plan = planPtySpawn(file, args, opts.env, {
      platform: 'win32',
      ...(opts.unsetEnv ? { unset: opts.unsetEnv } : {}),
    });
    const startedAtMs = Date.now();
    const proc = this.spawnPty(plan.file, plan.args, {
      name: 'xterm-256color',
      cols: size.cols,
      rows: size.rows,
      cwd: opts.cwd,
      env: plan.env,
    });
    const spawnedAtMs = Date.now();
    guardConsoleListKill(proc);
    // So that no process of this spawn's is taken for another's (conpty-jobs.ts).
    noteConptySpawn({ startedAtMs, spawnedAtMs });
    return { proc, startedAtMs, spawnedAtMs, program: plan.file };
  }

  attach(
    spawned: ConptySpawn,
    size: { cols: number; rows: number },
    owner: ConptyOwner,
  ): ConptyTerminal {
    const terminal = new ConptyPty(this, spawned, size, owner);
    this.attached.add(terminal);
    this.record();
    return terminal;
  }

  async settle(ms: number): Promise<void> {
    if (this.teardowns.size > 0) {
      await within(Promise.allSettled([...this.teardowns]), ms, []);
    }
  }

  /** @internal */
  track<T>(work: Promise<T>): Promise<T | undefined> {
    const tracked = work.catch(() => undefined);
    this.teardowns.add(tracked);
    void tracked.finally(() => this.teardowns.delete(tracked));
    return tracked;
  }

  /** @internal The ConPTY helper's hold on the root and its console host; null without one. */
  hold(pid: number, startedAtMs: number, spawnedAtMs: number): Promise<ConptyConsole | null> {
    if (!this.jobs) return Promise.resolve(null);
    return this.jobs
      .track(pid, {
        fromMs: startedAtMs - CLOCK_SLACK_MS,
        toMs: spawnedAtMs + CLOCK_SLACK_MS,
        startedAtMs,
        spawnedAtMs,
      })
      .catch(() => null);
  }

  /** @internal Replaces the record of the live ConPTYs, once the owner is named. */
  record(changed?: ConptyPty): void {
    if (this.rootsFile === undefined || this.owner === null) return;
    if (changed && !this.attached.has(changed)) return;
    writePtyRoots(
      this.rootsFile,
      this.owner,
      [...this.attached].map((terminal) => terminal.root()),
    );
  }

  /** @internal The teardown is over: the PTY leaves the record. */
  forget(terminal: ConptyPty): void {
    this.attached.delete(terminal);
    this.record();
  }
}

/** One ConPTY's state machine (see ConptyState). */
class ConptyPty implements ConptyTerminal {
  private readonly proc: pty.IPty;
  private readonly state: ConptyState;

  constructor(
    private readonly lifecycle: ConptyLifecycle,
    spawned: ConptySpawn,
    size: { cols: number; rows: number },
    private readonly owner: ConptyOwner,
  ) {
    this.proc = spawned.proc;
    const { startedAtMs, spawnedAtMs } = spawned;
    const state: ConptyState = {
      ready: false,
      closed: false,
      closedAtMs: 0,
      size: { ...size },
      startedAtMs,
      spawnedAtMs,
      console: Promise.resolve(null),
      held: undefined,
      hooked: false,
      exitedAtMs: undefined,
      exitCode: undefined,
      rootExited: deferred(),
      drained: deferred(),
      closing: false,
      scanning: false,
      spareGui: false,
      killing: false,
      settling: false,
      released: false,
      reported: false,
      deadline: new ExitDeadline(),
    };
    this.state = state;
    state.console = lifecycle.hold(this.proc.pid, startedAtMs, spawnedAtMs).then((held) => {
      // Too late for a teardown that went ahead without it: nothing to hold.
      if (state.released) {
        held?.release();
        return null;
      }
      state.held = held;
      // The lead to the console, should this process die.
      if (held?.host || held?.rootCreatedAtMs) lifecycle.record(this);
      return held;
    });
    state.hooked = onRootExit(this.proc, (exitCode) => this.conptyRootExited(exitCode));
  }

  /** This PTY in the roots record. */
  root(): PtyRootRecord {
    const state = this.state;
    const record: PtyRootRecord = {
      pid: this.proc.pid,
      startedAtMs: state.startedAtMs,
      spawnedAtMs: state.spawnedAtMs,
    };
    if (state.held && state.held.rootCreatedAtMs !== null) {
      record.createdAtMs = state.held.rootCreatedAtMs;
    }
    if (state.exitedAtMs !== undefined) record.exitedAtMs = state.exitedAtMs;
    if (state.held?.host) record.host = { ...state.held.host };
    return record;
  }

  data(): boolean {
    if (this.state.reported) return false;
    if (!this.state.ready) this.conptyReady();
    return true;
  }

  drained(exitCode: number | undefined): void {
    this.conptyDrained(exitCode);
  }

  /**
   * ConPTY has no signals, and node-pty throws for any. Every signal but
   * SIGKILL has the helper hold what is attached to the console, then
   * closes the pseudoconsole, which sends them CTRL_CLOSE_EVENT and ends
   * them once their handlers return, the counterpart of a hang-up; what is
   * left after the grace (CLOSE_GRACE_MS, ending shortly before
   * STOP_BOUND_MS) is ended. When a GUI programme is attached to the
   * console, which its close would end, the console stays open and what
   * else is attached is ended at once. SIGKILL closes the pseudoconsole and
   * ends the root at once, then what is attached, and brings the deadline
   * forward, also for a stop already under way. Either way the exit is
   * reported once what was attached is ended too, or at the deadline.
   */
  stop(signal: string | undefined): void {
    const state = this.state;
    const kill = signal === 'SIGKILL';
    state.deadline.within(kill ? KILL_BOUND_MS : STOP_BOUND_MS);
    if (state.reported) return;
    if (kill) {
      if (!state.killing) {
        state.killing = true;
        this.killConpty();
      }
      return;
    }
    // Once the teardown runs, the console is never closed under it.
    if (state.closing || state.settling) return;
    state.closing = true;
    void this.closeConptyGracefully();
  }

  resize(cols: number, rows: number): void {
    // A ConPTY not yet ready picks the remembered size up in conptyReady.
    if (!this.callable()) return;
    this.resizeConpty(cols, rows);
  }

  redraw(cols: number, rows: number): void {
    // A ConPTY that has not drawn yet needs no repaint, and a queued resize
    // would run where its failure cannot be caught.
    if (!this.callable()) return;
    try {
      this.proc.resize(cols + 1, rows);
      this.proc.resize(cols, rows);
      this.state.size = { cols, rows };
    } catch {
      // The process may exit between the two resize calls.
    }
  }

  /** The helper's hold on the PTY, waiting for it no later than the deadline (or `boundMs`). */
  private heldConsole(boundMs?: number): Promise<ConptyConsole | null> {
    const state = this.state;
    if (state.held !== undefined) return Promise.resolve(state.held);
    const raced = state.deadline.race(state.console, null);
    return boundMs === undefined ? raced : within(raced, boundMs, null);
  }

  /** node-pty's thread saw the root exit: its console's teardown begins (Windows has no hang-up). */
  private conptyRootExited(exitCode: number | undefined): void {
    const state = this.state;
    if (state.exitedAtMs !== undefined) return;
    state.exitedAtMs = Date.now();
    state.exitCode ??= exitCode;
    state.rootExited.resolve();
    state.deadline.within(CONPTY_TEARDOWN_MS);
    // The reap bounds what it takes for this root's by when it exited.
    this.lifecycle.record(this);
    this.settleConpty();
  }

  /**
   * node-pty reported the exit: the console's output has drained. Without
   * an exit code the root may still run (its console host went first).
   */
  private conptyDrained(exitCode: number | undefined): void {
    const state = this.state;
    state.drained.resolve();
    if (exitCode !== undefined && !state.hooked) this.conptyRootExited(exitCode);
    state.exitCode ??= exitCode;
    state.deadline.within(CONPTY_TEARDOWN_MS);
    this.settleConpty();
  }

  /**
   * Once the root has exited, or node-pty has reported the exit: the PTY
   * stays live, and its exit unreported, until what was attached to its
   * console is ended and node-pty has drained its output, or until the
   * deadline, so that a session's kill and an owner's close wait for that
   * too; the teardown carries on past the deadline (`settle`).
   */
  private settleConpty(): void {
    const state = this.state;
    if (state.settling) return;
    state.settling = true;
    const teardown = this.lifecycle.track(this.conptyTeardown());
    void state.deadline
      .race(
        Promise.all([teardown, state.drained.promise]).then(() => true),
        false,
      )
      .then(() => {
        if (state.reported) return;
        state.reported = true;
        // ConPTY reports the exit when its output pipe closes, which can come
        // before the native exit code is known.
        this.owner.exited(state.exitCode ?? -1);
      });
  }

  /**
   * Ends what the PTY's console still holds (conpty-teardown.ts). A console
   * a stop closed first has its grace: Windows asks what is attached to it
   * to exit, and the host goes once they have. One a stop left open for a
   * GUI programme attached to it has none: nothing but its close could ask
   * the rest to exit. Without the helper, when it does not answer, or when
   * it never told the console host apart, a console nobody closed is hung
   * up (hangUpConsole), which ends what is attached as a close does; only
   * the root can be told apart then, and only while node-pty has not seen
   * it exit, and the console host stays until this process exits. (Even for
   * a scan that went unanswered, the helper is no longer attached to the
   * console by then: it attaches no later than ATTACH_MARGIN_MS before the
   * scan's bound.)
   */
  private async conptyTeardown(): Promise<void> {
    const state = this.state;
    const held = await this.heldConsole();
    try {
      if (!state.killing && !state.spareGui) {
        if (state.closed) await this.closeGrace(held);
        else if (state.exitedAtMs === undefined) await this.rootGrace();
      }
      // A root that outstayed its grace goes first, whatever the helper does.
      await this.endRoot();
      let answered = false;
      if (held) {
        ({ answered } = await endConsole(this.proc.pid, held, {
          root: true,
          host: true,
          // Its own list only while it is open (no stop closes it once the
          // teardown has begun): a close would end the helper attached to it.
          attach: !state.closed,
        }));
      }
      // Nothing named what is attached (no helper, no answer, or no host told
      // apart, its root gone): hang the console up, unless that would end a
      // GUI programme attached to it.
      const told = held !== null && held.host !== null && answered;
      if (!told && !state.closed && !state.spareGui) hangUpConsole(this.proc);
    } finally {
      state.released = true;
      // (A hold that came after the teardown gave up waiting for it, too.)
      held?.release();
      state.held?.release();
      // Only now: until here a reap after this process died would still find
      // processes attached to its console.
      this.lifecycle.forget(this);
      // node-pty's output thread outlives a root that exited on its own (no
      // `kill()` disposes of it) and would keep this process alive; it goes
      // once node-pty has drained the output (a second's grace of its own).
      void state.drained.promise.then(() => releaseConoutWorker(this.proc));
    }
  }

  /** How long a grace may last: until `from + CLOSE_GRACE_MS`, and shortly before the deadline. */
  private graceEnds(from: number): number {
    return Math.min(from + CLOSE_GRACE_MS, this.state.deadline.ms - END_MARGIN_MS);
  }

  /** After the console's close: until everything attached to it has gone, with its host. */
  private async closeGrace(held: ConptyConsole | null): Promise<void> {
    const state = this.state;
    while (!state.killing && Date.now() < this.graceEnds(state.closedAtMs)) {
      const alive = held ? await held.alive() : null;
      if (alive ? !alive.root && !alive.host : state.exitedAtMs !== undefined) return;
      await sleep(50);
    }
  }

  /** Output closed while the root may still run: until it exits on its own. */
  private async rootGrace(): Promise<void> {
    const state = this.state;
    const from = Date.now();
    while (!state.killing && state.exitedAtMs === undefined) {
      const left = this.graceEnds(from) - Date.now();
      if (left <= 0) return;
      await Promise.race([state.rootExited.promise, sleep(Math.min(left, 50))]);
    }
  }

  /**
   * Ends the root by its pid, only while node-pty has not seen it exit,
   * once the event loop has polled (endRootByPid): until then its pid is
   * its own (the helper holds it, or else node-pty does, but for a moment
   * as its thread closes its handle and calls back).
   */
  private endRoot(): Promise<boolean> {
    return endRootByPid(this.proc.pid, () => this.state.exitedAtMs !== undefined);
  }

  /**
   * The first ConPTY output: node-pty has started running queued calls. Apply
   * the newest size once its listener has returned, so a failure stays ours.
   */
  private conptyReady(): void {
    this.state.ready = true;
    setImmediate(() => {
      if (!this.callable()) return;
      const size = this.owner.size();
      if (size) this.resizeConpty(size.cols, size.rows);
    });
  }

  /** Size a ready ConPTY, unless it already has that size (see ConptyState). */
  private resizeConpty(cols: number, rows: number): void {
    const state = this.state;
    if (!(cols > 0 && rows > 0)) return;
    if (state.size.cols === cols && state.size.rows === rows) return;
    try {
      this.proc.resize(cols, rows);
      state.size = { cols, rows };
    } catch {
      // The process exited in between.
    }
  }

  /**
   * Whether calls on this PTY run now rather than in node-pty's deferred
   * queue, on a console that is neither closed nor torn down.
   */
  private callable(): boolean {
    const state = this.state;
    return state.ready && !state.closed && !state.settling;
  }

  /**
   * A stop: what is attached is held, then the console closes, then its
   * grace (see stop). A GUI programme attached to it would end with its
   * close: the console is left open then, and the teardown ends the rest.
   */
  private async closeConptyGracefully(): Promise<void> {
    const state = this.state;
    const held = await this.heldConsole(SNAPSHOT_BOUND_MS);
    if (held && !state.settling && !state.killing) {
      // Held open now, what outstays the close's grace is ended by identity.
      // The helper attaches to the console no later than ATTACH_MARGIN_MS
      // before this stops waiting, so that it has let go of it by the close
      // below, however late it takes the request up.
      state.scanning = true;
      const attachByMs = Date.now() + SNAPSHOT_BOUND_MS - ATTACH_MARGIN_MS;
      const scan = await within(held.scan({ attach: true, attachByMs }), SNAPSHOT_BOUND_MS, null);
      state.scanning = false;
      if (scan && guiAttached(scan, { pid: this.proc.pid, console: held })) state.spareGui = true;
    }
    // The root exited meanwhile: its teardown runs instead.
    if (state.settling) return;
    if (!state.spareGui) this.closeConsole();
    this.settleConpty();
  }

  /**
   * SIGKILL (see stop). The root goes first, by its pid, unless node-pty
   * has seen it exit once the event loop has polled (endRootByPid). The
   * console is closed too unless the helper may be attached to it, or a
   * stop found a GUI programme attached to it, so Windows ends what is
   * attached as the teardown does.
   */
  private killConpty(): void {
    const state = this.state;
    if (!state.settling && !state.scanning && !state.spareGui) this.closeConsole();
    void this.endRoot();
  }

  private closeConsole(): void {
    const state = this.state;
    if (state.closed || state.exitedAtMs !== undefined) return;
    state.closed = true;
    state.closedAtMs = Date.now();
    try {
      this.proc.kill();
    } catch {
      // Already torn down by node-pty.
    }
  }
}

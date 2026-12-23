import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import pty from 'node-pty';
import { deleteEnvNames } from '@puddle/shared/node/platform';
import type { LogStore } from '../logs/log-store.js';
import { ConptyLifecycle, type ConptyPtys, type ConptyTerminal } from './conpty-lifecycle.js';
import type { ConptyJobs } from './conpty-jobs.js';
import { EnvOscFilter, type EnvDelta } from './env-osc.js';
import { TerminalScreenStateStore } from './terminal-screen-state.js';
import { findColourQueries, QUERY_CARRY, type TerminalTheme } from './terminal-theme.js';
import { terminalReportsOnly } from './terminal-reports.js';
import type {
  RuntimeByteAllowance,
  RuntimeRetainedAllowance,
} from '../runtime/resources/budget.js';

export interface PtyDataEvent {
  stream: string;
  term: string;
  data: string;
}

export interface PtyExitEvent {
  stream: string;
  term: string;
  exitCode: number;
}

/** A captured-env report parsed (and stripped) from a PTY's OSC 7733 side-channel. */
export interface PtyEnvDeltaEvent {
  stream: string;
  term: string;
  delta: EnvDelta;
}

/** A shell prompt's current directory, parsed and stripped from OSC 7733. */
export interface PtyCwdEvent {
  stream: string;
  term: string;
  cwd: string;
}

/**
 * How a PTY starts. `record: false` keeps its output out of the log.
 * `persistScreen: false` keeps its canonical screen in memory only, never saved
 * to or read from disk: a login's screen can show sign-in addresses (SPEC §5).
 */
export interface PtySpawnOptions {
  cwd: string;
  env?: Record<string, string>;
  /** Variables taken out of the merged environment, every Windows spelling (K22). */
  unsetEnv?: readonly string[];
  record?: boolean;
  persistScreen?: boolean;
}

interface Live {
  instance: string;
  proc: pty.IPty;
  record: boolean;
  filter: EnvOscFilter;
  /** Mutable runtime placement; lifecycle switches rebind without respawning. */
  stream: string;
  term: string;
  /** Raw chunks held while the old log/screen segment is being frozen. */
  quiesced: string[] | null;
  /** Chunk-boundary carry for the OSC colour-query scanner (terminal-theme.ts). */
  queryTail: string;
  /** Windows only (null elsewhere): the ConPTY's lifecycle (conpty-lifecycle.ts). */
  conpty: ConptyTerminal | null;
  /** The program node-pty was handed: the lifecycle's resolved path, else the file (K25). */
  program: string;
}

/** PtyManager's Windows options; every one is ignored on POSIX. */
export interface PtyManagerWindowsOptions {
  /** The host platform; process.platform by default. */
  platform?: NodeJS.Platform;
  /** Where a runtime owner records its live ConPTYs (pty-roots.ts); the daemon passes none. */
  rootsFile?: string;
  /** The ConPTY helper: this process's shared one by default; null runs without one. */
  jobs?: ConptyJobs | null;
  /** Refuse prepared PTYs when the ConPTY helper cannot start (runtime owners). */
  requireHelper?: boolean;
  /** The Windows seam itself (tests); built from the options above by default. */
  conpty?: ConptyPtys;
}

/**
 * The size a PTY starts at when no viewer has ever sized this (stream, term) —
 * a plausible terminal, not the one on screen (nothing is attached yet).
 */
const DEFAULT_SIZE = { cols: 120, rows: 32 } as const;

/**
 * Owns every live PTY, keyed by (stream, term) where stream is a session id
 * or `login-<accountId>`. Tees recorded output to the LogStore. Emits
 * 'data' (PtyDataEvent), 'exit' (PtyExitEvent), 'env-delta'
 * (PtyEnvDeltaEvent), and 'cwd' (PtyCwdEvent). A PTY has exactly one size — the most recent
 * attach/resize wins (SPEC §6). Every PTY's output passes through an
 * EnvOscFilter, so OSC 7733 payloads (captured env, potential secrets) are
 * stripped before any log write or 'data' emit.
 */
export class PtyManager extends EventEmitter {
  private closing = false;
  private readonly live = new Map<string, Live>();
  private readonly sidecars = new Map<string, { pids: Set<number>; hiddenPorts: Set<number> }>();
  private readonly screens: TerminalScreenStateStore;
  private readonly preparing = new Set<string>();
  /**
   * The last size a viewer asked for, per (stream, term) — kept whether or not a
   * PTY is live so the NEXT one starts at it. A resume or an account migration
   * replaces the PTY under an attached viewer, and nothing re-sends the size
   * then: the viewer is already attached (no fresh `attach`) and its container
   * has not changed (no resize), so a fixed default left the agent rendering to
   * a screen that wasn't there — a TUI wrapped or short of the pane it sits in.
   */
  private readonly sizes = new Map<string, { cols: number; rows: number }>();
  /** Windows only (null elsewhere): how ConPTYs start, are sized and end. */
  private readonly conpty: ConptyPtys | null;

  constructor(
    private readonly logs: LogStore,
    /**
     * Answers OSC 10/11 colour queries from PTY output (protocol 14.1) —
     * agents query at spawn, before any viewer attaches, so the daemon is
     * the one party that always sees the query. Optional so tests that
     * exercise PTYs alone need not care.
     */
    private readonly theme?: TerminalTheme,
    stateDir?: string,
    onScreenHealth?: (degraded: boolean) => void,
    allowance?: RuntimeByteAllowance & RuntimeRetainedAllowance,
    windows: PtyManagerWindowsOptions = {},
  ) {
    super();
    const platform = windows.platform ?? process.platform;
    this.screens = new TerminalScreenStateStore(stateDir, onScreenHealth, { allowance, platform });
    this.conpty =
      platform !== 'win32'
        ? null
        : (windows.conpty ??
          new ConptyLifecycle({
            rootsFile: windows.rootsFile,
            jobs: windows.jobs,
            requireHelper: windows.requireHelper,
          }));
  }

  spawn(stream: string, term: string, file: string, args: string[], opts: PtySpawnOptions): void {
    if (this.closing) throw new Error('Terminal manager is shutting down');
    if (this.preparing.has(this.key(stream, term))) throw new Error('Terminal launch is pending');
    if (this.live.has(this.key(stream, term))) throw new Error('Terminal already live');
    const size = this.sizes.get(this.key(stream, term)) ?? DEFAULT_SIZE;
    if (opts.persistScreen === false) void this.screens.keepInMemory(stream, term);
    this.screens.resize(stream, term, size.cols, size.rows);
    this.spawnNative(stream, term, file, args, opts);
  }

  /** Runtime owners admit their canonical screen before creating a native PTY. */
  async spawnPrepared(
    stream: string,
    term: string,
    file: string,
    args: string[],
    opts: PtySpawnOptions,
    size: { cols: number; rows: number },
    current: () => boolean,
  ): Promise<void> {
    if (this.closing) throw new Error('Terminal manager is shutting down');
    const key = this.key(stream, term);
    if (this.preparing.has(key)) throw new Error('Terminal launch is pending');
    if (this.live.has(key)) throw new Error('Terminal already live');
    const previousSize = this.sizes.get(key);
    let preparedSize: { cols: number; rows: number } | undefined;
    this.preparing.add(key);
    try {
      // Windows: the ConPTY helper (and an owner's roots record) first.
      if (this.conpty) await this.conpty.prepare();
      if (opts.persistScreen === false) void this.screens.keepInMemory(stream, term);
      await this.screens.prepare(stream, term, size.cols, size.rows);
      if (this.closing || !current()) throw new Error('Terminal launch was cancelled');
      preparedSize = { ...size };
      this.sizes.set(key, preparedSize);
      this.spawnNative(stream, term, file, args, opts);
    } catch (error) {
      // No live child can own this prepared state. Preserve its disk snapshot
      // while releasing retained memory after all parser/persistence work ends.
      if (!this.live.has(key)) await this.screens.release(stream, term).catch(() => undefined);
      if (!this.live.has(key) && preparedSize && this.sizes.get(key) === preparedSize) {
        if (previousSize) this.sizes.set(key, previousSize);
        else this.sizes.delete(key);
      }
      throw error;
    } finally {
      this.preparing.delete(key);
    }
  }

  private spawnNative(
    stream: string,
    term: string,
    file: string,
    args: string[],
    opts: PtySpawnOptions,
  ): void {
    if (this.closing) throw new Error('Terminal manager is shutting down');
    const key = this.key(stream, term);
    if (this.live.has(key)) throw new Error(`pty ${key} already live`);
    const record = opts.record ?? true;
    const size = this.sizes.get(key) ?? DEFAULT_SIZE;
    const spawned = this.conpty?.spawn(file, args, opts, size);
    const proc =
      spawned?.proc ??
      pty.spawn(file, args, {
        name: 'xterm-256color',
        cols: size.cols,
        rows: size.rows,
        cwd: opts.cwd,
        env: withoutVariables({ ...process.env, ...opts.env }, opts.unsetEnv),
      });
    const filter = new EnvOscFilter();
    const live: Live = {
      instance: randomUUID(),
      proc,
      record,
      filter,
      stream,
      term,
      quiesced: null,
      queryTail: '',
      conpty: null,
      program: spawned?.program ?? file,
    };
    if (spawned) {
      live.conpty = this.conpty!.attach(spawned, size, {
        size: () => {
          const current = this.key(live.stream, live.term);
          return this.live.get(current) === live ? this.sizes.get(current) : undefined;
        },
        exited: (exitCode) => this.exited(live, exitCode),
      });
    }
    this.live.set(key, live);
    proc.onData((raw) => {
      // Windows: what the console still writes once the exit is reported goes nowhere.
      if (live.conpty && !live.conpty.data()) return;
      if (live.quiesced !== null) {
        live.quiesced.push(raw);
        return;
      }
      this.handleData(live, raw);
    });
    proc.onExit(({ exitCode }) => {
      // Windows: the exit is reported once the console's teardown is over.
      if (live.conpty) {
        live.conpty.drained(exitCode);
        return;
      }
      this.exited(live, exitCode);
    });
  }

  private exited(live: Live, exitCode: number): void {
    // A lifecycle rebind may be freezing the old segment when the process
    // exits. Flush every held byte against whichever placement currently
    // owns the runtime before closing its log/screen.
    const held = live.quiesced;
    live.quiesced = null;
    for (const raw of held ?? []) this.handleData(live, raw);
    const currentStream = live.stream;
    const currentTerm = live.term;
    if (live.record) this.logs.close(currentStream, currentTerm);
    this.live.delete(this.key(currentStream, currentTerm));
    this.emit('exit', {
      stream: currentStream,
      term: currentTerm,
      exitCode,
    } satisfies PtyExitEvent);
    void this.screens.release(currentStream, currentTerm);
  }

  /** The last 32 visible agent rows, a soft-wrapped row joined onto the row above it. */
  statusOutput(stream: string): Promise<string> {
    return this.screens.textTail(stream, 'agent', true);
  }

  /**
   * The same rows as drawn, each on its own line (peer agents X49). The agent control's
   * composer rules read this: Claude Code draws its composer row straight after a
   * full-width rule, so the joined read hides that rule.
   */
  statusRows(stream: string): Promise<string> {
    return this.screens.textTail(stream, 'agent', true, 'drawn');
  }

  /**
   * The agent screen's accepted-output count (`TerminalScreenStateStore.inputRevision`).
   * Read just before `statusOutput` or `statusRows`, a later different value means output arrived
   * after the capture. Null when output may be held outside the screen (a native
   * switch is freezing it) or no screen exists.
   */
  statusRevision(stream: string): number | null {
    const live = this.live.get(this.key(stream, 'agent'));
    if (!live || live.quiesced !== null) return null;
    return this.screens.inputRevision(stream, 'agent');
  }

  notificationOutput(stream: string): Promise<string> {
    return this.screens.textTail(stream, 'agent');
  }

  private handleData(live: Live, raw: string): void {
    const { stream, term, record, filter, proc } = live;
    const { data, deltas } = filter.push(raw);
    for (const delta of deltas) {
      if (delta.op === 'cwd') {
        this.emit('cwd', { stream, term, cwd: delta.path } satisfies PtyCwdEvent);
      } else {
        this.emit('env-delta', { stream, term, delta } satisfies PtyEnvDeltaEvent);
      }
    }
    if (data === '') return; // chunk fully swallowed by the side-channel
    // Answer dynamic-colour queries the moment they appear in the output —
    // passive detection, the bytes still flow to logs and viewers untouched.
    if (this.theme) {
      for (const code of findColourQueries(live.queryTail, data)) {
        const report = this.theme.report(code);
        if (report !== null) proc.write(report);
      }
      live.queryTail = data.slice(-QUERY_CARRY);
    }
    if (record) this.logs.append(stream, term, data);
    this.screens.write(stream, term, data);
    this.emit('data', { stream, term, data } satisfies PtyDataEvent);
  }

  /**
   * Freeze every terminal segment under `source`, then make the same runtime
   * continue under `target`. Processes, descriptors, environment, and PTY
   * sizes are retained; only the durable placement address changes.
   */
  async rebindStream(source: string, target: string): Promise<string[]> {
    if (source === target) return this.liveTerms(source);
    const entries = [...this.live.values()].filter((live) => live.stream === source);
    for (const live of entries) {
      if (this.has(target, live.term)) throw new Error(`pty ${target} ${live.term} already live`);
      live.quiesced = [];
    }
    const sidecars = this.sidecars.get(source);
    if (sidecars) {
      this.sidecars.delete(source);
      this.sidecars.set(target, sidecars);
    }
    for (const live of entries) {
      const sourceKey = this.key(source, live.term);
      const targetKey = this.key(target, live.term);
      if (live.record) this.logs.close(source, live.term);
      this.live.delete(sourceKey);
      const size = this.sizes.get(sourceKey) ?? DEFAULT_SIZE;
      this.sizes.set(targetKey, size);
      this.screens.resize(target, live.term, size.cols, size.rows);
      live.stream = target;
      this.live.set(targetKey, live);
      // State cleanup is best-effort and must not leave a moved process under
      // two session identities if its persisted screen cannot be released.
      await this.screens.release(source, live.term).catch(() => undefined);
      // The process may have exited during the await; its exit callback has
      // already flushed held output and removed the target key in that case.
      if (this.live.get(targetKey) !== live) continue;
      const held = live.quiesced;
      live.quiesced = null;
      for (const raw of held ?? []) this.handleData(live, raw);
    }
    return entries.map((live) => live.term);
  }

  /** Make a full-screen TUI repaint after a lifecycle stream switch. */
  redraw(stream: string, term: string): void {
    const key = this.key(stream, term);
    const live = this.live.get(key);
    if (!live) return;
    const size = this.sizes.get(key) ?? DEFAULT_SIZE;
    if (live.conpty) return live.conpty.redraw(size.cols, size.rows);
    try {
      live.proc.resize(size.cols + 1, size.rows);
      live.proc.resize(size.cols, size.rows);
    } catch {
      // The process may exit between the two resize calls.
    }
  }

  write(stream: string, term: string, data: string, source: 'human' | 'script' = 'human'): void {
    // Terminal reports alone are not the owner typing (peer agents X50).
    if (source === 'human' && data && !terminalReportsOnly(data))
      this.emit('input', { stream, term });
    this.live.get(this.key(stream, term))?.proc.write(data);
  }

  /**
   * Size a PTY, remembering the size for whatever PTY takes this (stream, term)
   * next — a resize that arrives while nothing is live (a viewer attached to an
   * exited session) is therefore not lost, it just applies to the resume.
   */
  resize(stream: string, term: string, cols: number, rows: number): void {
    if (cols > 0 && rows > 0) this.sizes.set(this.key(stream, term), { cols, rows });
    this.screens.resize(stream, term, cols, rows);
    // Windows: a ConPTY not yet ready, closed or torn down is never resized.
    const conpty = this.live.get(this.key(stream, term))?.conpty;
    if (conpty) return conpty.resize(cols, rows);
    try {
      this.live.get(this.key(stream, term))?.proc.resize(cols, rows);
    } catch {
      // Resizing a PTY that exited between lookup and call is harmless.
    }
  }

  /**
   * The size of a (stream, term): the last one set, the default for a live PTY
   * that was never resized, or null when nothing is known.
   */
  size(stream: string, term: string): { cols: number; rows: number } | null {
    const key = this.key(stream, term);
    return this.sizes.get(key) ?? (this.live.has(key) ? DEFAULT_SIZE : null);
  }

  /**
   * Drop the remembered sizes for a stream — its session is gone for good, so no
   * later PTY can want them (an archive is NOT gone: it resumes at its size).
   */
  forget(stream: string): void {
    const prefix = `${stream} `;
    for (const key of [...this.sizes.keys()]) if (key.startsWith(prefix)) this.sizes.delete(key);
    void this.screens.forget(stream);
    this.sidecars.delete(stream);
  }

  /**
   * A self-contained terminal snapshot for viewer attachment. Older terminals
   * have only a raw log, so import that once as a compatibility seed; all new
   * output is parsed continuously and persisted by TerminalScreenStateStore.
   */
  async snapshot(stream: string, term: string, cols?: number, rows?: number): Promise<string> {
    // Reflow the saved screen to the attaching viewer before serialising it.
    // The real PTY is resized only after replay, so its resulting redraw is
    // unambiguously live output after the snapshot boundary. An observer
    // (no size) gets the screen at the size it already has.
    if (cols !== undefined && rows !== undefined) this.screens.resize(stream, term, cols, rows);
    try {
      let snapshot = await this.screens.snapshot(stream, term);
      if (snapshot !== null) return snapshot;
      const legacyTail = this.logs.readTail(stream, term);
      if (legacyTail === '') return '';
      this.screens.write(stream, term, legacyTail);
      snapshot = await this.screens.snapshot(stream, term);
      return snapshot ?? '';
    } finally {
      if (!this.has(stream, term)) void this.screens.release(stream, term);
    }
  }

  /** Capture the existing emulator queue without resizing or importing another log segment. */
  async canonicalSnapshot(
    stream: string,
    term: string,
    cols?: number,
    rows?: number,
    accept?: (data: string) => void,
  ): Promise<string> {
    if (cols !== undefined && rows !== undefined) this.screens.resize(stream, term, cols, rows);
    return (await this.screens.snapshot(stream, term, accept)) ?? '';
  }

  /** Fence delayed launch preparation before shutdown starts stopping children. */
  beginShutdown(): void {
    this.closing = true;
  }

  async closeTerminalStates(): Promise<void> {
    await this.screens.closeAll();
  }

  /**
   * Windows: waits, up to `ms`, for the teardowns still ending what exited
   * PTYs' consoles held (their exits were reported at their deadlines).
   * Resolves at once on POSIX.
   */
  async settleTeardowns(ms: number): Promise<void> {
    if (this.conpty) await this.conpty.settle(ms);
  }

  /**
   * POSIX delivers `signal` (node-pty's default is SIGHUP). On Windows no
   * signal reaches node-pty: SIGKILL ends the root at once, and anything
   * else closes the console, ending what is attached to it and nothing
   * else (conpty-lifecycle.ts).
   */
  kill(stream: string, term: string, signal?: string): boolean {
    const rec = this.live.get(this.key(stream, term));
    if (!rec) return false;
    if (rec.conpty) rec.conpty.stop(signal);
    else rec.proc.kill(signal);
    return true;
  }

  killAll(stream?: string, signal?: string): void {
    for (const [key, rec] of this.live) {
      if (stream === undefined || key.startsWith(`${stream} `)) {
        if (rec.conpty) rec.conpty.stop(signal);
        else rec.proc.kill(signal);
      }
    }
  }

  has(stream: string, term: string): boolean {
    return this.live.has(this.key(stream, term));
  }

  /** Exact PTY root, excluding other shell tabs and lifecycle sidecars. */
  /** The live PTY's launched program (`Live.program`), or null when none is live (K25). */
  programFor(stream: string, term: string): string | null {
    return this.live.get(this.key(stream, term))?.program ?? null;
  }

  pidFor(stream: string, term: string): number | null {
    return this.live.get(this.key(stream, term))?.proc.pid ?? null;
  }

  liveCount(): number {
    return this.live.size;
  }

  /** Daemon-owned terminals, including login prompts; external owners are absent. */
  interruptionInventory() {
    return [...this.live.values()].map(({ instance, stream, term, proc }) => ({
      instance,
      stream,
      term,
      pid: proc.pid,
    }));
  }

  liveTerms(stream: string): string[] {
    const prefix = `${stream} `;
    return [...this.live.keys()]
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  }

  /** OS pids of every live PTY on a stream (agent + shell-N terms). */
  pidsFor(stream: string): number[] {
    const prefix = `${stream} `;
    return [
      ...[...this.live.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([, rec]) => rec.proc.pid),
      ...(this.sidecars.get(stream)?.pids ?? []),
    ];
  }

  registerSidecars(stream: string, pids: number[], hiddenPorts: number[]): void {
    this.sidecars.set(stream, {
      pids: new Set(pids),
      hiddenPorts: new Set(hiddenPorts),
    });
  }

  unregisterSidecars(stream: string): void {
    this.sidecars.delete(stream);
  }

  hiddenPortsFor(stream: string): ReadonlySet<number> {
    return this.sidecars.get(stream)?.hiddenPorts ?? new Set();
  }

  /**
   * Daemon-injected terminal line (e.g. "skip-permissions not permitted"):
   * recorded in the log and broadcast like PTY output, without touching stdin.
   */
  note(stream: string, term: string, text: string): void {
    const data = `\r\n[puddle] ${text}\r\n`;
    if (this.live.get(this.key(stream, term))?.record !== false)
      this.logs.append(stream, term, data);
    this.screens.write(stream, term, data);
    this.emit('data', { stream, term, data } satisfies PtyDataEvent);
  }

  private key(stream: string, term: string): string {
    return `${stream} ${term}`;
  }
}

/**
 * POSIX names are exact: only the named variables leave, other spellings are
 * other variables. A trailing `*` takes out every variable with that prefix.
 */
function withoutVariables(
  env: NodeJS.ProcessEnv,
  unset: readonly string[] | undefined,
): Record<string, string> {
  deleteEnvNames(env, unset, 'linux');
  return env as Record<string, string>;
}

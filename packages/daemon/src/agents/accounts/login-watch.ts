import { stat } from 'node:fs/promises';
import { LOGIN_KEEP_OPEN_MS, type Account, type LoginState } from '@puddle/shared';
import type { HostBackgroundTasks } from '../../host/lifecycle/background.js';
import type { PtyDataEvent, PtyManager } from '../../pty/pty-manager.js';
import type { AgentAdapter, LoginVerdict } from '../adapter.js';

/** The watch's clock. Injected so tests run without real timers. */
export interface LoginClock {
  now(): number;
  /** Runs `fn` once after `ms`. The returned function cancels it. */
  after(ms: number, fn: () => void): () => void;
}

export const systemLoginClock: LoginClock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

export const LOGIN_TIMING = {
  /** Output wakes the watch this long after it arrived, once per burst. */
  outputDelayMs: 1_000,
  /** The fallback without output starts here, grows by `pollFactor`, and stops growing at `maxPollMs`. */
  firstPollMs: 2_000,
  pollFactor: 1.5,
  maxPollMs: 15_000,
  /** The agent's check can start a process: at most one per this interval. */
  checkIntervalMs: 5_000,
  /**
   * After a verified sign-in the agent may still write (K21 review): it is
   * asked to end once the login has had no output and no change to its
   * evidence for this long, which also leaves the dialog time to say so...
   */
  quietMs: 5_000,
  /** ...or this long after the verification, however busy it stays. */
  finishCapMs: 30_000,
  /** An agent that did not end by itself this long after being asked is killed. */
  stopGraceMs: 5_000,
} as const;

/**
 * Size, modification time and inode of each path, or `-` for a missing one.
 * Metadata only: no file is opened.
 */
export async function loginFingerprint(paths: readonly string[]): Promise<string> {
  const parts = await Promise.all(
    paths.map(async (path) => {
      try {
        const info = await stat(path);
        return `${info.size}:${info.mtimeMs}:${info.ino}`;
      } catch {
        return '-';
      }
    }),
  );
  return parts.join('|');
}

/** What a watch-time check reports back to the watch. */
export interface LoginCheckInput {
  createdAt: string;
  verdict: LoginVerdict;
  /** `close`: the dialog closed, so a "no" counts as the login's ending. */
  phase: 'watch' | 'close';
}

/** Whether a check confirmed a new sign-in, saw a refusal, or neither. */
export type LoginCheckResult = LoginState | null;

export interface LoginWatchDeps {
  ptys: Pick<PtyManager, 'on' | 'off' | 'has' | 'kill' | 'statusOutput'>;
  background: HostBackgroundTasks;
  clock: LoginClock;
  fingerprint: (paths: readonly string[]) => Promise<string>;
  /** Terminal views attached to the login stream. */
  viewers: (stream: string) => number;
  /** The account behind a watch, or null once it was deleted or its id names another one. */
  current: (id: number, createdAt: string) => Account | null;
  /** Checks the sign-in and stores the outcome. */
  check: (id: number, input: LoginCheckInput) => Promise<LoginCheckResult>;
}

/** What the watch knew when its login ended, for the ending check. */
export interface EndedWatch {
  createdAt: string;
  /** The watch had already verified the sign-in and asked the agent to end. */
  finished: boolean;
  /**
   * The watch ended an unwatched login itself (K21 review), so its exit code
   * is the daemon's kill, not the agent's: node-pty reports a signal death as
   * 0 on Linux and macOS.
   */
  abandoned: boolean;
  paths: readonly string[];
  /** Evidence metadata when the watch began, or null if it never read it. */
  primed: string | null;
  /** The login screen at the exit, or the last one the watch read. */
  verdict: Promise<LoginVerdict>;
}

interface Watch {
  readonly id: number;
  readonly createdAt: string;
  readonly stream: string;
  readonly paths: readonly string[];
  readonly screen: ((text: string) => LoginVerdict) | undefined;
  /**
   * No evidence files and no screen verdict (K23): only login output says
   * something may have changed, so output since the last check counts as a
   * change for the rate-limited check.
   */
  readonly blind: boolean;
  outputSinceCheck: boolean;
  primed: string | null;
  checked: string | null;
  verdict: LoginVerdict;
  checkedVerdict: LoginVerdict;
  lastCheck: number | null;
  delay: number;
  force: boolean;
  unviewedSince: number | null;
  stopping: 'finish' | 'abandon' | null;
  /** While a verified login settles before its hang-up: when it was verified, last active, and its evidence. */
  settling: { since: number; active: number; print: string } | null;
  closing: Promise<LoginCheckResult> | null;
  cancelPoll: (() => void) | null;
  cancelOutput: (() => void) | null;
  cancelStop: (() => void) | null;
}

const LOGIN_STREAM = /^login-([0-9]+)$/;

/** The account id of a login stream, or null for any other stream. */
export function loginStreamAccount(stream: string): number | null {
  const match = LOGIN_STREAM.exec(stream);
  return match ? Number(match[1]) : null;
}

/**
 * One watch per account whose login PTY runs (K21). It wakes on the login
 * terminal's output and on a fallback that backs off, compares the adapter's
 * evidence metadata, and asks the agent's own check only after that changed,
 * at most every `checkIntervalMs`. An adapter with neither evidence files nor
 * a screen verdict (K23) has nothing to compare: there, output since the last
 * check is the change, so its status command still runs at that rate while
 * the login draws, and never on the fallback alone. A verified sign-in with evidence behind it
 * (changed files or a ready screen) ends the agent: asked first, killed after
 * a grace. A login nobody has watched for
 * `LOGIN_KEEP_OPEN_MS` is ended the same way. No watch, no timer and no
 * output listener exist while no login runs.
 */
export class LoginWatches {
  private readonly watches = new Map<number, Watch>();
  private listening = false;
  private closed = false;

  constructor(private readonly deps: LoginWatchDeps) {}

  /** A login PTY was spawned or reattached for this account. */
  opened(account: Account, adapter: AgentAdapter): void {
    if (this.closed) return;
    const stream = `login-${account.id}`;
    const old = this.watches.get(account.id);
    if (old && old.createdAt === account.created_at && this.deps.ptys.has(stream, 'agent')) {
      // Opened again: check at once, and start the backoff over.
      if (old.stopping) return;
      old.force = true;
      old.unviewedSince = null;
      old.delay = LOGIN_TIMING.firstPollMs;
      this.wake(old);
      return;
    }
    if (old) this.remove(old);
    if (!this.deps.ptys.has(stream, 'agent')) return;
    const paths = adapter.loginEvidence?.(account) ?? [];
    const screen = adapter.loginScreen?.bind(adapter);
    const watch: Watch = {
      id: account.id,
      createdAt: account.created_at,
      stream,
      paths,
      screen,
      blind: paths.length === 0 && screen === undefined,
      outputSinceCheck: false,
      primed: null,
      checked: null,
      verdict: 'pending',
      checkedVerdict: 'pending',
      lastCheck: null,
      delay: LOGIN_TIMING.firstPollMs,
      force: false,
      unviewedSince: null,
      stopping: null,
      settling: null,
      closing: null,
      cancelPoll: null,
      cancelOutput: null,
      cancelStop: null,
    };
    this.watches.set(account.id, watch);
    this.listen();
    this.wake(watch);
  }

  has(id: number): boolean {
    return this.watches.has(id);
  }

  /** The watch has verified a sign-in and is ending the agent. */
  finishing(id: number): boolean {
    return this.watches.get(id)?.stopping === 'finish';
  }

  /**
   * The login dialog closed: check now, outside the rate limit, with the
   * ending's rules. A confirmed sign-in with evidence behind it ends the
   * agent. Anything else keeps it
   * running and watched until it signs in or nobody watched it for
   * `LOGIN_KEEP_OPEN_MS`. Concurrent closes share one check.
   */
  closing(id: number): Promise<LoginCheckResult> | null {
    const watch = this.watches.get(id);
    if (!watch || watch.stopping) return null;
    watch.closing ??= (async () => {
      try {
        const [print, verdict] = await Promise.all([
          this.deps.fingerprint(watch.paths),
          this.readScreen(watch),
        ]);
        if (!this.current(watch)) return null;
        watch.verdict = verdict;
        if (watch.primed === null) watch.primed = print;
        this.checked(watch, print, verdict);
        const result = await this.deps.check(watch.id, {
          createdAt: watch.createdAt,
          verdict,
          phase: 'close',
        });
        if (result === 'signed_in' && this.current(watch) && this.evidenced(watch, print, verdict))
          this.stop(watch, 'finish', print);
        return result;
      } finally {
        watch.closing = null;
      }
    })();
    return watch.closing;
  }

  /** The login PTY exited: the watch ends, and reports what it knew. */
  end(id: number): EndedWatch | null {
    const watch = this.watches.get(id);
    if (!watch) return null;
    // Before the screen is released, which follows the exit event.
    const screen = this.readScreen(watch);
    this.remove(watch);
    return {
      createdAt: watch.createdAt,
      finished: watch.stopping === 'finish',
      abandoned: watch.stopping === 'abandon',
      paths: watch.paths,
      primed: watch.primed,
      verdict: screen.then((verdict) => (verdict === 'pending' ? watch.verdict : verdict)),
    };
  }

  /** The account is being deleted: its watch goes, before its PTY is killed. */
  forget(id: number): void {
    const watch = this.watches.get(id);
    if (watch) this.remove(watch);
  }

  close(): void {
    this.closed = true;
    for (const watch of [...this.watches.values()]) this.remove(watch);
  }

  private readonly output = (event: PtyDataEvent): void => {
    if (event.term !== 'agent') return;
    const id = loginStreamAccount(event.stream);
    if (id === null) return;
    const watch = this.watches.get(id);
    if (!watch) return;
    // A verified login still drawing is not quiet yet: no timer, only the time.
    if (watch.settling) {
      watch.settling.active = this.deps.clock.now();
      return;
    }
    if (watch.stopping) return;
    if (watch.blind) watch.outputSinceCheck = true;
    if (watch.cancelOutput) return;
    watch.cancelOutput = this.deps.clock.after(LOGIN_TIMING.outputDelayMs, () => {
      watch.cancelOutput = null;
      this.wake(watch);
    });
  };

  private wake(watch: Watch): void {
    if (!this.current(watch) || watch.stopping) return;
    // A busy key means this watch is still observing: it schedules the next
    // poll when it ends. Paused or saturated upkeep keeps a poll coming.
    if (
      !this.deps.background.start(`login-watch:${watch.id}`, () => this.observe(watch)) &&
      !watch.cancelPoll
    )
      this.poll(watch);
  }

  private async observe(watch: Watch): Promise<void> {
    if (!this.current(watch) || watch.stopping) return;
    if (!this.deps.ptys.has(watch.stream, 'agent')) {
      // Ended without an exit event reaching here (it came first): nothing to watch.
      this.remove(watch);
      return;
    }
    const now = this.deps.clock.now();
    if (this.deps.viewers(watch.stream) > 0) watch.unviewedSince = null;
    else {
      watch.unviewedSince ??= now;
      if (now - watch.unviewedSince >= LOGIN_KEEP_OPEN_MS) {
        this.stop(watch, 'abandon');
        return;
      }
    }
    const account = this.deps.current(watch.id, watch.createdAt);
    if (!account) {
      this.remove(watch);
      return;
    }
    if (watch.primed !== null && account.logged_in) {
      // A re-login of a signed-in account: no check can tell a new sign-in
      // from the old one, so the user ends it, or its ending decides.
      watch.force = false;
      this.poll(watch);
      return;
    }
    const [print, verdict] = await Promise.all([
      this.deps.fingerprint(watch.paths),
      this.readScreen(watch),
    ]);
    // Read again after the awaits: an exit, a deletion or a close may have come.
    if (!this.current(watch) || watch.stopping) return;
    watch.verdict = verdict;
    if (watch.primed === null) {
      watch.primed = print;
      watch.checked = print;
      watch.checkedVerdict = verdict;
      if (!watch.force || account.logged_in) {
        watch.force = false;
        this.poll(watch);
        return;
      }
    }
    const changed =
      watch.force ||
      print !== watch.checked ||
      verdict !== watch.checkedVerdict ||
      watch.outputSinceCheck;
    if (!changed || this.deps.current(watch.id, watch.createdAt)?.logged_in !== false) {
      watch.force = false;
      this.poll(watch);
      return;
    }
    const since = watch.lastCheck === null ? Infinity : now - watch.lastCheck;
    if (since < LOGIN_TIMING.checkIntervalMs) {
      this.poll(watch, LOGIN_TIMING.checkIntervalMs - since);
      return;
    }
    watch.force = false;
    this.checked(watch, print, verdict);
    const result = await this.deps.check(watch.id, {
      createdAt: watch.createdAt,
      verdict,
      phase: 'watch',
    });
    if (!this.current(watch) || watch.stopping) return;
    if (result === 'signed_in' && this.evidenced(watch, print, verdict))
      this.stop(watch, 'finish', print);
    else this.poll(watch);
  }

  /**
   * Whether a positive answer has evidence behind it (K21 review): the
   * declared files changed since the watch began, or the screen shows the
   * agent ready. Without either, the answer may come from files the agent
   * wrote before its browser step, so the agent keeps running, watched, under
   * the keep-open bound, and the sign-in it may still be finishing is not cut.
   */
  private evidenced(watch: Watch, print: string, verdict: LoginVerdict): boolean {
    return print !== watch.primed || verdict === 'signed_in';
  }

  private checked(watch: Watch, print: string, verdict: LoginVerdict): void {
    watch.outputSinceCheck = false;
    watch.checked = print;
    watch.checkedVerdict = verdict;
    watch.lastCheck = this.deps.clock.now();
  }

  private readScreen(watch: Watch): Promise<LoginVerdict> {
    const screen = watch.screen;
    if (!screen) return Promise.resolve('pending');
    // The text stays in this call: only the verdict is kept.
    return this.deps.ptys.statusOutput(watch.stream).then(
      (text) => screen(text),
      () => 'pending' as const,
    );
  }

  /** The next fallback wake, or a sooner one when a check waits for its interval. */
  private poll(watch: Watch, within?: number): void {
    if (!this.current(watch) || watch.stopping) return;
    watch.cancelPoll?.();
    const delay = within === undefined ? watch.delay : Math.min(within, watch.delay);
    if (within === undefined)
      watch.delay = Math.min(watch.delay * LOGIN_TIMING.pollFactor, LOGIN_TIMING.maxPollMs);
    watch.cancelPoll = this.deps.clock.after(delay, () => {
      watch.cancelPoll = null;
      this.wake(watch);
    });
  }

  /**
   * Ends the login agent: the hang-up (a console close on Windows) lets it
   * exit by itself, and a kill follows if it is still there after the grace.
   * After a verified sign-in the hang-up waits until the login has been quiet
   * for `quietMs` (no output, unchanged evidence), at most `finishCapMs`.
   * Everything acts only while this watch is still the account's, so a later
   * login of the same account is never touched.
   */
  private stop(watch: Watch, reason: 'finish' | 'abandon', print?: string): void {
    if (watch.stopping) return;
    watch.stopping = reason;
    this.cancel(watch);
    if (reason === 'abandon') {
      this.hangUp(watch);
      return;
    }
    const now = this.deps.clock.now();
    watch.settling = { since: now, active: now, print: print ?? watch.primed ?? '' };
    this.settleAfter(watch, LOGIN_TIMING.quietMs);
  }

  private settleAfter(watch: Watch, ms: number): void {
    watch.cancelStop = this.deps.clock.after(ms, () => {
      watch.cancelStop = null;
      void this.settle(watch);
    });
  }

  /** One look at a verified login that is settling: hang up once quiet or at the cap. */
  private async settle(watch: Watch): Promise<void> {
    const settling = watch.settling;
    if (!settling || !this.current(watch)) return;
    const print = await this.deps.fingerprint(watch.paths).catch(() => settling.print);
    // Read again after the await: an exit, a deletion or closure may have come.
    if (!this.current(watch) || watch.settling !== settling) return;
    const now = this.deps.clock.now();
    if (print !== settling.print) {
      settling.print = print;
      settling.active = now;
    }
    const left = LOGIN_TIMING.finishCapMs - (now - settling.since);
    const quiet = now - settling.active;
    if (left <= 0 || quiet >= LOGIN_TIMING.quietMs) this.hangUp(watch);
    else this.settleAfter(watch, Math.min(LOGIN_TIMING.quietMs - quiet, left));
  }

  private hangUp(watch: Watch): void {
    watch.settling = null;
    const kill = (signal?: string): void => {
      if (this.current(watch)) this.deps.ptys.kill(watch.stream, 'agent', signal);
    };
    kill();
    watch.cancelStop = this.deps.clock.after(LOGIN_TIMING.stopGraceMs, () => {
      watch.cancelStop = null;
      kill('SIGKILL');
    });
  }

  private current(watch: Watch): boolean {
    return !this.closed && this.watches.get(watch.id) === watch;
  }

  private cancel(watch: Watch): void {
    watch.cancelPoll?.();
    watch.cancelOutput?.();
    watch.cancelPoll = watch.cancelOutput = null;
  }

  private remove(watch: Watch): void {
    this.cancel(watch);
    watch.cancelStop?.();
    watch.cancelStop = null;
    watch.settling = null;
    if (this.watches.get(watch.id) === watch) this.watches.delete(watch.id);
    if (this.watches.size === 0 && this.listening) {
      this.deps.ptys.off('data', this.output);
      this.listening = false;
    }
  }

  private listen(): void {
    if (this.listening) return;
    this.deps.ptys.on('data', this.output);
    this.listening = true;
  }
}

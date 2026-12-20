/**
 * The history index service (memory and history M8b), on the daemon's
 * thread: a thin owner of each profile's demand window (`builder.ts`).
 *
 * - Constructing it starts nothing and makes no folder. Only `demand` opens a
 *   window, and only for a profile that exists, is not being deleted, and
 *   while the host is neither paused, draining nor shutting down
 *   (`HostAdmission.draining`). A malformed id, a `.deleting-*` leftover or an
 *   id with no profile row does nothing.
 * - `pause` is a host update participant: it cancels every running slice,
 *   ends every window and refuses demands until released. Its drain resolves
 *   only once every thread that may hold an index file has ended, after any
 *   other work on it, so no file stays open through the pause. Release starts
 *   nothing: the next demand does. Release collection does not pause it.
 * - `end(profile)` is profile deletion's step: it refuses the profile's
 *   demands until released, cancels and ends its window, and drains its
 *   worker when the caller asks (the import's end drains it otherwise, after
 *   the import's own cancel).
 * - `close` is shutdown: every window ends for good.
 *
 * It holds a map entry per open window and one coverage record per profile
 * that had one, dropped when the profile is deleted.
 *
 * Coverage changes (M9a) reach `onCoverage`: after a catch-up reply at most
 * once every `INDEX_EVENT_MS` per profile, and always when a window ends.
 * The throttle is a time per profile from the injected clock, kept here
 * because a new builder serves each window, so nothing is ever scheduled and
 * nothing is sent after a window ends. It is dropped with the profile.
 */
import { randomBytes } from 'node:crypto';
import type { HistoryWorkers } from '../worker/pool.js';
import {
  IndexBuilder,
  realIndexClock,
  type IndexBuilderDeps,
  type IndexClock,
  type IndexCoverage,
  type IndexSlices,
  type IndexStopReason,
  type PriorityWord,
} from './builder.js';
import type { IndexCatalogueDeps } from './catalogue.js';

const PROFILE = /^[0-9a-f]{10}$/;

/** At most one coverage event per profile this often while a window builds (M9a). */
export const INDEX_EVENT_MS = 1_000;

export interface HistoryIndexServiceOptions {
  profilesDir: string;
  workers: Pick<HistoryWorkers, 'run' | 'idle' | 'release' | 'releaseWhenIdle' | 'drainProfile'>;
  catalogue: IndexCatalogueDeps;
  /** Catalogue ids of the conversations of the most recently active placements. */
  recent(profile: string, since: string, limit: number): readonly number[];
  /** Whether the profile's row exists. */
  profileExists(profile: string): boolean;
  /** The host's long-work signal: aborted while an update pause or shutdown holds. */
  draining?(): AbortSignal;
  clock?: IndexClock;
  /** Test seams: the catch-up task to run, and an observer of every reply. */
  catchUp?: IndexSlices;
  onSlice?(reply: unknown): void;
  /** Told the profile's coverage when it changed: throttled, see the module comment. */
  onCoverage?(profile: string, coverage: IndexCoverage): void;
}

export interface IndexPauseHold {
  drain(timeoutMs?: number): Promise<void>;
  release(): void;
}

const EMPTY: IndexCoverage = Object.freeze({
  known: 0,
  caughtUp: 0,
  parked: 0,
  building: false,
  stopped: null,
});

export class HistoryIndexService {
  private readonly windows = new Map<string, IndexBuilder>();
  private readonly last = new Map<string, IndexCoverage>();
  private readonly ending = new Map<string, number>();
  /** When each profile's last coverage event was sent, by the injected clock. */
  private readonly sent = new Map<string, number>();
  private paused = false;
  private closed = false;
  private stopping: Promise<void> = Promise.resolve();
  private readonly clock: IndexClock;
  private readonly deps: IndexBuilderDeps;
  private sweeps = 0;

  constructor(private readonly options: HistoryIndexServiceOptions) {
    this.clock = options.clock ?? realIndexClock;
    this.deps = {
      profilesDir: options.profilesDir,
      workers: options.workers,
      catalogue: options.catalogue,
      recent: options.recent,
      clock: this.clock,
      // A fresh token per daemon run: its first pass checks every source once.
      recheck: randomBytes(8).toString('hex'),
      sweep: () => (this.sweeps = Math.max(this.sweeps + 1, Math.floor(this.clock.now()))),
      ...(options.catchUp ? { catchUp: options.catchUp } : {}),
      ...(options.onSlice ? { onSlice: options.onSlice } : {}),
      onProgress: (builder) => this.progress(builder),
    };
  }

  /**
   * Opens `profile`'s window for `INDEX_WINDOW_MS`, or extends the open one.
   * True when the profile has a window that is open and not closing after the
   * call: only then may a search open its index (M9a). `now` starts a pass
   * whatever `INDEX_REPASS_MS` says, or runs one more after the running one.
   * `repass: false` (an agent's search or link lookup, M12b) opens or extends
   * the window and starts a pass only when none runs or waits and the last
   * began at least `AGENT_REPASS_MS` ago (F1).
   */
  demand(profile: string, options: { now?: boolean; repass?: boolean } = {}): boolean {
    if (!PROFILE.test(profile) || this.paused || this.closed || this.ending.has(profile))
      return false;
    if (this.options.draining?.().aborted) return false;
    const open = this.windows.get(profile);
    if (open) {
      open.demand(options.now === true, options.repass !== false);
      return !open.isEnding;
    }
    if (!this.options.profileExists(profile)) return false;
    const builder = new IndexBuilder(
      profile,
      this.deps,
      (ended) => this.ended(ended),
      this.last.get(profile),
    );
    this.windows.set(profile, builder);
    builder.demand(options.now === true, options.repass !== false);
    return !builder.isEnding;
  }

  /**
   * `IndexBuilder.onPassEnd` of the profile's open window, or null with none,
   * or while paused, closed, draining or ending (F1).
   */
  onPassEnd(profile: string, listener: () => void): (() => void) | null {
    if (!this.windowOpen(profile)) return null;
    return this.windows.get(profile)!.onPassEnd(listener);
  }

  /** Whether a demand would find the profile's window open now. Starts and extends nothing. */
  windowOpen(profile: string): boolean {
    if (this.paused || this.closed || this.ending.has(profile)) return false;
    if (this.options.draining?.().aborted === true) return false;
    const open = this.windows.get(profile);
    return open !== undefined && !open.isEnding;
  }

  /**
   * Catches up the chat source of catalogue conversation `conversationId`
   * ahead of the rest (M9b), within `timeoutMs` or until `signal` aborts. It
   * demands first, so a priority opens or extends the window: with no window
   * it is `not_done` and sends nothing. See `IndexBuilder.prioritise`. Never
   * throws for any of its words.
   */
  async prioritise(
    profile: string,
    conversationId: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<PriorityWord> {
    if (signal?.aborted === true || !Number.isSafeInteger(conversationId) || conversationId < 1)
      return 'not_done';
    if (!this.demand(profile)) return 'not_done';
    const window = this.windows.get(profile);
    if (!window || window.isEnding) return 'not_done';
    return window.prioritise(conversationId, timeoutMs, signal);
  }

  /** Priorities waiting or being served in every window. Counts only, for tests. */
  prioritiesHeld(): number {
    let held = 0;
    for (const window of this.windows.values()) held += window.prioritiesHeld;
    return held;
  }

  /** What the index of `profile` covers: counts and fixed words only. */
  coverage(profile: string): IndexCoverage {
    return this.windows.get(profile)?.coverage() ?? this.last.get(profile) ?? { ...EMPTY };
  }

  /** A host update participant. See the module comment. */
  pause(): IndexPauseHold {
    this.paused = true;
    this.stopping = this.stopAll('paused').then(() => this.releaseThreads());
    let released = false;
    return {
      drain: (timeoutMs) => this.drain(timeoutMs),
      release: () => {
        if (released) return;
        released = true;
        this.resume();
      },
    };
  }

  /** Accepts demands again after a pause. Starts nothing. */
  resume(): void {
    if (!this.closed) this.paused = false;
  }

  /** Resolves once every window a pause or shutdown ended has stopped. */
  drain(timeoutMs = 30_000): Promise<void> {
    return within(this.stopping, timeoutMs, this.clock);
  }

  /**
   * Profile deletion: refuses `profile`'s demands until the returned release,
   * ends its window, and with `worker` drains its worker too.
   */
  async end(profile: string, options: { worker?: boolean } = {}): Promise<() => void> {
    this.ending.set(profile, (this.ending.get(profile) ?? 0) + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const held = (this.ending.get(profile) ?? 1) - 1;
      if (held > 0) this.ending.set(profile, held);
      else this.ending.delete(profile);
    };
    try {
      await this.windows.get(profile)?.end('unavailable');
      this.last.delete(profile);
      this.sent.delete(profile);
      if (options.worker) await this.options.workers.drainProfile(profile);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Shutdown: ends every window for good. */
  async close(): Promise<void> {
    this.closed = true;
    this.paused = true;
    this.stopping = this.stopAll('paused');
    await this.stopping;
  }

  /** Resolves when no window builds or closes. For tests and the measurement script. */
  async settled(): Promise<void> {
    for (;;) {
      const busy = [...this.windows.values()];
      if (busy.length === 0) return;
      await Promise.all(busy.map((window) => window.settled()));
      // A window that only waits for its deadline is settled.
      if ([...this.windows.values()].every((window) => !window.busy)) return;
    }
  }

  /** Sizes of what the service holds. Counts only, for tests. */
  inspect(): { windows: number; last: number; ending: number; sent: number } {
    return {
      windows: this.windows.size,
      last: this.last.size,
      ending: this.ending.size,
      sent: this.sent.size,
    };
  }

  private async stopAll(reason: IndexStopReason): Promise<void> {
    await Promise.all([...this.windows.values()].map((window) => window.end(reason)));
  }

  /**
   * The update pause's last step: the thread of every profile that had a
   * window in this daemon run, the only ones that can hold an index file, is
   * given up once its other work (an import the imports' pause cancels, a read
   * the clients' pause awaits) has finished. The thread's end closes the file.
   * `drain`'s deadline bounds the wait.
   */
  private async releaseThreads(): Promise<void> {
    await Promise.all(
      [...this.last.keys()].map((profile) =>
        this.options.workers.releaseWhenIdle(profile).catch(() => undefined),
      ),
    );
  }

  /** A catch-up reply set the counts: told at most once every `INDEX_EVENT_MS`. */
  private progress(builder: IndexBuilder): void {
    if (this.windows.get(builder.profile) !== builder || builder.isEnding) return;
    const last = this.sent.get(builder.profile);
    if (last !== undefined && this.clock.now() - last < INDEX_EVENT_MS) return;
    this.tell(builder.profile, builder.coverage());
  }

  private tell(profile: string, coverage: IndexCoverage): void {
    if (!this.options.onCoverage || this.ending.has(profile)) return;
    this.sent.set(profile, this.clock.now());
    try {
      this.options.onCoverage(profile, coverage);
    } catch {
      // A listener's failure is its own.
    }
  }

  private ended(builder: IndexBuilder): void {
    if (this.windows.get(builder.profile) !== builder) return;
    this.windows.delete(builder.profile);
    this.last.set(builder.profile, builder.coverage());
    // The end of a window is always told, whatever the throttle says.
    this.tell(builder.profile, builder.coverage());
    // A demand that came while the window closed opens the next one.
    if (builder.reopen) this.demand(builder.profile);
  }
}

/** `promise`, or a rejection after `timeoutMs`. The timer never keeps the daemon alive. */
function within(promise: Promise<void>, timeoutMs: number, clock: IndexClock): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = clock.setTimeout(
      () => reject(new Error('The history index did not stop before the deadline')),
      timeoutMs,
    );
    promise.then(
      () => {
        clock.clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clock.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('The history index did not stop'));
      },
    );
  });
}

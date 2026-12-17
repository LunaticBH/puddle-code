/**
 * One profile's history index window (memory and history M8b, roadmap D5),
 * on the daemon's thread. Index work runs only inside a window that a demand
 * opened: `INDEX_WINDOW_MS` after the last demand, and nothing at all before
 * the first one.
 *
 * - One pass of a window: open the index, hand it the catalogue's chat sources
 *   page by page, catch up the conversations of the most recently used
 *   placements, hand it the archive's chats, then catch up whatever still
 *   waits, newest first, until nothing does. Each request to the worker is one
 *   slice, and the next is sent only after the last settled, so a read queued
 *   for the same worker meanwhile waits for at most the slice already running.
 * - The first pass of a daemon run checks every source once (`recheck`). Later
 *   passes check only conversations whose catalogue time moved, the recent
 *   placements' transcripts, and what is still waiting. Every check runs in
 *   the worker: the daemon's thread reads only its own catalogue.
 * - A request queued behind a long import waits without failing. When the
 *   window closes the queued request is withdrawn.
 * - When the window closes the running slice finishes, then the index is closed
 *   through `history-index-close` and the worker's thread is given up, so no
 *   thread, handle, timer or watcher is left. A pause, shutdown or profile
 *   deletion cancels the running slice instead. The next window resumes from
 *   each source's watermark in the index.
 * - One timer per open window, from the injected clock: it is re-armed for the
 *   time left when a demand moved the deadline meanwhile.
 *
 * Coverage holds counts and fixed words only: never a title, text or path.
 */
import type { z } from 'zod';
import type { HistoryTaskContract } from '../worker/contract.js';
import { realHistoryClock, type HistoryClock } from '../worker/host.js';
import type { HistoryWorkers } from '../worker/pool.js';
import {
  indexArchiveSourcesContract,
  indexCatchUpContract,
  indexChatSourcesContract,
  indexCloseContract,
  indexOpenContract,
  type INDEX_STATES,
  type indexCatchUpInputSchema,
  type indexCatchUpOutputSchema,
} from '../worker/tasks/index-contracts.js';
import { chatSourcePage, indexAccounts, type IndexCatalogueDeps } from './catalogue.js';

/** How long a window stays open after the last demand (D5). */
export const INDEX_WINDOW_MS = 120_000;
/** Placements whose transcripts every pass checks first, newest activity first (D5). */
export const INDEX_RECENT_PLACEMENTS = 64;
/** How recent a placement's activity must be to count as one of them (D5). */
export const INDEX_RECENT_MS = 24 * 60 * 60 * 1000;
/**
 * A demand in an open window starts another pass when the last one started at
 * least this long ago. A search typed letter by letter then costs one pass,
 * and a line written a few seconds before a search is still found by it.
 */
export const INDEX_REPASS_MS = 10_000;

/** Why the index is not building. `caught_up` is the good one. */
export type IndexStopReason =
  'caught_up' | 'window_closed' | 'index_full' | 'storage_low' | 'paused' | 'unavailable';

/** Plain data: counts and fixed words only. */
export interface IndexCoverage {
  /** Sources the index holds, chats and archive chats, not counting gone ones. */
  known: number;
  /** Of those, the ones with nothing left to read. */
  caughtUp: number;
  /** Of those, the ones set aside after repeated passing faults (`INDEX_DEFER_TRIES`). */
  parked: number;
  building: boolean;
  /** Null while building or before the first window. */
  stopped: IndexStopReason | null;
}

export interface IndexClock extends HistoryClock {
  now(): number;
}

export const realIndexClock: IndexClock = { ...realHistoryClock, now: () => Date.now() };

export type IndexWorkers = Pick<HistoryWorkers, 'run' | 'idle' | 'release'>;

export type CatchUpRequest = z.infer<typeof indexCatchUpInputSchema>;
export type CatchUpReply = z.infer<typeof indexCatchUpOutputSchema>;

/** The catch-up task to run. Tests give one that counts its reads. */
export interface IndexSlices {
  contract: HistoryTaskContract<CatchUpRequest, CatchUpReply, unknown>;
  input?: Record<string, unknown>;
}

export interface IndexBuilderDeps {
  profilesDir: string;
  workers: IndexWorkers;
  catalogue: IndexCatalogueDeps;
  /** Catalogue ids of the conversations of the placements most recently active since `since`. */
  recent(profile: string, since: string, limit: number): readonly number[];
  clock: IndexClock;
  /** The daemon run's token, so its first pass checks every source once. */
  recheck: string;
  /** A new sweep number, larger than any before it. */
  sweep(): number;
  catchUp?: IndexSlices;
  /** Sees every slice's reply. For tests. */
  onSlice?(reply: unknown): void;
  /** Told after a catch-up reply set the counts (M9a): the service throttles its event. */
  onProgress?(builder: IndexBuilder): void;
}

type IndexState = (typeof INDEX_STATES)[number];

function stopFor(state: Exclude<IndexState, 'ready'>): IndexStopReason {
  if (state === 'index_full' || state === 'storage_low') return state;
  return 'unavailable';
}

export class IndexBuilder {
  private deadline = 0;
  private timer: unknown = null;
  private loop: Promise<void> | null = null;
  private current: { abort: AbortController; started: boolean } | null = null;
  private closing: IndexStopReason | null = null;
  private ending: Promise<void> | null = null;
  private again = false;
  private passStarted = Number.NEGATIVE_INFINITY;
  /** Whether a slice reached the index this window, so it may be open. */
  private opened = false;
  private known = 0;
  private waiting = 0;
  private parked = 0;
  private stopped: IndexStopReason | null = null;
  /** A demand came while the window was closing: the service opens a new one. */
  reopen = false;

  constructor(
    readonly profile: string,
    private readonly deps: IndexBuilderDeps,
    private readonly onEnded: (builder: IndexBuilder) => void,
    last?: IndexCoverage,
  ) {
    if (last) {
      this.known = last.known;
      this.parked = last.parked;
      this.waiting = Math.max(0, last.known - last.caughtUp - last.parked);
      this.stopped = last.stopped;
    }
  }

  get isEnding(): boolean {
    return this.closing !== null;
  }

  coverage(): IndexCoverage {
    return {
      known: this.known,
      caughtUp: Math.max(0, this.known - this.waiting - this.parked),
      parked: this.parked,
      building: this.loop !== null && this.closing === null,
      stopped: this.loop !== null && this.closing === null ? null : this.stopped,
    };
  }

  /**
   * Opens the window or moves its end, and starts a pass when none ran lately.
   * With `now` (a search that reset a source, M9a) a pass starts whatever
   * `INDEX_REPASS_MS` says, or runs again after the one running.
   */
  demand(now = false): void {
    if (this.closing !== null) {
      this.reopen = true;
      return;
    }
    const at = this.deps.clock.now();
    this.deadline = at + INDEX_WINDOW_MS;
    if (this.timer === null) this.arm(INDEX_WINDOW_MS);
    const due = now || at - this.passStarted >= INDEX_REPASS_MS;
    if (this.loop) {
      if (due) this.again = true;
      return;
    }
    if (due) this.start();
  }

  /**
   * Ends the window. `window_closed` lets the running slice finish; any other
   * reason cancels it. Resolves once the loop has stopped, the index is closed
   * and the thread given up when it had no other work.
   */
  end(reason: IndexStopReason): Promise<void> {
    if (this.ending) {
      // A stronger reason still cancels a slice the window's own close waits for.
      if (reason !== 'window_closed') this.current?.abort.abort();
      return this.ending;
    }
    this.closing = reason;
    this.clearTimer();
    const current = this.current;
    if (current && (reason !== 'window_closed' || !current.started)) current.abort.abort();
    this.ending = this.finish(reason);
    return this.ending;
  }

  /** Resolves when no pass runs and no close is pending. For tests and `settled`. */
  async settled(): Promise<void> {
    for (;;) {
      const wait = this.ending ?? this.loop;
      if (!wait) return;
      await wait;
      if (wait === this.ending) return;
    }
  }

  /** Whether a pass runs or the window is closing. */
  get busy(): boolean {
    return this.loop !== null || this.closing !== null;
  }

  private arm(ms: number): void {
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = null;
      const left = this.deadline - this.deps.clock.now();
      if (left > 0) this.arm(left);
      else void this.end('window_closed');
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.deps.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private start(): void {
    const run = async () => {
      do {
        this.again = false;
        this.passStarted = this.deps.clock.now();
        const stopped = await this.pass();
        if (stopped !== null) this.stopped = stopped;
      } while (this.again && this.closing === null);
    };
    this.loop = run()
      .catch(() => {
        if (this.closing === null) this.stopped = 'unavailable';
      })
      .finally(() => {
        this.loop = null;
      });
  }

  private async finish(reason: IndexStopReason): Promise<void> {
    const cut = this.loop !== null;
    try {
      await this.loop;
      if (cut && !(reason === 'window_closed' && this.stopped === 'caught_up')) {
        this.stopped = reason;
      }
      // The window's own close closes the index through its task when the
      // thread has nothing else queued; a busy thread closes it as it ends.
      if (reason === 'window_closed' && this.opened && this.deps.workers.idle(this.profile)) {
        await this.deps.workers.run(this.profile, indexCloseContract, {}).catch(() => undefined);
      }
      await this.deps.workers.release(this.profile).catch(() => undefined);
    } finally {
      this.onEnded(this);
    }
  }

  /** One request to the worker. Null when the window is closing or the request failed. */
  private async slice<I, O, P>(
    contract: HistoryTaskContract<I, O, P>,
    input: I,
  ): Promise<O | null> {
    if (this.closing !== null) return null;
    const current = { abort: new AbortController(), started: false };
    this.current = current;
    try {
      const reply = await this.deps.workers.run(this.profile, contract, input, {
        signal: current.abort.signal,
        onStart: () => {
          current.started = true;
        },
      });
      this.opened = true;
      try {
        this.deps.onSlice?.(reply);
      } catch {
        // An observer's failure is its own.
      }
      return reply;
    } catch (error) {
      if (this.closing !== null) return null;
      throw error;
    } finally {
      if (this.current === current) this.current = null;
    }
  }

  private async catchUp(request: { chat?: number }): Promise<CatchUpReply | null> {
    const task = this.deps.catchUp;
    const input = {
      profilesDir: this.deps.profilesDir,
      profile: this.profile,
      source: null,
      ...request,
      ...(task?.input ?? {}),
    } as CatchUpRequest;
    const reply = await this.slice(task?.contract ?? indexCatchUpContract, input);
    if (reply && reply.state === 'ready') {
      this.known = reply.known;
      this.waiting = reply.waiting;
      this.parked = reply.parked;
      try {
        this.deps.onProgress?.(this);
      } catch {
        // A listener's failure is its own.
      }
    }
    return reply;
  }

  /** One pass. The reason it stopped, or null when the window cut it. */
  private async pass(): Promise<IndexStopReason | null> {
    const { profilesDir, catalogue, clock } = this.deps;
    const profile = this.profile;
    const base = { profilesDir, profile };
    const open = await this.slice(indexOpenContract, base);
    if (!open) return null;
    if (open.state !== 'ready') return stopFor(open.state);

    // The catalogue's chat sources, read here a page at a time.
    const accounts = indexAccounts(catalogue, profile);
    const sweep = this.deps.sweep();
    for (let after = 0; ;) {
      if (this.closing !== null) return null;
      const page = chatSourcePage(catalogue, profile, after);
      const last = page.next === null;
      if (page.sources.length > 0 || last) {
        const reply = await this.slice(indexChatSourcesContract, {
          ...base,
          sweep,
          accounts,
          sources: page.sources,
          last,
          recheck: this.deps.recheck,
        });
        if (!reply) return null;
        if (reply.state !== 'ready') return stopFor(reply.state);
      }
      if (last) break;
      after = page.next!;
    }

    // The recent placements' transcripts first: the catalogue may lag behind them.
    const since = new Date(clock.now() - INDEX_RECENT_MS).toISOString();
    const recent = this.deps.recent(profile, since, INDEX_RECENT_PLACEMENTS);
    for (const chat of recent.slice(0, INDEX_RECENT_PLACEMENTS)) {
      for (;;) {
        const reply = await this.catchUp({ chat });
        if (!reply) return null;
        if (reply.state !== 'ready') return stopFor(reply.state);
        if (!reply.more) break;
      }
    }

    for (let after: string | null = null; ;) {
      const reply: z.infer<typeof indexArchiveSourcesContract.output> | null = await this.slice(
        indexArchiveSourcesContract,
        {
          ...base,
          now: Math.max(0, Math.floor(clock.now())),
          after,
        },
      );
      if (!reply) return null;
      if (reply.state !== 'ready') return stopFor(reply.state);
      if (reply.next === null) break;
      after = reply.next;
    }

    for (;;) {
      const reply = await this.catchUp({});
      if (!reply) return null;
      if (reply.state !== 'ready') return stopFor(reply.state);
      if (reply.outcome === 'none') return 'caught_up';
    }
  }
}

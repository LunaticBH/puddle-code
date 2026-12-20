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
import type { IndexAccount } from '../worker/tasks/index-contracts.js';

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

/**
 * An agent's demand (M12b, F1) starts a pass when no pass runs or waits and the
 * last one began at least this long ago. So a window only agents keep open is
 * at most about a minute stale, and agents cause at most one pass a minute.
 */
export const AGENT_REPASS_MS = 60_000;

/**
 * Priorities (M9b) one window holds waiting at once. The resolver's own
 * admission keeps far fewer: this only bounds a caller that has none.
 */
export const INDEX_PRIORITY_WAITING = 8;

/**
 * What a priority came to. `caught_up`: the source was read to its end.
 * `not_a_source`: the source rules or the catch-up refused it. `not_done`: no
 * window, the window ended, a full index or low storage, its time ran out or
 * its caller went away: it may pass shortly. `unavailable`: the catch-up met
 * a passing fault, a missing transcript or nothing to do, and trying again at
 * once will not help.
 */
export type PriorityWord = 'caught_up' | 'not_a_source' | 'not_done' | 'unavailable';

interface Priority {
  chat: number;
  settled: boolean;
  settle(word: PriorityWord): void;
}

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
  /**
   * Whether a pass runs. A priority's small loop (M9b) holds `loop` but is not
   * a build: coverage stays as the last pass reported it.
   */
  private passing = false;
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
  /** Priorities waiting to be served, oldest first (M9b). */
  private readonly priorities: Priority[] = [];
  /** Told once when the pass running or asked for ends, or the window closes (F1). */
  private readonly passEnds = new Set<() => void>();
  /** The priority being served, so a window's end can answer it. */
  private serving: Priority | null = null;
  /**
   * The running pass's sweep and accounts, from the moment it takes them until
   * the reply of its last chat source page settled. A priority's source page
   * inside that span uses them: a fresher sweep would get the source marked
   * gone by that last page, and fresher accounts would flip the recorded ones.
   */
  private passScope: { sweep: number; accounts: IndexAccount[] } | null = null;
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
      building: this.passing && this.closing === null,
      stopped: this.passing && this.closing === null ? null : this.stopped,
    };
  }

  /**
   * Opens the window or moves its end, and starts a pass when none ran lately.
   * With `now` (a search that reset a source, M9a) a pass starts whatever
   * `INDEX_REPASS_MS` says, or runs again after the one running. With `repass`
   * false (an agent's demand, M12b, F1) a pass starts only when none runs or
   * waits and the last began at least `AGENT_REPASS_MS` ago, so a new window's
   * first agent demand starts one and an agent never queues a pass behind
   * another.
   */
  demand(now = false, repass = true): void {
    if (this.closing !== null) {
      this.reopen = true;
      return;
    }
    const at = this.deps.clock.now();
    this.deadline = at + INDEX_WINDOW_MS;
    if (this.timer === null) this.arm(INDEX_WINDOW_MS);
    const due =
      now ||
      (repass
        ? at - this.passStarted >= INDEX_REPASS_MS
        : !this.passing && !this.again && at - this.passStarted >= AGENT_REPASS_MS);
    if (due) this.kick(true);
  }

  /**
   * Catches the chat source of catalogue conversation `chat` up ahead of the
   * rest (M9b). Within a pass it is served before the pass's next slice, at
   * most one before each, so the pass still moves. With no pass running it
   * runs as a small loop of its own. Resolves within `timeoutMs` or the
   * signal's abort, leaving no timer, listener or entry. Never throws.
   */
  prioritise(chat: number, timeoutMs: number, signal?: AbortSignal): Promise<PriorityWord> {
    if (
      this.closing !== null ||
      signal?.aborted === true ||
      this.priorities.length >= INDEX_PRIORITY_WAITING
    )
      return Promise.resolve('not_done');
    return new Promise<PriorityWord>((resolve) => {
      const timer = this.deps.clock.setTimeout(() => entry.settle('not_done'), timeoutMs);
      const abort = () => entry.settle('not_done');
      const entry: Priority = {
        chat,
        settled: false,
        settle: (word) => {
          if (entry.settled) return;
          entry.settled = true;
          this.deps.clock.clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          const at = this.priorities.indexOf(entry);
          if (at >= 0) this.priorities.splice(at, 1);
          resolve(word);
        },
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.priorities.push(entry);
      this.kick(false);
    });
  }

  /**
   * Calls `listener` once, when the pass that runs now, or the one asked for and
   * not yet started, has ended, or when the window starts to close. Null, with
   * nothing kept, when no pass runs or waits or the window is closing. The
   * function returned removes the listener and may be called more than once.
   */
  onPassEnd(listener: () => void): (() => void) | null {
    if (this.closing !== null || (!this.passing && !this.again)) return null;
    // A wrapper of its own, so the same listener added twice is held twice.
    const held = () => listener();
    this.passEnds.add(held);
    return () => {
      this.passEnds.delete(held);
    };
  }

  /** Listeners held. Counts only, for tests. */
  get passEndsHeld(): number {
    return this.passEnds.size;
  }

  /** Priorities waiting or being served. Counts only, for tests. */
  get prioritiesHeld(): number {
    return this.priorities.length + (this.serving && !this.serving.settled ? 1 : 0);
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
    this.endPasses();
    this.clearTimer();
    // No priority is served while the window closes: every one is answered now.
    for (const waiting of [...this.priorities]) waiting.settle('not_done');
    this.serving?.settle('not_done');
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

  /** Tells and forgets every pass-end listener. One that throws is its own failure. */
  private endPasses(): void {
    if (this.passEnds.size === 0) return;
    const listeners = [...this.passEnds];
    this.passEnds.clear();
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // A listener's failure is its own.
      }
    }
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

  /**
   * Runs the window's loop, or asks the running one for another pass. The loop
   * runs passes while one is asked for, then serves the priorities a pass left
   * waiting, one small loop each. A small loop touches neither `passStarted`
   * nor `stopped`, and a pass a demand asked for meanwhile runs after it.
   */
  private kick(pass: boolean): void {
    if (pass) this.again = true;
    if (this.loop || this.closing !== null) return;
    if (!this.again && this.priorities.length === 0) return;
    this.loop = this.drive().finally(() => {
      this.loop = null;
      // A pass or priority asked for after the loop's last step returned, but
      // before this ran, found the loop still held and started nothing (F1
      // review). Without this it would wait for the next owner demand, and an
      // agent's demand never starts a pass while one is asked for.
      this.kick(false);
    });
  }

  private async drive(): Promise<void> {
    while (this.closing === null) {
      if (this.again) {
        this.again = false;
        this.passStarted = this.deps.clock.now();
        this.passing = true;
        try {
          const stopped = await this.pass();
          if (stopped !== null) this.stopped = stopped;
        } catch {
          if (this.closing === null) this.stopped = 'unavailable';
          // A failed pass is not run again on its own: the next demand starts one.
          this.again = false;
        } finally {
          this.passing = false;
          this.endPasses();
        }
        continue;
      }
      const next = this.priorities.shift();
      if (!next) return;
      await this.servePriority(next, true);
    }
  }

  private async finish(reason: IndexStopReason): Promise<void> {
    // Only a pass is cut: a priority's small loop leaves the last stop reason.
    const cut = this.passing;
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

  /**
   * One request to the worker. Null when the window is closing or the request
   * failed. A pass's slice first serves at most one waiting priority (M9b), so
   * a priority goes ahead of the pass's next slice and the pass still gets one
   * between two. A priority's own slices (`own`) never serve another.
   */
  private async slice<I, O, P>(
    contract: HistoryTaskContract<I, O, P>,
    input: I,
    own = false,
  ): Promise<O | null> {
    if (!own && this.closing === null) {
      const next = this.priorities.shift();
      if (next) await this.servePriority(next, false);
    }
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

  private async catchUp(request: { chat?: number }, own = false): Promise<CatchUpReply | null> {
    const task = this.deps.catchUp;
    const input = {
      profilesDir: this.deps.profilesDir,
      profile: this.profile,
      source: null,
      ...request,
      ...(task?.input ?? {}),
    } as CatchUpRequest;
    const reply = await this.slice(task?.contract ?? indexCatchUpContract, input, own);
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

  /**
   * Serves one priority to its end, its time or its caller's abort: one chat
   * source page naming that conversation alone, under the source rules, sent
   * with `last: false` and no `recheck`, then catch-ups of that chat. `open`
   * first sends an open slice, for a small loop outside a pass. After the entry
   * settled (its time, an abort, the window's end) nothing more is sent for it:
   * the slice in flight finishes. Never throws.
   */
  private async servePriority(entry: Priority, open: boolean): Promise<void> {
    if (entry.settled) return;
    this.serving = entry;
    try {
      entry.settle(await this.runPriority(entry, open));
    } catch {
      entry.settle('not_done');
    } finally {
      if (this.serving === entry) this.serving = null;
    }
  }

  private async runPriority(entry: Priority, open: boolean): Promise<PriorityWord> {
    const { profilesDir, catalogue } = this.deps;
    const profile = this.profile;
    const base = { profilesDir, profile };
    // On the daemon's thread, from the catalogue alone: the source rules apply.
    const page = chatSourcePage(catalogue, profile, entry.chat - 1, 1);
    if (page.sources.length !== 1 || page.sources[0]!.id !== entry.chat) return 'not_a_source';
    const live = () => !entry.settled && this.closing === null;
    if (open) {
      const opened = await this.slice(indexOpenContract, base, true);
      if (!opened || opened.state !== 'ready') return 'not_done';
    }
    if (!live()) return 'not_done';
    const scope = this.passScope ?? {
      sweep: this.deps.sweep(),
      accounts: indexAccounts(catalogue, profile),
    };
    const recorded = await this.slice(
      indexChatSourcesContract,
      { ...base, sweep: scope.sweep, accounts: scope.accounts, sources: page.sources, last: false },
      true,
    );
    if (!recorded || recorded.state !== 'ready') return 'not_done';
    for (;;) {
      if (!live()) return 'not_done';
      const reply = await this.catchUp({ chat: entry.chat }, true);
      if (!reply || reply.state !== 'ready') return 'not_done';
      if (reply.outcome === 'indexed' || reply.outcome === 'reset') {
        if (!reply.more) return 'caught_up';
        continue;
      }
      if (reply.outcome === 'refused') return 'not_a_source';
      // Deferred, missing, removed or nothing to do: stop at the first, so a
      // resolve never drives a source towards being set aside.
      return 'unavailable';
    }
  }

  /** One pass. The reason it stopped, or null when the window cut it. */
  private async pass(): Promise<IndexStopReason | null> {
    const { profilesDir, catalogue, clock } = this.deps;
    const profile = this.profile;
    const base = { profilesDir, profile };
    const open = await this.slice(indexOpenContract, base);
    if (!open) return null;
    if (open.state !== 'ready') return stopFor(open.state);

    // The catalogue's chat sources, read here a page at a time. A priority
    // served meanwhile uses this sweep and these accounts (`passScope`).
    const accounts = indexAccounts(catalogue, profile);
    const sweep = this.deps.sweep();
    this.passScope = { sweep, accounts };
    try {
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
    } finally {
      this.passScope = null;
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

import type {
  TranscriptEntry,
  TranscriptEvent,
  TranscriptPageResponse,
  TranscriptTail,
} from '@puddle/shared';

/**
 * The chat's copy of one session's transcript (chat-mode C8, roadmap 3.7): a
 * contiguous window of entries, oldest first, read from the transcript route
 * in pages. Framework-free, so it is tested without a DOM. React reads it
 * through `useSyncExternalStore` (`queries.ts`).
 *
 * - The first load and every reload take the newest page, unless the first
 *   load restores a saved line (C15): the page after its cursor, then the
 *   page before it. A hint during a restore is applied to the restored
 *   window, and a busy host or a pending page keeps the saved line for the
 *   next attempt.
 * - A hint (until C11, a status or activity change on the existing status
 *   stream) pulls `after=<newer>`. Pages that do not reach the end are
 *   followed by a bounded number of further pulls.
 * - A stale cursor (409), a cursor from another conversation (400
 *   `transcript_cursor_invalid`), a page asking for `rebranch` and a page from
 *   another agent session ref all reload the newest page. Nothing else ever
 *   replaces what is shown. A reload refused as unavailable keeps a shown
 *   conversation and says so. Only an empty window turns `unavailable`.
 * - Entries never reorder: pages add at the ends only, and an entry whose id
 *   is already shown is not added again.
 * - The window keeps at most `maxEntries`. Trimming drops whole lines from the
 *   side away from the reader: the oldest while reading the newest, the
 *   newest while reading older entries. The cursor at the trimmed edge comes
 *   from the first entry dropped or kept, so the trimmed part can be read
 *   again. `showNewer` moves the reader back to the newest side and reads on
 *   towards the end.
 * - One request runs at a time. A hint during a pull marks the newer side
 *   dirty, so one more pull follows and no change is lost.
 * - A pending newest page and a busy host (503) are asked again after a
 *   growing delay, a bounded number of times. Then the store waits for the
 *   next hint. Nothing polls forever.
 * - Errors become fixed wording. Server messages are never shown.
 * - A reveal (memory and history M10a) opens the window at one entry,
 *   whatever the store holds: see `revealAt`.
 */

export const CHAT_WINDOW_LIMITS = Object.freeze({
  /** Entries asked for per page. */
  pageLimit: 100,
  /** Entries kept in the window: six pages of 100. */
  maxEntries: 600,
  /** Placement events kept. */
  maxEvents: 200,
  /** Further `after` pulls one hint may make while pages do not reach the end. */
  continuations: 8,
  /** Delays before asking again for a pending page or after a busy host. */
  retryDelaysMs: Object.freeze([1000, 2000, 4000, 8000, 16000]),
  /** Newer record versions remembered across pages, as on a page. */
  newerVersions: 8,
});

export const CHAT_STORE_MESSAGES = Object.freeze({
  unsupported: 'This conversation cannot be shown as a chat. The terminal holds all of it.',
  unavailable: 'The conversation cannot be read yet. The terminal holds all of it.',
  loadFailed: 'The conversation could not be loaded. The terminal holds all of it.',
  newerFailed: 'Newer messages could not be loaded yet.',
  olderFailed: 'Earlier messages could not be loaded.',
  busy: 'The host is busy. Trying again shortly.',
});

export interface ChatPageQuery {
  before?: string;
  after?: string;
  limit: number;
}

export interface ChatStoreOptions {
  fetchPage: (query: ChatPageQuery, signal: AbortSignal) => Promise<TranscriptPageResponse>;
  pageLimit?: number;
  maxEntries?: number;
  /** Runs `run` after `ms`. Returns a cancel function. Injected by tests. */
  schedule?: (run: () => void, ms: number) => () => void;
}

/**
 * `loading` before the first page, `pending` while the newest page cannot be
 * built yet (the history is loading, not empty), `unavailable` when the route
 * refuses this session, `error` when the first load failed.
 */
export type ChatStoreStatus = 'idle' | 'loading' | 'ready' | 'pending' | 'unavailable' | 'error';
/** Which side of the window the reader is at, for trimming. */
export type ChatReading = 'newest' | 'older';

/**
 * How a reveal (M10a) ended. `pending` until it settles. `shown` with the
 * window around its entry, `changed` for a stale or refused cursor, `busy`
 * for a busy host or a pending page, `failed` for anything else, and
 * `cancelled` when the owner asked for the newest page while it was pending.
 */
export type ChatRevealOutcome = 'pending' | 'shown' | 'changed' | 'busy' | 'failed' | 'cancelled';

export interface ChatRevealState {
  /** Counted per store, from 1. */
  id: number;
  outcome: ChatRevealOutcome;
  /** The id of the first entry of the page after the cursor, once shown. */
  entry: string | null;
}

export interface ChatStoreSnapshot {
  status: ChatStoreStatus;
  /** Fixed wording for the last failure, or null. */
  error: string | null;
  ref: string | null;
  entries: readonly TranscriptEntry[];
  /** Placement events seen on the pages, by time, without duplicates. */
  events: readonly TranscriptEvent[];
  /** Cursor for older entries, null at the start of the conversation. */
  older: string | null;
  /** Cursor for newer entries. */
  newer: string | null;
  /** Whether the window reaches the end of the transcript. */
  atEnd: boolean;
  /** The newest tail any page carried. */
  tail: TranscriptTail | null;
  checkedVersion: string | null;
  newerVersions: readonly string[];
  /**
   * Hidden records counted on the loaded pages that still have a shown entry.
   * Reading a trimmed part again does not count it twice.
   */
  hidden: number;
  hiddenTypes: Readonly<Record<string, number>>;
  conflictCopies: readonly string[];
  conflictCopiesTruncated: boolean;
  loadingOlder: boolean;
  reading: ChatReading;
  /**
   * How many times the newest page replaced the window (0 before the first).
   * A pull that extends the window keeps it, so a change means "a new window".
   */
  generation: number;
  /** The last reveal, kept until the next one replaces it (M10a). */
  reveal: ChatRevealState | null;
}

type Operation = 'reveal' | 'newest' | 'newer' | 'older';
/** How a restore ended: its window is set, the newest page loads instead, or neither for now. */
type RestoreOutcome = 'restored' | 'fallback' | 'stopped';
/** One page's hidden counts and how many shown entries came from it. */
interface PageCount {
  owned: number;
  hidden: number;
  types: Record<string, number>;
}
type Failure = 'stale' | 'unsupported' | 'unavailable' | 'busy' | 'aborted' | 'other';

export const EMPTY_CHAT_SNAPSHOT: ChatStoreSnapshot = Object.freeze({
  status: 'idle',
  error: null,
  ref: null,
  entries: [],
  events: [],
  older: null,
  newer: null,
  atEnd: false,
  tail: null,
  checkedVersion: null,
  newerVersions: [],
  hidden: 0,
  hiddenTypes: {},
  conflictCopies: [],
  conflictCopiesTruncated: false,
  loadingOlder: false,
  reading: 'newest',
  generation: 0,
  reveal: null,
}) as ChatStoreSnapshot;

/** Classifies a failed request by the daemon's status and code only. */
function failureOf(error: unknown): Failure {
  if (error instanceof Error && error.name === 'AbortError') return 'aborted';
  const { status, code } = (typeof error === 'object' && error !== null ? error : {}) as {
    status?: unknown;
    code?: unknown;
  };
  if (status === 409 && code === 'transcript_cursor_stale') return 'stale';
  if (status === 400 && code === 'transcript_cursor_invalid') return 'stale';
  if (status === 404) return code === 'transcript_unsupported' ? 'unsupported' : 'unavailable';
  if (status === 503) return 'busy';
  return 'other';
}

const defaultSchedule = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export class ChatStore {
  private readonly fetchPage: ChatStoreOptions['fetchPage'];
  private readonly pageLimit: number;
  private readonly maxEntries: number;
  private readonly schedule: NonNullable<ChatStoreOptions['schedule']>;

  private snapshot: ChatStoreSnapshot = EMPTY_CHAT_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private readonly wants: Record<Operation, boolean> = {
    reveal: false,
    newest: false,
    newer: false,
    older: false,
  };
  private running: Operation | null = null;
  private controller: AbortController | null = null;
  private idleWaiters: Array<() => void> = [];
  private retries = 0;
  private cancelRetry: (() => void) | null = null;
  private disposed = false;
  /** The last refusal said this session's kind has no transcript at all. */
  private unsupported = false;
  /** Hidden counts per loaded page, and the page each shown entry came from. */
  private readonly counts = new Set<PageCount>();
  private readonly countOwners = new Map<string, PageCount>();
  /**
   * A saved line the next newest load opens at instead (C15). Kept while the
   * host is busy or the page is pending, so a retry or the next hint tries it
   * again. Cleared by a definite answer, a success or an explicit reload.
   */
  private restoreAt: string | null = null;
  /** A restore is in flight. Hints wait for it instead of asking for a reload. */
  private restoring = false;
  /** A hint arrived while restoring. It is applied to the restored window. */
  private hintedWhileRestoring = false;
  /** The cursor of the restore in flight, which `runNewest` took from `restoreAt`. */
  private restoringAt: string | null = null;
  /** The reveal that has not settled (M10a). */
  private revealing: { id: number; cursor: string; fallback: string | null } | null = null;
  private reveals = 0;
  /** A hint or a reset arrived while a reveal was pending: one pull follows it. */
  private hintedWhileRevealing = false;

  constructor(options: ChatStoreOptions) {
    this.fetchPage = options.fetchPage;
    this.pageLimit = options.pageLimit ?? CHAT_WINDOW_LIMITS.pageLimit;
    this.maxEntries = options.maxEntries ?? CHAT_WINDOW_LIMITS.maxEntries;
    this.schedule = options.schedule ?? defaultSchedule;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): ChatStoreSnapshot => this.snapshot;

  /** Loads the newest page unless something was loaded already. */
  ensureLoaded(): Promise<void> {
    if (this.revealing !== null) return this.idle();
    return this.snapshot.status === 'idle' ? this.loadNewest() : this.idle();
  }

  /**
   * Opens the window at a saved line instead of the newest page (C15), unless
   * something was loaded already: the page after `cursor` and the page before
   * it. A cursor that no longer matches the file loads the newest page.
   */
  ensureRestored(cursor: string): Promise<void> {
    if (
      this.disposed ||
      this.revealing !== null ||
      this.snapshot.status !== 'idle' ||
      this.running !== null
    )
      return this.idle();
    this.restoreAt = cursor;
    this.requestNewest(true);
    return this.idle();
  }

  /**
   * Replaces the window with the newest page: the owner's own "Latest" and
   * sending a message. A saved line still waiting to be restored is dropped,
   * and a pending reveal is cancelled.
   */
  loadNewest(): Promise<void> {
    if (this.revealing !== null) {
      const { id } = this.revealing;
      this.revealing = null;
      this.wants.reveal = false;
      this.hintedWhileRevealing = false;
      if (this.running === 'reveal') this.controller?.abort();
      this.update({ reveal: { id, outcome: 'cancelled', entry: null } });
    }
    return this.newest();
  }

  /**
   * A transcript reset: the file was rewritten, so the newest page loads. Not
   * the owner's, so a pending reveal goes on, and the reset waits for it as a
   * hint does. A rewritten transcript then settles the reveal on its own pages.
   */
  reset(): Promise<void> {
    if (this.revealing !== null) {
      this.hintedWhileRevealing = true;
      return this.idle();
    }
    return this.newest();
  }

  /**
   * Opens the window at `cursor` whatever the store holds (M10a): the page
   * after it and the page before it, as a restore does. It publishes
   * `pending` at once with the old window in place, aborts whatever runs,
   * and nothing automatic replaces it until it settles. A failure keeps a
   * held window. A store with no window then opens at `fallback` (or the
   * cursor of a restore it replaced) through the restore path, else at the
   * newest page. It never schedules a retry. Returns the reveal's id.
   */
  revealAt(cursor: string, options?: { fallback?: string | null }): number {
    const id = ++this.reveals;
    if (this.disposed) return id;
    const fallback =
      options?.fallback ?? this.revealing?.fallback ?? this.restoringAt ?? this.restoreAt ?? null;
    this.restoreAt = null;
    this.revealing = { id, cursor, fallback };
    this.update({
      reveal: { id, outcome: 'pending', entry: null },
      ...(this.snapshot.status === 'idle' ? { status: 'loading' as const } : {}),
    });
    this.retries = 0;
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.wants.newest = this.wants.newer = this.wants.older = false;
    this.wants.reveal = true;
    this.controller?.abort();
    this.kick();
    return id;
  }

  /** A hint that the transcript may have grown. */
  pullNewer(): Promise<void> {
    const { status, newer, reading, atEnd } = this.snapshot;
    // A refusal of this session's kind does not change with a hint. A missing
    // file (a session before its first message) does, so that is asked again.
    if (this.disposed || (status === 'unavailable' && this.unsupported)) return this.idle();
    // Nothing replaces a reveal that has started. It pulls once when it settles.
    if (this.revealing !== null) {
      this.hintedWhileRevealing = true;
      return this.idle();
    }
    // A reload now would throw the restored window away. The hint is applied
    // to that window once it is set (C15 review).
    if (this.restoring) {
      this.hintedWhileRestoring = true;
      return this.idle();
    }
    if (status !== 'ready' || newer === null) this.requestNewest(true);
    // Reading older entries with the newest side trimmed: nothing to extend.
    else if (reading === 'older' && !atEnd) return this.idle();
    else {
      this.wants.newer = true;
      this.kick();
    }
    return this.idle();
  }

  /** Reads the page before the window. */
  loadOlder(): Promise<void> {
    if (
      this.disposed ||
      this.revealing !== null ||
      this.snapshot.status !== 'ready' ||
      this.snapshot.older === null
    )
      return this.idle();
    this.update({ reading: 'older' });
    this.wants.older = true;
    this.kick();
    return this.idle();
  }

  /**
   * The "Show newer messages" action: moves the reader back to the newest side
   * and reads on towards the end, trimming the oldest side from then on.
   */
  showNewer(): Promise<void> {
    if (this.disposed || this.revealing !== null || this.snapshot.status !== 'ready')
      return this.idle();
    this.setReading('newest');
    return this.pullNewer();
  }

  setReading(reading: ChatReading): void {
    if (this.snapshot.reading !== reading) this.update({ reading });
  }

  /** Resolves once no request is running or waiting. */
  idle(): Promise<void> {
    if (this.running === null && !this.anyWanted()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  dispose(): void {
    this.disposed = true;
    this.revealing = null;
    this.controller?.abort();
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.wants.reveal = this.wants.newest = this.wants.newer = this.wants.older = false;
    this.listeners.clear();
    this.settleIdle();
  }

  // ---------------------------------------------------------------------------

  private anyWanted(): boolean {
    return this.wants.reveal || this.wants.newest || this.wants.newer || this.wants.older;
  }

  private newest(): Promise<void> {
    this.restoreAt = null;
    this.requestNewest(true);
    return this.idle();
  }

  private requestNewest(resetRetries: boolean): void {
    if (this.disposed) return;
    if (resetRetries) {
      this.retries = 0;
      this.cancelRetry?.();
      this.cancelRetry = null;
    }
    // A pending reveal runs first: the newest page waits for it, and a
    // failed reveal on an empty store asks for this itself.
    if (this.revealing !== null) return;
    this.wants.newest = true;
    this.wants.newer = this.wants.older = false;
    // A reload supersedes a pull or an older page in flight.
    if (this.running === 'newer' || this.running === 'older') this.controller?.abort();
    this.kick();
  }

  private kick(): void {
    if (this.running !== null || this.disposed) return;
    const next: Operation | null = this.wants.reveal
      ? 'reveal'
      : this.wants.newest
        ? 'newest'
        : this.wants.newer
          ? 'newer'
          : this.wants.older
            ? 'older'
            : null;
    if (next === null) {
      this.settleIdle();
      return;
    }
    this.wants[next] = false;
    this.running = next;
    const controller = new AbortController();
    this.controller = controller;
    void this.run(next, controller.signal).finally(() => {
      this.running = null;
      if (this.controller === controller) this.controller = null;
      this.kick();
    });
  }

  private settleIdle(): void {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private async run(operation: Operation, signal: AbortSignal): Promise<void> {
    if (operation === 'reveal') return this.runReveal(signal);
    if (operation === 'newest') return this.runNewest(signal);
    if (operation === 'newer') return this.runNewer(signal);
    return this.runOlder(signal);
  }

  private async runNewest(signal: AbortSignal): Promise<void> {
    if (this.snapshot.status === 'idle') this.update({ status: 'loading' });
    const restoreAt = this.restoreAt;
    this.restoreAt = null;
    if (restoreAt !== null) {
      this.restoring = true;
      this.restoringAt = restoreAt;
      this.hintedWhileRestoring = false;
      let outcome: RestoreOutcome;
      try {
        outcome = await this.runRestore(restoreAt, signal);
      } finally {
        this.restoring = false;
        this.restoringAt = null;
      }
      const hinted = this.hintedWhileRestoring;
      this.hintedWhileRestoring = false;
      if (outcome !== 'fallback') {
        // A restored window at the end pulls newer, one in the middle ignores
        // the hint, and one still waiting asks again now.
        if (hinted) void this.pullNewer();
        return;
      }
    }
    if (signal.aborted || this.disposed) return;
    let page: TranscriptPageResponse;
    try {
      page = await this.fetchPage({ limit: this.pageLimit }, signal);
    } catch (error) {
      if (signal.aborted || this.disposed) return;
      const failure = failureOf(error);
      if (failure === 'aborted') return;
      const shown = this.snapshot.entries.length > 0;
      // A file that cannot be read for now leaves a shown conversation in
      // place. The next hint asks again.
      if (failure === 'unavailable' && shown) {
        this.update({ status: 'ready', error: CHAT_STORE_MESSAGES.unavailable });
        return;
      }
      if (failure === 'unsupported' || failure === 'unavailable') {
        this.unsupported = failure === 'unsupported';
        this.resetCounts([]);
        this.snapshot = {
          ...EMPTY_CHAT_SNAPSHOT,
          reading: this.snapshot.reading,
          generation: this.snapshot.generation,
          reveal: this.snapshot.reveal,
        };
        this.update({
          status: 'unavailable',
          error: CHAT_STORE_MESSAGES[failure === 'unsupported' ? 'unsupported' : 'unavailable'],
        });
        return;
      }
      this.update({
        status: shown ? 'ready' : 'error',
        error: failure === 'busy' ? CHAT_STORE_MESSAGES.busy : CHAT_STORE_MESSAGES.loadFailed,
      });
      if (failure === 'busy') this.retryLater('newest');
      return;
    }
    if (signal.aborted || this.disposed) return;
    this.unsupported = false;
    if (page.pending) {
      // The history is still loading, not empty: keep what is shown.
      this.update({ status: this.snapshot.entries.length > 0 ? 'ready' : 'pending', error: null });
      this.retryLater('newest');
      return;
    }
    this.retries = 0;
    const entries = uniqueEntries(page.entries, new Set());
    this.resetCounts(entries, page);
    this.snapshot = {
      ...EMPTY_CHAT_SNAPSHOT,
      status: 'ready',
      ref: page.agent_session_ref,
      entries,
      events: sortEvents(page.events),
      older: page.older,
      newer: page.newer,
      atEnd: true,
      tail: page.tail,
      checkedVersion: page.checked_version,
      newerVersions: page.newer_versions.slice(0, CHAT_WINDOW_LIMITS.newerVersions),
      ...this.hiddenTotals(),
      conflictCopies: page.conflict_copies,
      conflictCopiesTruncated: page.conflict_copies_truncated,
      reading: 'newest',
      generation: this.snapshot.generation + 1,
      reveal: this.snapshot.reveal,
    };
    this.emit();
  }

  /**
   * The restored window (C15): the page from `cursor` on, then the page
   * before it. `fallback` when the newest page should load instead: the
   * cursor no longer matches the file, the pages disagree on the
   * conversation, or there is nothing to show. `restored` when the window was
   * set. `stopped` when the load was aborted, or when the host was busy or the
   * page pending: the saved line is then kept and asked again after a delay,
   * and once the delays run out on the next hint.
   */
  private async runRestore(cursor: string, signal: AbortSignal): Promise<RestoreOutcome> {
    let after: TranscriptPageResponse;
    try {
      after = await this.fetchPage({ after: cursor, limit: this.pageLimit }, signal);
    } catch (error) {
      if (signal.aborted || this.disposed) return 'stopped';
      const failure = failureOf(error);
      if (failure === 'aborted') return 'stopped';
      // Only a busy host is asked again. Any other failure could repeat for
      // this cursor forever, so the newest page loads instead.
      if (failure === 'busy') return this.waitToRestore(cursor, 'busy');
      return 'fallback';
    }
    if (signal.aborted || this.disposed) return 'stopped';
    if (after.pending) return this.waitToRestore(cursor, 'pending');
    if (after.rebranch) return 'fallback';
    let before: TranscriptPageResponse | null = null;
    try {
      before = await this.fetchPage({ before: cursor, limit: this.pageLimit }, signal);
    } catch (error) {
      if (signal.aborted || this.disposed) return 'stopped';
      const failure = failureOf(error);
      if (failure === 'aborted') return 'stopped';
      // Earlier lines that cannot be read for now leave the saved part shown,
      // with "Show earlier messages" to try again.
      if (failure !== 'other' && failure !== 'busy') return 'fallback';
    }
    if (signal.aborted || this.disposed) return 'stopped';
    if (before && before.agent_session_ref !== after.agent_session_ref) return 'fallback';
    const olderEntries = before ? uniqueEntries(before.entries, new Set()) : [];
    const newerEntries = uniqueEntries(after.entries, new Set(olderEntries.map((e) => e.id)));
    if (olderEntries.length + newerEntries.length === 0) return 'fallback';
    this.retries = 0;
    this.unsupported = false;
    this.resetCounts([]);
    if (before) this.countPage(before, olderEntries, undefined);
    this.countPage(after, newerEntries, olderEntries.at(-1));
    const atEnd = after.tail !== null;
    const next: ChatStoreSnapshot = {
      ...EMPTY_CHAT_SNAPSHOT,
      status: 'ready',
      error: before ? null : CHAT_STORE_MESSAGES.olderFailed,
      ref: after.agent_session_ref,
      entries: [...olderEntries, ...newerEntries],
      events: sortEvents([...(before?.events ?? []), ...after.events]),
      older: before ? before.older : cursor,
      newer: after.newer,
      atEnd,
      tail: after.tail,
      checkedVersion: after.checked_version ?? before?.checked_version ?? null,
      newerVersions: [
        ...new Set([...(before?.newer_versions ?? []), ...after.newer_versions]),
      ].slice(0, CHAT_WINDOW_LIMITS.newerVersions),
      // Restored in the middle, the newest side is not shown: later replies
      // wait for "Show newer messages" instead of trimming the reader's part.
      reading: atEnd ? 'newest' : 'older',
      generation: this.snapshot.generation + 1,
      reveal: this.snapshot.reveal,
    };
    this.snapshot = { ...next, events: eventsInWindow(next), ...this.hiddenTotals() };
    this.emit();
    return 'restored';
  }

  /**
   * The pending reveal (M10a): the page after its cursor and the page before
   * it, as a restore reads them. The window and `shown` go out in one
   * snapshot. When the two pages hold more than the window, whole lines go
   * from the before side first, so the entry stays.
   */
  private async runReveal(signal: AbortSignal): Promise<void> {
    const reveal = this.revealing;
    if (reveal === null) return;
    const { cursor } = reveal;
    let after: TranscriptPageResponse;
    try {
      after = await this.fetchPage({ after: cursor, limit: this.pageLimit }, signal);
    } catch (error) {
      if (signal.aborted || this.disposed) return;
      const failure = failureOf(error);
      if (failure === 'aborted') return;
      this.revealFailed(
        reveal,
        failure === 'stale' ? 'changed' : failure === 'busy' ? 'busy' : 'failed',
      );
      return;
    }
    if (signal.aborted || this.disposed) return;
    if (after.pending) return this.revealFailed(reveal, 'busy');
    if (after.rebranch || after.entries.length === 0) return this.revealFailed(reveal, 'failed');
    let before: TranscriptPageResponse | null = null;
    try {
      before = await this.fetchPage({ before: cursor, limit: this.pageLimit }, signal);
    } catch (error) {
      if (signal.aborted || this.disposed) return;
      const failure = failureOf(error);
      if (failure === 'aborted') return;
      // Earlier lines that cannot be read for now leave the revealed part
      // shown, with "Show earlier messages" to try again.
      if (failure === 'stale') return this.revealFailed(reveal, 'changed');
      if (failure !== 'other' && failure !== 'busy') return this.revealFailed(reveal, 'failed');
    }
    if (signal.aborted || this.disposed) return;
    if (before && before.agent_session_ref !== after.agent_session_ref)
      return this.revealFailed(reveal, 'failed');
    const olderEntries = before ? uniqueEntries(before.entries, new Set()) : [];
    const newerEntries = uniqueEntries(after.entries, new Set(olderEntries.map((e) => e.id)));
    const entry = newerEntries[0];
    if (!entry) return this.revealFailed(reveal, 'failed');
    this.retries = 0;
    this.unsupported = false;
    this.resetCounts([]);
    if (before) this.countPage(before, olderEntries, undefined);
    this.countPage(after, newerEntries, olderEntries.at(-1));
    const atEnd = after.tail !== null;
    let next: ChatStoreSnapshot = {
      ...EMPTY_CHAT_SNAPSHOT,
      status: 'ready',
      error: before ? null : CHAT_STORE_MESSAGES.olderFailed,
      ref: after.agent_session_ref,
      entries: [...olderEntries, ...newerEntries],
      events: sortEvents([...(before?.events ?? []), ...after.events]),
      older: before ? before.older : cursor,
      newer: after.newer,
      atEnd,
      tail: after.tail,
      checkedVersion: after.checked_version ?? before?.checked_version ?? null,
      newerVersions: [
        ...new Set([...(before?.newer_versions ?? []), ...after.newer_versions]),
      ].slice(0, CHAT_WINDOW_LIMITS.newerVersions),
      reading: atEnd ? 'newest' : 'older',
      generation: this.snapshot.generation + 1,
      reveal: { id: reveal.id, outcome: 'shown', entry: entry.id },
    };
    next = this.trimAround(next, olderEntries.length);
    next = { ...next, events: eventsInWindow(next) };
    this.revealing = null;
    this.snapshot = { ...next, ...this.releaseCounts(next.entries) };
    this.emit();
    this.afterReveal();
  }

  /**
   * Settles the pending reveal as failed. A held window stays exactly as it
   * was. A store with no window opens at the reveal's fallback through the
   * restore path, else at the newest page, never retrying the reveal.
   */
  private revealFailed(
    { id, fallback }: { id: number; fallback: string | null },
    outcome: Exclude<ChatRevealOutcome, 'pending' | 'shown'>,
  ): void {
    this.revealing = null;
    if (this.snapshot.entries.length > 0) {
      this.update({ reveal: { id, outcome, entry: null } });
      this.afterReveal();
      return;
    }
    this.hintedWhileRevealing = false;
    this.update({ reveal: { id, outcome, entry: null } });
    this.restoreAt = fallback;
    this.requestNewest(true);
  }

  /** One pull for the hints that waited for a settled reveal. */
  private afterReveal(): void {
    const hinted = this.hintedWhileRevealing;
    this.hintedWhileRevealing = false;
    if (hinted) void this.pullNewer();
  }

  /**
   * Fits a revealed window: whole lines from the before side first, as
   * `trimOldest` drops them, never past the revealed entry's line. Then, if it
   * still does not fit, from the newest side.
   */
  private trimAround(snapshot: ChatStoreSnapshot, beforeCount: number): ChatStoreSnapshot {
    const { entries } = snapshot;
    if (entries.length <= this.maxEntries) return snapshot;
    const least = Math.min(entries.length - this.maxEntries, beforeCount);
    let cut = least;
    while (cut > 0 && cut < beforeCount && entries[cut]!.cursor === entries[cut - 1]!.cursor)
      cut += 1;
    if (cut > beforeCount) cut = beforeCount;
    let next = snapshot;
    if (cut > 0) {
      const kept = entries.slice(cut);
      const first = kept[0]!;
      next = {
        ...snapshot,
        entries: kept,
        older: first.cursor,
        events:
          first.at === null ? snapshot.events : snapshot.events.filter((e) => e.at >= first.at!),
      };
    }
    return this.trimNewest(next);
  }

  /**
   * Keeps the saved line for the next attempt instead of opening at the
   * newest page, since the cursor itself was not refused. Nothing is shown
   * yet, as a restore only runs on a store that has loaded nothing.
   */
  private waitToRestore(cursor: string, why: 'pending' | 'busy'): RestoreOutcome {
    this.restoreAt = cursor;
    this.update(
      why === 'pending'
        ? { status: 'pending', error: null }
        : { status: 'error', error: CHAT_STORE_MESSAGES.busy },
    );
    this.retryLater('newest');
    return 'stopped';
  }

  private async runNewer(signal: AbortSignal): Promise<void> {
    for (let pass = 0; pass <= CHAT_WINDOW_LIMITS.continuations; pass += 1) {
      const { newer, ref } = this.snapshot;
      if (newer === null) {
        this.wants.newest = true;
        return;
      }
      let page: TranscriptPageResponse;
      try {
        page = await this.fetchPage({ after: newer, limit: this.pageLimit }, signal);
      } catch (error) {
        if (signal.aborted || this.disposed) return;
        const failure = failureOf(error);
        if (failure === 'aborted') return;
        if (failure === 'stale' || failure === 'unavailable' || failure === 'unsupported') {
          this.wants.newest = true;
          return;
        }
        this.update({
          error: failure === 'busy' ? CHAT_STORE_MESSAGES.busy : CHAT_STORE_MESSAGES.newerFailed,
        });
        if (failure === 'busy') this.retryLater('newer');
        return;
      }
      if (signal.aborted || this.disposed) return;
      if (page.rebranch || page.agent_session_ref !== ref) {
        this.wants.newest = true;
        return;
      }
      const added = this.append(page, page.newer !== newer);
      const { atEnd, reading } = this.snapshot;
      if (atEnd || (added === 0 && page.newer === newer)) return;
      // The newest side was trimmed for a reader further up: stop here.
      if (reading === 'older' && this.snapshot.newer !== page.newer) return;
    }
  }

  private async runOlder(signal: AbortSignal): Promise<void> {
    if (this.snapshot.older === null) return;
    this.update({ loadingOlder: true });
    try {
      await this.readOlder(signal);
    } finally {
      // Every way out, including an aborted or superseded load, ends it.
      if (this.snapshot.loadingOlder) this.update({ loadingOlder: false });
    }
  }

  private async readOlder(signal: AbortSignal): Promise<void> {
    const { older, ref } = this.snapshot;
    if (older === null) return;
    let page: TranscriptPageResponse;
    try {
      page = await this.fetchPage({ before: older, limit: this.pageLimit }, signal);
    } catch (error) {
      if (signal.aborted || this.disposed) return;
      const failure = failureOf(error);
      if (failure === 'aborted') return;
      if (failure === 'stale' || failure === 'unavailable' || failure === 'unsupported') {
        this.wants.newest = true;
        return;
      }
      this.update({ error: CHAT_STORE_MESSAGES.olderFailed });
      return;
    }
    if (signal.aborted || this.disposed) return;
    if (page.agent_session_ref !== ref) {
      this.wants.newest = true;
      return;
    }
    this.prepend(page);
  }

  /** Asks again after the next delay, while the budget lasts. */
  private retryLater(operation: 'newest' | 'newer'): void {
    if (this.disposed || this.retries >= CHAT_WINDOW_LIMITS.retryDelaysMs.length) return;
    const delay = CHAT_WINDOW_LIMITS.retryDelaysMs[this.retries]!;
    this.retries += 1;
    this.cancelRetry?.();
    this.cancelRetry = this.schedule(() => {
      this.cancelRetry = null;
      if (operation === 'newest') this.requestNewest(false);
      else {
        this.wants.newer = true;
        this.kick();
      }
    }, delay);
  }

  /**
   * Adds a page after the window. Returns how many entries it added. `moved`
   * says the page read past the old cursor, so its hidden records are new.
   */
  private append(page: TranscriptPageResponse, moved: boolean): number {
    const current = this.snapshot;
    const added = uniqueEntries(page.entries, new Set(current.entries.map((entry) => entry.id)));
    if (added.length > 0 || moved) this.countPage(page, added, current.entries.at(-1));
    let next: ChatStoreSnapshot = {
      ...current,
      ...mergedMeta(page.tail === null ? current : withoutWithdrawn(current, page), page),
      error: null,
      entries: [...current.entries, ...added],
      newer: page.newer ?? current.newer,
      atEnd: page.tail !== null,
      tail: page.tail ?? current.tail,
    };
    if (added.length > 0) this.retries = 0;
    next = current.reading === 'newest' ? this.trimOldest(next) : this.trimNewest(next);
    next = { ...next, events: eventsInWindow(next) };
    this.snapshot = { ...next, ...this.releaseCounts(next.entries) };
    this.emit();
    return added.length;
  }

  /** Adds a page before the window. */
  private prepend(page: TranscriptPageResponse): void {
    const current = this.snapshot;
    const added = uniqueEntries(page.entries, new Set(current.entries.map((entry) => entry.id)));
    this.countPage(page, added, current.entries[0]);
    const next = this.trimNewest({
      ...current,
      ...mergedMeta(current, page),
      error: null,
      loadingOlder: false,
      entries: [...added, ...current.entries],
      older: page.older,
    });
    this.snapshot = { ...next, ...this.releaseCounts(next.entries) };
    this.emit();
  }

  // Hidden counts. Each page's counts belong to the entries it added, and
  // leave with the last of them when trimming drops them, so reading a
  // trimmed part again never counts its hidden records twice. A page that
  // added no entry joins the shown entry beside it. A page cut in part by
  // trimming keeps its whole count until its last entry goes.

  private resetCounts(entries: readonly TranscriptEntry[], page?: TranscriptPageResponse): void {
    this.counts.clear();
    this.countOwners.clear();
    if (page) this.countPage(page, entries, undefined);
  }

  private countPage(
    page: TranscriptPageResponse,
    added: readonly TranscriptEntry[],
    beside: TranscriptEntry | undefined,
  ): void {
    let count = added.length > 0 ? undefined : beside && this.countOwners.get(beside.id);
    if (!count) {
      count = { owned: 0, hidden: 0, types: {} };
      this.counts.add(count);
    }
    count.hidden += page.hidden;
    for (const [label, n] of Object.entries(page.hidden_types))
      count.types[label] = (count.types[label] ?? 0) + n;
    for (const entry of added) {
      count.owned += 1;
      this.countOwners.set(entry.id, count);
    }
  }

  /** Drops the counts of pages none of whose entries are still shown. */
  private releaseCounts(
    entries: readonly TranscriptEntry[],
  ): Pick<ChatStoreSnapshot, 'hidden' | 'hiddenTypes'> {
    const kept = new Set(entries.map((entry) => entry.id));
    for (const [id, count] of this.countOwners) {
      if (kept.has(id)) continue;
      this.countOwners.delete(id);
      count.owned -= 1;
      if (count.owned === 0) this.counts.delete(count);
    }
    return this.hiddenTotals();
  }

  private hiddenTotals(): Pick<ChatStoreSnapshot, 'hidden' | 'hiddenTypes'> {
    let hidden = 0;
    const hiddenTypes: Record<string, number> = {};
    for (const count of this.counts) {
      hidden += count.hidden;
      for (const [label, n] of Object.entries(count.types))
        hiddenTypes[label] = (hiddenTypes[label] ?? 0) + n;
    }
    return { hidden, hiddenTypes };
  }

  /** Drops whole lines at the oldest side until the window fits. */
  private trimOldest(snapshot: ChatStoreSnapshot): ChatStoreSnapshot {
    const { entries } = snapshot;
    if (entries.length <= this.maxEntries) return snapshot;
    const least = entries.length - this.maxEntries;
    let cut = least;
    while (cut < entries.length && entries[cut]!.cursor === entries[cut - 1]!.cursor) cut += 1;
    // A single line longer than the window cannot be kept whole.
    if (cut >= entries.length) cut = least;
    const kept = entries.slice(cut);
    const first = kept[0]!;
    return {
      ...snapshot,
      entries: kept,
      older: first.cursor,
      events:
        first.at === null ? snapshot.events : snapshot.events.filter((e) => e.at >= first.at!),
    };
  }

  /** Drops whole lines at the newest side until the window fits. */
  private trimNewest(snapshot: ChatStoreSnapshot): ChatStoreSnapshot {
    const { entries } = snapshot;
    if (entries.length <= this.maxEntries) return snapshot;
    let cut = this.maxEntries;
    while (cut > 0 && entries[cut]!.cursor === entries[cut - 1]!.cursor) cut -= 1;
    if (cut === 0) cut = this.maxEntries;
    const kept = entries.slice(0, cut);
    const last = kept.at(-1)!;
    return {
      ...snapshot,
      entries: kept,
      newer: entries[cut]!.cursor,
      atEnd: false,
      events: last.at === null ? snapshot.events : snapshot.events.filter((e) => e.at <= last.at!),
    };
  }

  private update(patch: Partial<ChatStoreSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** Entries whose ids are not in `seen`, in order, each id once. */
function uniqueEntries(entries: readonly TranscriptEntry[], seen: Set<string>): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

/**
 * The window's events without those from before its first entry while older
 * entries exist (C12). A page that reaches the end carries the newest events
 * whatever its lines, so a pull can bring one from far above the window, which
 * would otherwise show at its top as if it happened there.
 */
function eventsInWindow(snapshot: ChatStoreSnapshot): readonly TranscriptEvent[] {
  const from = Date.parse(snapshot.entries[0]?.at ?? '');
  if (snapshot.older === null || Number.isNaN(from)) return snapshot.events;
  return snapshot.events.filter((event) => !(Date.parse(event.at) < from));
}

function sortEvents(events: readonly TranscriptEvent[]): TranscriptEvent[] {
  const byId = new Map(events.map((event) => [event.id, event]));
  return [...byId.values()]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id)
    .slice(-CHAT_WINDOW_LIMITS.maxEvents);
}

/** The most events the host attaches to one page (`TRANSCRIPT_SERVICE_LIMITS.events`). */
const PAGE_EVENTS = 50;

/**
 * A page that reaches the end carries the placement's newest events with no
 * lower bound (C12), so it lists every account switch marker from its oldest
 * event on. One shown before and missing now was withdrawn: its switch ended
 * with the session back on its account (fork 77). Only account switch markers
 * are dropped, so nothing else a page left out is lost.
 */
function withoutWithdrawn(
  current: ChatStoreSnapshot,
  page: TranscriptPageResponse,
): ChatStoreSnapshot {
  const floor =
    page.events.length >= PAGE_EVENTS ? Date.parse(page.events[0]!.at) : Number.NEGATIVE_INFINITY;
  const listed = new Set(page.events.map((event) => event.id));
  const events = current.events.filter(
    (event) =>
      event.marker !== 'account_switch' || listed.has(event.id) || Date.parse(event.at) < floor,
  );
  return events.length === current.events.length ? current : { ...current, events };
}

/** What a later page adds to the window's page-level fields. */
function mergedMeta(
  current: ChatStoreSnapshot,
  page: TranscriptPageResponse,
): Pick<ChatStoreSnapshot, 'events' | 'newerVersions' | 'checkedVersion'> {
  return {
    events: sortEvents([...current.events, ...page.events]),
    newerVersions: [...new Set([...current.newerVersions, ...page.newer_versions])].slice(
      0,
      CHAT_WINDOW_LIMITS.newerVersions,
    ),
    checkedVersion: page.checked_version ?? current.checkedVersion,
  };
}

/**
 * Past-chat search on the daemon's thread (memory and history M9a). It
 * validates, admits, reads bounded rows from the daemon's own database and
 * passes messages: every index statement and every transcript or archive
 * read runs in the profile's history worker (`index/search.ts`).
 *
 * - A search first asks the index service for a window (`demand`). Without
 *   one it answers `history_busy` and the worker receives nothing, so the
 *   index is never opened outside a window.
 * - Admission per profile (`read-slots.ts`): at most `SEARCH_RUNNING` handed
 *   to the worker, `SEARCH_WAITING` more in line, the next refused. The two
 *   handed in still run one after the other on the profile's one thread.
 * - The wait clock starts at admission, as the archive list's does
 *   (`HISTORY_READ_WAIT_MS`): a search the worker has not started by then is
 *   withdrawn and answers `history_busy`. So every search answers within that
 *   wait plus its own run, also while an import holds the thread.
 * - A newer search with the same profile and `client` key supersedes the
 *   older, which answers `history_superseded` at once. One the worker had not
 *   started is withdrawn and frees its slot. One it had started is cancelled
 *   at its next check, and keeps its slot until the worker settles it, so no
 *   more than `SEARCH_RUNNING` are ever handed in. The request's own abort
 *   does the same, answering `history_worker_cancelled` to no one.
 * - `end(profile)` is profile deletion's step, `pause()` the host update's
 *   and `close()` shutdown's, as the archive reads have them.
 *
 * Nothing here logs: the query is what the owner typed, and a reply holds
 * titles and snippets. The only timer is each search's wait, cleared when the
 * worker starts it or it ends.
 */
import {
  HISTORY_SEARCH_LIMITS,
  historySearchResponseSchema,
  type HistoryIndexCoverage,
  type HistorySearchQuery,
  type HistorySearchResponse,
} from '@puddle/shared';
import type { z } from 'zod';
import { HISTORY_READ_WAIT_MS } from './archive/service.js';
import { HistoryError } from './errors.js';
import type { IndexCoverage } from './index/builder.js';
import { ReadSlots, type ReadSlot } from './read-slots.js';
import { realHistoryClock, type HistoryClock } from './worker/host.js';
import type { HistoryWorkers } from './worker/pool.js';
import {
  INDEX_SEARCH_PROJECT_CONVERSATIONS,
  indexSearchContract,
} from './worker/tasks/index-contracts.js';

/** Searches of one profile handed to its worker at once. */
export const SEARCH_RUNNING = 2;
/** Searches of one profile waiting on the daemon's thread beyond those. */
export const SEARCH_WAITING = 8;

export interface HistorySearchOptions {
  profilesDir: string;
  workers: Pick<HistoryWorkers, 'run'>;
  index: {
    demand(profile: string, options?: { now?: boolean }): boolean;
    coverage(profile: string): IndexCoverage;
  };
  sessions: {
    linkedPlacements(
      profileId: string,
      conversationIds: readonly number[],
      project?: string | null,
    ): Map<number, { project: string; session: string }>;
    projectConversations(profileId: string, projectId: string, limit: number): number[];
  };
  clock?: HistoryClock;
  waitMs?: number;
}

export interface SearchPauseHold {
  drain(timeoutMs?: number): Promise<void>;
  release(): void;
}

interface Search {
  profile: string;
  key: string | null;
  slot: ReadSlot;
  controller: AbortController;
  /** Handed to the worker. */
  handed: boolean;
  /** The worker started it. */
  started: boolean;
  /** Answered, or abandoned: nothing more is sent to its caller. */
  answered: boolean;
  timer: unknown;
  reject(error: Error): void;
  /** Settles once the worker no longer holds it and its slot is free. */
  done: Promise<void>;
}

const busy = () => new HistoryError('history_busy');

/** Wire coverage: the counts the worker read, the state the index service holds. */
export function wireCoverage(
  counts: { known: number; waiting: number; parked: number },
  state: Pick<IndexCoverage, 'building' | 'stopped'>,
): HistoryIndexCoverage {
  const caughtUp = Math.max(0, counts.known - counts.waiting - counts.parked);
  return {
    known: counts.known,
    caught_up: caughtUp,
    parked: counts.parked,
    building: state.building,
    // Never `caught_up` while a source waits.
    stopped: state.stopped === 'caught_up' && counts.waiting > 0 ? null : state.stopped,
  };
}

/** The event's coverage, from the index service's own counts. */
export function eventCoverage(coverage: IndexCoverage): HistoryIndexCoverage {
  const waiting = Math.max(0, coverage.known - coverage.caughtUp - coverage.parked);
  return wireCoverage({ known: coverage.known, waiting, parked: coverage.parked }, coverage);
}

export class HistorySearch {
  private readonly clock: HistoryClock;
  private readonly slots = new ReadSlots(SEARCH_RUNNING, SEARCH_WAITING);
  private readonly searches = new Set<Search>();
  private readonly byKey = new Map<string, Search>();
  private readonly ending = new Map<string, number>();
  private paused = false;
  private closed = false;

  constructor(private readonly options: HistorySearchOptions) {
    this.clock = options.clock ?? realHistoryClock;
  }

  /**
   * One search of `profile`, whose row the route has checked, as is
   * `query.project` when given. `signal` is the request's own.
   */
  async search(
    profile: string,
    query: HistorySearchQuery,
    signal?: AbortSignal,
  ): Promise<HistorySearchResponse> {
    if (this.ending.has(profile)) throw new HistoryError('history_worker_draining');
    if (this.paused || this.closed) throw busy();
    // No window, no search: the worker would open the index outside one.
    if (!this.options.index.demand(profile)) throw busy();
    let conversations: string[] | null = null;
    let projectCut = false;
    if (query.project !== undefined) {
      const ids = this.options.sessions.projectConversations(
        profile,
        query.project,
        INDEX_SEARCH_PROJECT_CONVERSATIONS + 1,
      );
      projectCut = ids.length > INDEX_SEARCH_PROJECT_CONVERSATIONS;
      conversations = ids.slice(0, INDEX_SEARCH_PROJECT_CONVERSATIONS).map(String);
    }
    const reply = await this.admit(profile, query.client ?? null, signal, {
      profilesDir: this.options.profilesDir,
      profile,
      q: query.q,
      scope: query.scope,
      conversations,
      limit: query.limit,
      hits: HISTORY_SEARCH_LIMITS.hits,
    });
    const response = this.response(profile, query, reply, projectCut);
    // A source the read-back reset waits for no later demand: a pass now.
    if (reply.reset) this.options.index.demand(profile, { now: true });
    return response;
  }

  private response(
    profile: string,
    query: HistorySearchQuery,
    reply: SearchReply,
    projectCut: boolean,
  ): HistorySearchResponse {
    const chats = reply.conversations
      .filter((conversation) => conversation.source.kind === 'chat')
      .map((conversation) => Number(conversation.source.key));
    const placements = this.options.sessions.linkedPlacements(
      profile,
      chats,
      query.project ?? null,
    );
    const titleChars = HISTORY_SEARCH_LIMITS.titleChars;
    const built = {
      conversations: reply.conversations.map(({ source, hits }) => {
        const placement = source.kind === 'chat' ? placements.get(Number(source.key)) : undefined;
        const title = source.title === null ? null : source.title.slice(0, titleChars);
        return {
          kind: source.kind,
          title,
          // The index keeps a title to the same cap the archive list cuts at,
          // so a title that long may have been cut there.
          title_cut: title !== null && title.length >= titleChars,
          updated: source.updated,
          hits: hits.map((hit) => ({
            role: hit.role,
            at: hit.at,
            snippet: hit.snippet,
            marks: hit.marks,
            target:
              hit.target.kind === 'archive'
                ? { kind: 'archive' as const, uuid: source.key, message: hit.target.message }
                : placement
                  ? {
                      kind: 'session' as const,
                      project: placement.project,
                      session: placement.session,
                      cursor: hit.target.cursor,
                    }
                  : {
                      kind: 'conversation' as const,
                      agent: source.agent ?? '',
                      ref: source.ref ?? '',
                      cursor: hit.target.cursor,
                    },
          })),
        };
      }),
      coverage: wireCoverage(reply.counts, this.options.index.coverage(profile)),
      cut: reply.cut,
      partial: reply.partial,
      project_cut: projectCut,
    };
    const parsed = historySearchResponseSchema.safeParse(built);
    if (!parsed.success) throw new HistoryError('history_worker_bad_message');
    return parsed.data;
  }

  private admit(
    profile: string,
    client: string | null,
    signal: AbortSignal | undefined,
    input: SearchInput,
  ): Promise<SearchReply> {
    const slot = this.slots.take(profile);
    if (!slot) return Promise.reject(busy());
    return new Promise<SearchReply>((resolve, reject) => {
      let settle!: () => void;
      const search: Search = {
        profile,
        key: client === null ? null : `${profile}\u0000${client}`,
        slot,
        controller: new AbortController(),
        handed: false,
        started: false,
        answered: false,
        timer: null,
        reject: (error) => {
          if (search.answered) return;
          search.answered = true;
          reject(error);
        },
        done: new Promise<void>((resolve) => (settle = resolve)),
      };
      const finish = () => {
        this.clearTimer(search);
        slot.release();
        this.searches.delete(search);
        if (search.key !== null && this.byKey.get(search.key) === search)
          this.byKey.delete(search.key);
        settle();
      };
      this.searches.add(search);
      if (search.key !== null) {
        const older = this.byKey.get(search.key);
        this.byKey.set(search.key, search);
        if (older) this.cancel(older, new HistoryError('history_superseded'));
      }
      if (signal) {
        // The caller went away: its promise still settles, so nothing waits forever.
        const gone = () => this.cancel(search, new HistoryError('history_worker_cancelled'));
        if (signal.aborted) gone();
        else signal.addEventListener('abort', gone, { once: true });
      }
      // The wait clock starts now, at admission.
      search.timer = this.clock.setTimeout(() => {
        search.timer = null;
        if (!search.started) this.cancel(search, busy());
      }, this.options.waitMs ?? HISTORY_READ_WAIT_MS);
      slot.ready.then(
        () => {
          if (search.answered) {
            finish();
            return;
          }
          search.handed = true;
          this.options.workers
            .run(profile, indexSearchContract, input, {
              signal: search.controller.signal,
              onStart: () => {
                search.started = true;
                this.clearTimer(search);
              },
            })
            .then(
              (value) => {
                finish();
                if (search.answered) return;
                search.answered = true;
                resolve(value);
              },
              (error: unknown) => {
                finish();
                search.reject(error instanceof Error ? error : busy());
              },
            );
        },
        (error: unknown) => {
          finish();
          search.reject(error instanceof Error ? error : busy());
        },
      );
    });
  }

  /**
   * Answers `search` with `error` and
   * stops it: one in line leaves it, one the worker holds is aborted, and is
   * withdrawn if not started or cancelled at its next check if it was.
   */
  private cancel(search: Search, error: Error): void {
    search.reject(error);
    this.clearTimer(search);
    if (search.handed) search.controller.abort();
    else search.slot.release();
  }

  private clearTimer(search: Search): void {
    if (search.timer === null) return;
    this.clock.clearTimeout(search.timer);
    search.timer = null;
  }

  private stopWaiting(filter: (search: Search) => boolean, error: () => Error): void {
    for (const search of [...this.searches])
      if (filter(search) && !search.started) this.cancel(search, error());
  }

  /**
   * Profile deletion: refuses `profile`'s searches until the returned
   * release, withdraws those not started and waits for those running.
   */
  async end(profile: string): Promise<() => void> {
    this.ending.set(profile, (this.ending.get(profile) ?? 0) + 1);
    this.stopWaiting(
      (search) => search.profile === profile,
      () => new HistoryError('history_worker_draining'),
    );
    await Promise.all(
      [...this.searches].filter((search) => search.profile === profile).map((s) => s.done),
    );
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const held = (this.ending.get(profile) ?? 1) - 1;
      if (held > 0) this.ending.set(profile, held);
      else this.ending.delete(profile);
    };
  }

  /**
   * A host update participant. New searches are refused, every one not
   * started answers `history_busy` now (those in line and those queued in a
   * worker), and the drain waits for the ones running. So no search can start
   * a thread or open an index after the index's own pause gave its threads up.
   */
  pause(): SearchPauseHold {
    this.paused = true;
    this.stopWaiting(() => true, busy);
    let released = false;
    return {
      drain: (timeoutMs = 30_000) => this.drain(timeoutMs),
      release: () => {
        if (released) return;
        released = true;
        if (!this.closed) this.paused = false;
      },
    };
  }

  /** Shutdown: refuses new searches, stops every one and waits for them to settle. */
  async close(): Promise<void> {
    this.closed = true;
    this.paused = true;
    for (const search of [...this.searches]) this.cancel(search, busy());
    await Promise.all([...this.searches].map((search) => search.done));
  }

  /** Counts only, for tests. */
  inspect(): { searches: number; keys: number; slots: number } {
    return { searches: this.searches.size, keys: this.byKey.size, slots: this.slots.size };
  }

  private drain(timeoutMs: number): Promise<void> {
    const running = Promise.all([...this.searches].map((search) => search.done)).then(() => {});
    return new Promise<void>((resolve, reject) => {
      const timer = this.clock.setTimeout(
        () => reject(new Error('History searches did not stop before the deadline')),
        timeoutMs,
      );
      running.then(() => {
        this.clock.clearTimeout(timer);
        resolve();
      });
    });
  }
}

type SearchInput = z.infer<typeof indexSearchContract.input>;
type SearchReply = z.infer<typeof indexSearchContract.output>;

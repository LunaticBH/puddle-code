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
 * It owns link resolves and conversation pages too (M9b):
 *
 * - A resolve has its own admission per profile, `RESOLVE_RUNNING` running
 *   and `RESOLVE_WAITING` waiting, so it never takes a search's slot. One that
 *   waits longer than `HISTORY_READ_WAIT_MS` for its slot answers
 *   `history_busy`. `end(profile)`, `pause()` and `close()` abort the
 *   profile's resolves (or all of them) through their signal, which reaches
 *   the index builder's `prioritise`, so nothing waits out its bound.
 * - A conversation page is refused for a profile being deleted, and
 *   `end(profile)` waits for the pages in flight, so no transcript handle is
 *   open inside the profile's folder when it is removed.
 *
 * And the agent lane (M12b), for the past-chat search skill's two routes:
 *
 * - Each agent operation (a search, or a whole context call) holds one slot of
 *   `agentSlots` (`AGENT_LANE`), never a slot the owner's search or resolve
 *   uses. Agent work goes to the worker only when no owner request of the
 *   profile waits (`AgentGate`), and an owner search or resolve pushes queued
 *   agent searches back out (`yieldAgents`). A started agent search is
 *   cancelled at its next check.
 * - Agent demands start a pass only when none runs or waits and the last began
 *   at least `AGENT_REPASS_MS` ago (S9 as amended by F1), and an agent cursor
 *   lookup never prioritises a source. An agent search, or a context call on a
 *   chat link, first waits up to `AGENT_PASS_WAIT_MS` for a running pass,
 *   holding no slot (`agent/pass-wait.ts`).
 * - The request limits (`agent/limits.ts`) are kept here, so the route calls
 *   only this service.
 *
 * Nothing here logs: the query is what the owner typed, a link holds a ref
 * and a record uuid, and a reply holds titles and snippets. The only timers
 * are each search's and resolve's wait, cleared when it starts or ends, and
 * an agent request's pass wait, cleared at its every exit.
 */
import {
  AGENT_HISTORY_LIMITS,
  HISTORY_SEARCH_LIMITS,
  historySearchResponseSchema,
  type HistoryConversationPageQuery,
  type HistoryIndexCoverage,
  type HistoryLink,
  type HistoryResolveResponse,
  type HistorySearchQuery,
  type HistorySearchResponse,
  type AgentHistoryContextResponse,
  type AgentHistorySearchQuery,
  type AgentHistorySearchResponse,
} from '@puddle/shared';
import type { HistoryArchive } from './archive/service.js';
import { agentContextReply, type AgentContextPages } from './agent/context.js';
import { AgentLinkGone } from './agent/errors.js';
import { AGENT_LANE, AgentGate } from './agent/gate.js';
import { AgentRequestLimits } from './agent/limits.js';
import { AgentPassWaits } from './agent/pass-wait.js';
import { agentSearchReply } from './agent/search-reply.js';
import type { AgentConversation } from '../db/stores/conversations.js';
import {
  ConversationPageError,
  type TranscriptService,
  type TranscriptServicePage,
} from '../sessions/transcript/service.js';
import { indexAccounts, type IndexCatalogueDeps } from './index/catalogue.js';
import { chatSourceRefusal } from './index/sources.js';
import type { HistoryResolver } from './resolve.js';
import type { z } from 'zod';
import { HISTORY_READ_WAIT_MS } from './archive/service.js';
import { HistoryError, isHistoryError } from './errors.js';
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
/** Link resolves of one profile running at once (M9b). */
export const RESOLVE_RUNNING = 1;
/** Link resolves of one profile waiting beyond that one. */
export const RESOLVE_WAITING = 4;

export interface HistorySearchOptions {
  profilesDir: string;
  workers: Pick<HistoryWorkers, 'run'>;
  index: {
    demand(profile: string, options?: { now?: boolean; repass?: boolean }): boolean;
    coverage(profile: string): IndexCoverage;
    /**
     * The index pass an agent request waits for (F1): see
     * `HistoryIndexService.onPassEnd`. Without both hooks no agent waits.
     */
    onPassEnd?(profile: string, listener: () => void): (() => void) | null;
    /** Whether the profile's window is open now, starting nothing (F1). */
    windowOpen?(profile: string): boolean;
  };
  sessions: {
    linkedPlacements(
      profileId: string,
      conversationIds: readonly number[],
      project?: string | null,
    ): Map<number, { project: string; session: string }>;
    projectConversations(profileId: string, projectId: string, limit: number): number[];
  };
  /** Link resolves and conversation pages (M9b). Absent, both answer `history_unavailable`. */
  links?: {
    resolver: Pick<HistoryResolver, 'resolve'> & Partial<Pick<HistoryResolver, 'cursor'>>;
    conversations: {
      getByRef(profileId: string, agentType: string, ref: string): AgentConversation | undefined;
    };
    catalogue: IndexCatalogueDeps;
    transcripts: Pick<TranscriptService, 'pageForConversation'>;
    /** An agent's archive context pages (M12b). Absent, they answer `history_unavailable`. */
    archive?: Pick<HistoryArchive, 'page'>;
  };
  /**
   * The catalogue id of the conversation `runtime` holds now, or null (M12b).
   * An agent's search leaves it out.
   */
  agentConversation?: (runtime: string) => number | null;
  clock?: HistoryClock;
  waitMs?: number;
  /** The agent request limits' clock (M12b), `Date.now` by default. */
  now?: () => number;
}

/** A transcript page an agent's context call reads, at most (M12b). */
const AGENT_CHAT_PAGE = 200;
/** An archive page an agent's context call reads, at most (M12b). */
const AGENT_ARCHIVE_PAGE = 40;

/** A resolve or a conversation page in flight. */
interface LinkWork {
  profile: string;
  /** An owner's resolve or page, or an agent's context call (M12b). */
  lane: 'owner' | 'agent';
  /** Aborts a resolve. A page has none: it is waited for. */
  controller: AbortController | null;
  /** Why it was stopped, answered instead of whatever it then throws. */
  reason: Error | null;
  done: Promise<void>;
}

export interface SearchPauseHold {
  drain(timeoutMs?: number): Promise<void>;
  release(): void;
}

interface Search {
  profile: string;
  /** The owner's search, or an agent's (M12b). */
  lane: 'owner' | 'agent';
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
  /** An agent search handed in and not started steps back to the gate (M12b). */
  yield?: () => void;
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
  private readonly resolveSlots = new ReadSlots(RESOLVE_RUNNING, RESOLVE_WAITING);
  private readonly links = new Set<LinkWork>();
  private readonly ending = new Map<string, number>();
  private readonly agentSlots = new ReadSlots(AGENT_LANE.running, AGENT_LANE.waiting);
  private readonly gate = new AgentGate((profile) => this.ownerWaiting(profile));
  private readonly limits: AgentRequestLimits;
  private readonly passWaits: AgentPassWaits;
  private paused = false;
  private closed = false;

  constructor(private readonly options: HistorySearchOptions) {
    this.clock = options.clock ?? realHistoryClock;
    this.passWaits = new AgentPassWaits(this.clock);
    this.limits = new AgentRequestLimits(options.now ?? Date.now);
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

  /**
   * Where `link` opens (M9b). The route has checked `profile`'s row and that
   * the link names it. `signal` is the request's own.
   */
  async resolve(
    profile: string,
    link: HistoryLink,
    signal?: AbortSignal,
  ): Promise<HistoryResolveResponse> {
    if (this.ending.has(profile)) throw new HistoryError('history_worker_draining');
    if (this.paused || this.closed) throw busy();
    const links = this.options.links;
    if (!links) throw new HistoryError('history_unavailable');
    const slot = this.resolveSlots.take(profile);
    if (!slot) throw busy();
    const controller = new AbortController();
    const { work, settle } = this.track(profile, controller);
    const gone = () => this.stop(work, new HistoryError('history_worker_cancelled'));
    if (signal?.aborted) gone();
    else signal?.addEventListener('abort', gone, { once: true });
    try {
      await this.slotReady(slot, controller.signal);
      // The owner's resolve goes first: queued agent searches step back.
      this.yieldAgents(profile);
      return await links.resolver.resolve(profile, link, controller.signal);
    } catch (error) {
      throw work.reason ?? error;
    } finally {
      signal?.removeEventListener('abort', gone);
      slot.release();
      this.links.delete(work);
      settle();
      this.gate.wake(profile);
    }
  }

  /**
   * One page of a conversation no placement need hold (M9b). A conversation
   * the catalogue does not hold, a missing one, or one the index's source
   * rules refuse is `ConversationPageError('conversation_missing')`.
   */
  async conversationPage(
    profile: string,
    agent: string,
    ref: string,
    query: HistoryConversationPageQuery,
    options: { lane: 'owner' | 'agent' } = { lane: 'owner' },
  ): Promise<TranscriptServicePage> {
    if (this.ending.has(profile)) throw new HistoryError('history_worker_draining');
    const links = this.options.links;
    if (!links) throw new HistoryError('history_unavailable');
    const conversation = links.conversations.getByRef(profile, agent, ref);
    if (!conversation || conversation.missing)
      throw new ConversationPageError('conversation_missing');
    const refused = chatSourceRefusal(
      { agent: conversation.agent_type, cwd: conversation.native_cwd },
      profile,
      links.catalogue,
    );
    if (refused !== null) throw new ConversationPageError('conversation_missing');
    const accounts = indexAccounts(links.catalogue, profile).filter(
      (account) => account.agent === conversation.agent_type,
    );
    const { work, settle } = this.track(profile, null, options.lane);
    try {
      return await links.transcripts.pageForConversation(
        {
          profile,
          agent: conversation.agent_type,
          ref: conversation.agent_session_ref,
          account: conversation.preferred_account_id,
          accounts,
        },
        query,
        options,
      );
    } finally {
      this.links.delete(work);
      settle();
    }
  }

  /**
   * Admits one agent request of `runtime` in `profile` (M12b), or throws
   * `AgentHistoryLimited`. The ticket's `release` ends it.
   */
  agentAdmit(profile: string, runtime: string): { release(): void } {
    return this.limits.admit(profile, runtime);
  }

  /**
   * An agent's search of `profile` (M12b), from a grant of `runtime`. Scope
   * is every chat and archive of the profile. The conversation the runtime
   * holds now is left out. `signal` is the request's own.
   */
  agentSearch(
    profile: string,
    runtime: string,
    query: AgentHistorySearchQuery,
    signal?: AbortSignal,
  ): Promise<AgentHistorySearchResponse> {
    if (this.ending.has(profile))
      return Promise.reject(new HistoryError('history_worker_draining'));
    if (this.paused || this.closed) return Promise.reject(busy());
    // A window, and a pass only under the agent rule (S9 as amended by F1).
    if (!this.options.index.demand(profile, { repass: false })) return Promise.reject(busy());
    const waited = this.passWait(profile, signal);
    // No pass runs: on at once, with today's timing to the microtask.
    if (waited === null) return this.agentRun(profile, runtime, query, signal);
    // The recheck and the slot take run in one synchronous callback.
    return waited.then(() => {
      this.afterPassWait(profile);
      return this.agentRun(profile, runtime, query, signal);
    });
  }

  /**
   * The wait for a running index pass (F1), or null when there is none or the
   * index gives no hooks for it. Synchronous: see `afterPassWait`.
   */
  private passWait(profile: string, signal: AbortSignal | undefined): Promise<void> | null {
    const index = this.options.index;
    if (!index.onPassEnd || !index.windowOpen) return null;
    return this.passWaits.wait(profile, { onPassEnd: (p, l) => index.onPassEnd!(p, l) }, signal);
  }

  /**
   * After a pass wait: refuses as a new request would be, and without an open
   * window (M9a: no search reaches the worker outside one). Synchronous, and
   * the caller takes its slot in the same run, so a pause, shutdown or profile
   * end between the two cannot be missed.
   */
  private afterPassWait(profile: string): void {
    if (this.ending.has(profile)) throw new HistoryError('history_worker_draining');
    if (this.paused || this.closed) throw busy();
    if (this.options.index.windowOpen?.(profile) === false) throw busy();
  }

  /** An agent search after its demand and any pass wait (M12b). */
  private agentRun(
    profile: string,
    runtime: string,
    query: AgentHistorySearchQuery,
    signal?: AbortSignal,
  ): Promise<AgentHistorySearchResponse> {
    // Read before the slot is taken: a failed read must never keep one, or the
    // profile's lane stays full until the daemon restarts.
    let own: number | null;
    try {
      own = this.options.agentConversation?.(runtime) ?? null;
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : busy());
    }
    const slot = this.agentSlots.take(profile);
    if (!slot) return Promise.reject(busy());
    const input: SearchInput = {
      profilesDir: this.options.profilesDir,
      profile,
      q: query.q,
      scope: 'all',
      conversations: null,
      limit: query.limit,
      hits: AGENT_HISTORY_LIMITS.hits,
      ...(own === null ? {} : { exclude: [String(own)] }),
    };
    return new Promise<SearchReply>((resolve, reject) => {
      let settle!: () => void;
      const search: Search = {
        profile,
        lane: 'agent',
        key: null,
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
        settle();
      };
      const fail = (error: unknown) => {
        finish();
        search.reject(error instanceof Error ? error : busy());
      };
      this.searches.add(search);
      if (signal) {
        const gone = () => this.cancel(search, new HistoryError('history_worker_cancelled'));
        if (signal.aborted) gone();
        else signal.addEventListener('abort', gone, { once: true });
      }
      // One clock from lane admission until the worker starts it, never restarted.
      search.timer = this.clock.setTimeout(() => {
        search.timer = null;
        if (!search.started) this.cancel(search, busy());
      }, this.options.waitMs ?? HISTORY_READ_WAIT_MS);
      // The gate, then the worker on the same tick. A yield aborts this hand-off's
      // controller and hands the search in again, so a run is known by its controller.
      const hand = () => {
        const controller = search.controller;
        this.gate.ready(profile, controller.signal).then(
          () => {
            if (controller !== search.controller) return;
            if (search.answered) {
              finish();
              return;
            }
            search.handed = true;
            this.options.workers
              .run(profile, indexSearchContract, input, {
                signal: controller.signal,
                onStart: () => {
                  if (controller !== search.controller) return;
                  search.started = true;
                  this.clearTimer(search);
                },
              })
              .then(
                (value) => {
                  if (controller !== search.controller) return;
                  finish();
                  if (search.answered) return;
                  search.answered = true;
                  resolve(value);
                },
                (error: unknown) => {
                  if (controller !== search.controller) return;
                  fail(error);
                },
              );
          },
          (error: unknown) => {
            if (controller !== search.controller) return;
            fail(error);
          },
        );
      };
      search.yield = () => {
        const old = search.controller;
        search.controller = new AbortController();
        search.handed = false;
        old.abort();
        hand();
      };
      slot.ready.then(hand, fail);
    }).then((reply) =>
      // No second demand, even on `reset`: the owner's searches ask for passes.
      agentSearchReply(
        profile,
        reply,
        wireCoverage(reply.counts, this.options.index.coverage(profile)),
      ),
    );
  }

  /**
   * The user and assistant text around the message `link` names (M12b), for
   * an agent of `runtime` in `profile`. The whole call holds one agent slot.
   * Another profile's link is gone, as a missing chat is.
   */
  async agentContext(
    profile: string,
    runtime: string,
    link: HistoryLink,
    before: number,
    after: number,
    signal?: AbortSignal,
  ): Promise<AgentHistoryContextResponse> {
    // A context call on the runtime's own conversation is allowed: nothing is left out.
    void runtime;
    if (link.profile !== profile) throw new AgentLinkGone();
    if (this.ending.has(profile)) throw new HistoryError('history_worker_draining');
    if (this.paused || this.closed) throw busy();
    const links = this.options.links;
    if (!links) throw new HistoryError('history_unavailable');
    if (link.kind === 'chat') {
      // A chat link the catalogue holds waits for a running pass before its
      // slot (F1), so a record written since the last pass can be found. A
      // missing conversation is answered by `cursor`, with no window opened.
      const held = links.conversations.getByRef(profile, link.agent, link.ref);
      if (held && !held.missing) {
        if (!this.options.index.demand(profile, { repass: false })) throw busy();
        const waited = this.passWait(profile, signal);
        if (waited !== null) {
          await waited;
          this.afterPassWait(profile);
        }
      }
    }
    // No await from here to the slot and the tracking: see `afterPassWait`.
    const slot = this.agentSlots.take(profile);
    if (!slot) throw busy();
    const controller = new AbortController();
    const { work, settle } = this.track(profile, controller, 'agent');
    const gone = () => this.stop(work, new HistoryError('history_worker_cancelled'));
    if (signal?.aborted) gone();
    else signal?.addEventListener('abort', gone, { once: true });
    const ready = (wait: AbortSignal) => this.gated(profile, wait);
    try {
      await this.slotReady(slot, controller.signal);
      const pages: AgentContextPages =
        link.kind === 'chat'
          ? await this.agentChatPages(profile, link, before, controller.signal, ready)
          : await this.agentArchivePages(profile, link, before, controller.signal, ready);
      if (controller.signal.aborted) throw work.reason ?? busy();
      return agentContextReply(pages, before, after);
    } catch (error) {
      throw work.reason ?? error;
    } finally {
      signal?.removeEventListener('abort', gone);
      slot.release();
      this.links.delete(work);
      settle();
    }
  }

  private async agentChatPages(
    profile: string,
    link: Extract<HistoryLink, { kind: 'chat' }>,
    before: number,
    signal: AbortSignal,
    ready: (signal: AbortSignal) => Promise<void>,
  ): Promise<AgentContextPages> {
    const resolver = this.options.links?.resolver;
    if (!resolver?.cursor) throw new HistoryError('history_unavailable');
    const found = await resolver.cursor(profile, link, signal, { ready });
    if (found === null) throw new AgentLinkGone();
    const { conversation, cursor } = found;
    const page = async (query: HistoryConversationPageQuery) => {
      if (signal.aborted) throw new HistoryError('history_worker_cancelled');
      const read = await this.conversationPage(
        profile,
        conversation.agent_type,
        conversation.agent_session_ref,
        query,
        { lane: 'agent' },
      );
      // The file changed under the cursor.
      if (read.pending || read.rebranch) throw busy();
      return read;
    };
    const earlier = before === 0 ? null : await page({ before: cursor, limit: AGENT_CHAT_PAGE });
    const later = await page({ after: cursor, limit: AGENT_CHAT_PAGE });
    return { source: 'chat', link, title: conversation.native_title, earlier, later };
  }

  private async agentArchivePages(
    profile: string,
    link: Extract<HistoryLink, { kind: 'archive' }>,
    before: number,
    signal: AbortSignal,
    ready: (signal: AbortSignal) => Promise<void>,
  ): Promise<AgentContextPages> {
    const archive = this.options.links?.archive;
    if (!archive) throw new HistoryError('history_unavailable');
    const n = link.message;
    const page = async (query: { from?: number; before?: number; limit: number }) => {
      // An offsets rebuild may use the worker: no owner request may wait.
      await ready(signal);
      try {
        return await archive.page(profile, link.uuid, query);
      } catch (error) {
        if (isHistoryError(error) && error.code === 'history_archive_missing')
          throw new AgentLinkGone();
        throw error;
      }
    };
    if (n === null) {
      const later = await page({ from: 1, limit: AGENT_ARCHIVE_PAGE });
      return { source: 'archive', link, earlier: null, later };
    }
    const earlier = before === 0 ? null : await page({ before: n, limit: AGENT_ARCHIVE_PAGE });
    if (earlier !== null && earlier.total < n) throw new AgentLinkGone();
    const later = await page({ from: n, limit: AGENT_ARCHIVE_PAGE });
    if (later.total < n) throw new AgentLinkGone();
    return { source: 'archive', link, earlier, later };
  }

  /**
   * The owner's requests of `profile` that wait now: owner searches admitted
   * and not started, and owner resolves in flight. Counted from the sets, so
   * no counter can drift. Agent work never counts, or a context call would
   * wait behind itself.
   */
  private ownerWaiting(profile: string): number {
    let count = 0;
    for (const search of this.searches)
      if (
        search.lane === 'owner' &&
        search.profile === profile &&
        !search.started &&
        !search.answered
      )
        count += 1;
    for (const work of this.links)
      if (work.lane === 'owner' && work.profile === profile && work.controller !== null) count += 1;
    return count;
  }

  /**
   * An owner request of `profile` arrived: an agent search handed in and not
   * started steps back to the gate, keeping its clock. One started is
   * cancelled, and the worker ends it at its next check. An agent lookup is
   * never yielded: it reads a few lines.
   */
  private yieldAgents(profile: string): void {
    for (const search of [...this.searches]) {
      if (search.lane !== 'agent' || search.profile !== profile || search.answered) continue;
      if (search.started) this.cancel(search, busy());
      else if (search.handed) search.yield?.();
    }
  }

  /**
   * The gate with its own wait clock: `history_busy` past the bound, the
   * signal's end otherwise. Clears its timer either way.
   */
  private gated(profile: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new HistoryError('history_worker_cancelled'));
    const controller = new AbortController();
    let late = false;
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    let timer: unknown = this.clock.setTimeout(() => {
      timer = null;
      late = true;
      controller.abort();
    }, this.options.waitMs ?? HISTORY_READ_WAIT_MS);
    return this.gate
      .ready(profile, controller.signal)
      .catch((error: unknown) => {
        if (late && !signal.aborted) throw busy();
        throw error;
      })
      .finally(() => {
        if (timer !== null) this.clock.clearTimeout(timer);
        timer = null;
        signal.removeEventListener('abort', onAbort);
      });
  }

  private track(
    profile: string,
    controller: AbortController | null,
    lane: 'owner' | 'agent' = 'owner',
  ): { work: LinkWork; settle: () => void } {
    let settle!: () => void;
    const work: LinkWork = {
      profile,
      lane,
      controller,
      reason: null,
      done: new Promise<void>((resolve) => (settle = resolve)),
    };
    this.links.add(work);
    return { work, settle };
  }

  /** Stops a resolve: it answers `error`, and its signal ends whatever it waits on. */
  private stop(work: LinkWork, error: Error): void {
    if (!work.controller) return;
    work.reason ??= error;
    work.controller.abort();
  }

  /**
   * Waits for a resolve's slot: `history_busy` past the wait bound, the
   * stop's reason when its signal ends. Clears its timer either way.
   */
  private slotReady(slot: ReadSlot, signal: AbortSignal): Promise<void> {
    if (slot.running) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let timer: unknown = null;
      const done = (error: Error | null) => {
        if (timer !== null) this.clock.clearTimeout(timer);
        timer = null;
        signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve();
      };
      const onAbort = () => done(new HistoryError('history_worker_cancelled'));
      timer = this.clock.setTimeout(() => {
        timer = null;
        done(busy());
      }, this.options.waitMs ?? HISTORY_READ_WAIT_MS);
      signal.addEventListener('abort', onAbort, { once: true });
      slot.ready.then(
        () => done(null),
        (error: unknown) => done(error instanceof Error ? error : busy()),
      );
    });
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
        lane: 'owner',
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
        this.gate.wake(profile);
      };
      this.searches.add(search);
      // The owner's search goes first: queued agent searches step back.
      this.yieldAgents(profile);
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
                this.gate.wake(profile);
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
    else {
      search.slot.release();
      // An agent search may wait at the gate, which its signal ends.
      if (search.lane === 'agent') search.controller.abort();
    }
    if (search.lane === 'owner') this.gate.wake(search.profile);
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
    this.limits.forget(profile);
    this.gate.refuse(profile, () => new HistoryError('history_worker_draining'));
    this.passWaits.refuse(profile, () => new HistoryError('history_worker_draining'));
    this.stopWaiting(
      (search) => search.profile === profile,
      () => new HistoryError('history_worker_draining'),
    );
    const links = [...this.links].filter((work) => work.profile === profile);
    for (const work of links) this.stop(work, new HistoryError('history_worker_draining'));
    await Promise.all([
      ...[...this.searches].filter((search) => search.profile === profile).map((s) => s.done),
      ...links.map((work) => work.done),
    ]);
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
    this.passWaits.refuse(null, busy);
    this.stopWaiting(() => true, busy);
    for (const work of this.links) this.stop(work, busy());
    this.gate.refuse(null, busy);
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
    this.passWaits.refuse(null, busy);
    for (const search of [...this.searches]) this.cancel(search, busy());
    for (const work of this.links) this.stop(work, busy());
    this.gate.refuse(null, busy);
    await Promise.all([
      ...[...this.searches].map((search) => search.done),
      ...[...this.links].map((work) => work.done),
    ]);
  }

  /** Counts only, for tests. */
  inspect(): { searches: number; keys: number; slots: number } {
    return { searches: this.searches.size, keys: this.byKey.size, slots: this.slots.size };
  }

  /** Resolves and conversation pages in flight, and resolve slot keys held. For tests (M9b). */
  inspectLinks(): { links: number; slots: number } {
    return { links: this.links.size, slots: this.resolveSlots.size };
  }

  /** Agent requests waiting for an index pass (F1). Counts only, for tests. */
  inspectPassWaits(): number {
    return this.passWaits.size;
  }

  /** The agent lane's slot keys, gate waiters and rate entries held. For tests (M12b). */
  inspectAgents(): { slots: number; waiters: number; limits: number } {
    return { slots: this.agentSlots.size, waiters: this.gate.size, limits: this.limits.size() };
  }

  private drain(timeoutMs: number): Promise<void> {
    const running = Promise.all([
      ...[...this.searches].map((search) => search.done),
      ...[...this.links].filter((work) => work.controller !== null).map((work) => work.done),
    ]).then(() => {});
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

/**
 * Where a link to a past chat opens now (memory and history M9b, roadmap D12,
 * SPEC §6 "History links"). The daemon's thread reads its own database and
 * passes messages: the index is read only by the worker's
 * `history-index-lookup`, and only inside a demand window.
 *
 * A chat link:
 * 1. The conversation (`getByRef`). None, a missing one, or one the index's
 *    source rules refuse is `moved` before any worker task.
 * 2. `demand`. Without a window the answer is `history_busy` and the worker
 *    receives nothing.
 * 3. The lookup. A hit is the target: the conversation's placement, chosen as
 *    search chooses it, or the conversation itself.
 * 4. On `absent`, `prioritise` catches that one source up through the index
 *    builder, never with slices of its own, then the lookup runs once more.
 *    `caught_up` and still `absent`, or `not_a_source`, is `moved`.
 * 5. `not_done` is `history_busy`. `unavailable` is `history_unavailable`.
 *
 * `moved` is said only when Puddle positively knows: no indexed message with
 * that record uuid in this conversation. A record that holds only thinking or
 * a tool call has no row, so a hand-typed link to it is `moved` too.
 *
 * An archive link reads one message with the archive service's bounded page
 * read, exactly what the archive page route would open. Admission is the
 * caller's (`search-service.ts`): this module holds none. Nothing here logs
 * or puts a ref, a uuid, a title or a path into an error.
 */
import type { HistoryLink, HistoryResolveResponse } from '@puddle/shared';
import type { z } from 'zod';
import type { AgentConversation } from '../db/stores/conversations.js';
import { HISTORY_READ_WAIT_MS, type HistoryArchive } from './archive/service.js';
import { HistoryError, isHistoryError } from './errors.js';
import type { PriorityWord } from './index/builder.js';
import { chatSourceRefusal, type ChatSourceRules } from './index/sources.js';
import { realHistoryClock, type HistoryClock } from './worker/host.js';
import type { HistoryWorkers } from './worker/pool.js';
import { indexLookupContract } from './worker/tasks/index-contracts.js';

/** How long a resolve lets the builder catch one source up. */
export const RESOLVE_PRIORITY_MS = 10_000;

export interface HistoryResolverOptions {
  profilesDir: string;
  workers: Pick<HistoryWorkers, 'run'>;
  index: {
    demand(profile: string, options?: { now?: boolean; repass?: boolean }): boolean;
    prioritise(
      profile: string,
      conversationId: number,
      timeoutMs: number,
      signal?: AbortSignal,
    ): Promise<PriorityWord>;
  };
  conversations: {
    getByRef(profileId: string, agentType: string, ref: string): AgentConversation | undefined;
  };
  /** The index's source rules, on the daemon's thread: no file system call. */
  rules: ChatSourceRules;
  sessions: {
    linkedPlacements(
      profileId: string,
      conversationIds: readonly number[],
    ): Map<number, { project: string; session: string }>;
  };
  archive: Pick<HistoryArchive, 'page'>;
  clock?: HistoryClock;
  waitMs?: number;
}

const MOVED: HistoryResolveResponse = { result: 'moved' };
const busy = () => new HistoryError('history_busy');
const unavailable = () => new HistoryError('history_unavailable');

type Lookup = { result: 'hit'; cursor: string } | { result: 'absent' } | { result: 'unavailable' };

export class HistoryResolver {
  private readonly clock: HistoryClock;

  constructor(private readonly options: HistoryResolverOptions) {
    this.clock = options.clock ?? realHistoryClock;
  }

  /**
   * Where `link` opens in `profile`, whose row and the link's profile the
   * caller checked. `signal` ends the resolve: nothing more is sent to the
   * worker and `demand` is not called again.
   */
  async resolve(
    profile: string,
    link: HistoryLink,
    signal?: AbortSignal,
  ): Promise<HistoryResolveResponse> {
    return link.kind === 'chat'
      ? this.chat(profile, link, signal)
      : this.archive(profile, link, signal);
  }

  private async chat(
    profile: string,
    link: Extract<HistoryLink, { kind: 'chat' }>,
    signal: AbortSignal | undefined,
  ): Promise<HistoryResolveResponse> {
    const conversation = this.options.conversations.getByRef(profile, link.agent, link.ref);
    if (!conversation || conversation.missing) return MOVED;
    // The rules search's sources follow: a link must not open what search never shows.
    const refused = chatSourceRefusal(
      { agent: conversation.agent_type, cwd: conversation.native_cwd },
      profile,
      this.options.rules,
    );
    if (refused !== null) return MOVED;
    stopped(signal);
    if (!this.options.index.demand(profile)) throw busy();
    const input = {
      profilesDir: this.options.profilesDir,
      profile,
      conversation: String(conversation.id),
      agent: conversation.agent_type,
      ref: conversation.agent_session_ref,
      record: link.message,
    };
    let found = await this.lookup(profile, input, signal);
    if (found.result === 'absent') {
      stopped(signal);
      const word = await this.options.index.prioritise(
        profile,
        conversation.id,
        RESOLVE_PRIORITY_MS,
        signal,
      );
      stopped(signal);
      if (word === 'not_a_source') return MOVED;
      if (word === 'not_done') throw busy();
      if (word === 'unavailable') throw unavailable();
      // The builder caught the source up: its window is open, the lookup reads it.
      if (!this.options.index.demand(profile)) throw busy();
      found = await this.lookup(profile, input, signal);
      if (found.result === 'absent') return MOVED;
    }
    if (found.result === 'unavailable') throw unavailable();
    const placement = this.options.sessions
      .linkedPlacements(profile, [conversation.id])
      .get(conversation.id);
    return {
      result: 'target',
      target: placement
        ? {
            kind: 'session',
            project: placement.project,
            session: placement.session,
            cursor: found.cursor,
          }
        : {
            kind: 'conversation',
            agent: conversation.agent_type,
            ref: conversation.agent_session_ref,
            cursor: found.cursor,
          },
    };
  }

  /**
   * The transcript cursor of a chat link's message, for an agent's context
   * read (M12b). It is `chat()`'s first half with one lookup: never
   * `prioritise`, so an agent never makes the index catch a source up ahead
   * of the owner's work, and the demand starts a pass only under the agent
   * rule (S9 as amended by F1). `ready`
   * waits until no owner request of the profile waits. Null when the
   * conversation is gone, refused, or the record is not indexed now.
   */
  async cursor(
    profile: string,
    link: Extract<HistoryLink, { kind: 'chat' }>,
    signal: AbortSignal,
    options: { ready: (signal: AbortSignal) => Promise<void> },
  ): Promise<{ cursor: string; conversation: AgentConversation } | null> {
    const conversation = this.options.conversations.getByRef(profile, link.agent, link.ref);
    if (!conversation || conversation.missing) return null;
    const refused = chatSourceRefusal(
      { agent: conversation.agent_type, cwd: conversation.native_cwd },
      profile,
      this.options.rules,
    );
    if (refused !== null) return null;
    stopped(signal);
    if (!this.options.index.demand(profile, { repass: false })) throw busy();
    await options.ready(signal);
    const found = await this.lookup(
      profile,
      {
        profilesDir: this.options.profilesDir,
        profile,
        conversation: String(conversation.id),
        agent: conversation.agent_type,
        ref: conversation.agent_session_ref,
        record: link.message,
      },
      signal,
    );
    if (found.result === 'unavailable') throw unavailable();
    if (found.result === 'absent') return null;
    return { cursor: found.cursor, conversation };
  }

  /**
   * One lookup in the worker. One the worker has not started
   * `HISTORY_READ_WAIT_MS` after it was handed in is withdrawn: `history_busy`.
   */
  private lookup(
    profile: string,
    input: z.infer<typeof indexLookupContract.input>,
    signal: AbortSignal | undefined,
  ): Promise<Lookup> {
    stopped(signal);
    const controller = new AbortController();
    let late = false;
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let timer: unknown = this.clock.setTimeout(() => {
      timer = null;
      late = true;
      controller.abort();
    }, this.options.waitMs ?? HISTORY_READ_WAIT_MS);
    const clear = () => {
      if (timer === null) return;
      this.clock.clearTimeout(timer);
      timer = null;
    };
    return this.options.workers
      .run(profile, indexLookupContract, input, {
        signal: controller.signal,
        onStart: clear,
      })
      .then(
        (reply): Lookup => reply,
        (error: unknown) => {
          if (late && !signal?.aborted) throw busy();
          throw error;
        },
      )
      .finally(() => {
        clear();
        signal?.removeEventListener('abort', onAbort);
      });
  }

  private async archive(
    profile: string,
    link: Extract<HistoryLink, { kind: 'archive' }>,
    signal: AbortSignal | undefined,
  ): Promise<HistoryResolveResponse> {
    // D5: a link click opens the window. This branch does not need the index.
    this.options.index.demand(profile);
    stopped(signal);
    let total: number;
    try {
      const page = await this.options.archive.page(profile, link.uuid, {
        from: link.message ?? 1,
        limit: 1,
      });
      total = page.total;
    } catch (error) {
      if (isHistoryError(error) && error.code === 'history_archive_missing') return MOVED;
      throw error;
    }
    if (link.message !== null && total < link.message) return MOVED;
    return {
      result: 'target',
      target: { kind: 'archive', uuid: link.uuid, message: link.message },
    };
  }
}

/** A resolve whose signal ended sends nothing more. */
function stopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new HistoryError('history_worker_cancelled');
}

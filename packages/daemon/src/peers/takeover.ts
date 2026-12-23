/**
 * The owner taking over a chat another chat started, and handing it back
 * (peer agents X17, roadmap 3.12 and D21).
 *
 * The owner's free input to the child, or his Resume, takes it over. The
 * takeover is stored on its `peer_links` row first, then the child's grant is
 * revoked (grant rule 7 refuses a new one), then its open ask settles
 * `owner_took_over` in Puddle only: his own input ends the turn, so nothing
 * more is written to the child. All of it runs in one tick, with no await, so
 * no ask or grant check can slip in between.
 *
 * An answer to a question the child waits on is not a takeover: typing while
 * the child probably waits on its owner, or an answer through
 * `prompt/answer`, keeps the caller's control and its grant. The open ask
 * keeps the wait, so the human input that may end its turn reads
 * `owner_answered`. A Resume is never an answer.
 *
 * Hand back clears the takeover and rotates the grant, so the child is scoped
 * again. Events carry ids only, never input.
 */
import { PEER_HAND_BACK_REFUSAL } from '@puddle/shared';
import type { EventStore } from '../db/stores/events.js';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { ApiError } from '../http/errors.js';
import type { PeerGrants } from '../security/peer-grants.js';
import type { PeerAsks } from './asks.js';

export interface PeerTakeoverDeps {
  links: Pick<PeerLinkStore, 'get' | 'markTakenOver' | 'clearTakenOver'>;
  asks: Pick<PeerAsks, 'ownerTookOver' | 'ownerAnswered' | 'store'>;
  grants: Pick<PeerGrants, 'chatChanged'>;
  events: Pick<EventStore, 'record'>;
  sessions: Pick<SessionStore, 'get'>;
  /** Whether the adapter reports an open prompt on the chat (X29). */
  pendingPrompt?: (sessionId: string) => boolean;
  runtimes: Pick<RuntimeStore, 'ownerOf'>;
  /** Whether a runtime holds an automated turn that has not settled. */
  unsettledTurn: (runtimeId: string) => boolean;
  now?: () => number;
}

export type PeerTakeoverBy = 'input' | 'resume';

/** What the session service calls: the owner's input, Resume, answer and hand back. */
export type PeerTakeoverHooks = Pick<
  PeerTakeover,
  'ownerInput' | 'ownerResume' | 'ownerAnswered' | 'handBack'
>;

export class PeerTakeover {
  private readonly now: () => number;

  constructor(private readonly deps: PeerTakeoverDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * The owner typed into the chat's agent terminal. While the child probably
   * waits on him it is an answer (D21). Otherwise the first keystroke takes
   * the chat over. Returns whether this call took it over.
   */
  ownerInput(chatId: string): boolean {
    if (!this.started(chatId)) return false;
    if (this.waits(chatId)) {
      this.deps.asks.ownerAnswered(chatId);
      return false;
    }
    return this.takeOver(chatId, 'input');
  }

  /** The owner pressed Resume on the chat: always a takeover. */
  ownerResume(chatId: string): boolean {
    if (!this.started(chatId)) return false;
    return this.takeOver(chatId, 'resume');
  }

  /** The owner answered the chat's prompt through `prompt/answer`: never a takeover. */
  ownerAnswered(chatId: string): void {
    this.deps.asks.ownerAnswered(chatId);
  }

  /**
   * The owner hands the chat back to its caller. 409 `peer_no_caller` when no
   * other chat started it. Returns whether a takeover was cleared: a chat not
   * taken over changes nothing.
   */
  handBack(chatId: string): boolean {
    const link = this.deps.links.get(chatId);
    if (link === null || link.caller_session_id === null)
      throw ApiError.conflict(PEER_HAND_BACK_REFUSAL.code, PEER_HAND_BACK_REFUSAL.message);
    if (!this.deps.links.clearTakenOver(chatId)) return false;
    this.rotate(chatId);
    this.event(chatId, link.caller_session_id, 'peer_returned', {});
    return true;
  }

  /** A chat another chat started that the owner has not taken over yet. */
  private started(chatId: string): boolean {
    const link = this.deps.links.get(chatId);
    return link !== null && link.caller_session_id !== null && link.owner_took_over_at === null;
  }

  /**
   * Whether the child probably waits on its owner: an open prompt, or the idle
   * status while a turn has not ended, as the ask read it (`waiting_owner`,
   * or idle after a read saw it working) or as its runtime holds it.
   */
  private waits(chatId: string): boolean {
    if (this.deps.pendingPrompt?.(chatId) === true) return true;
    let status: string;
    try {
      status = this.deps.sessions.get(chatId).status;
    } catch {
      return false;
    }
    if (status !== 'waiting_input') return false;
    const row = this.deps.asks.store.openOn(chatId);
    if (
      row !== null &&
      row.turn !== null &&
      (row.status === 'waiting_owner' || row.child_busy === 1)
    )
      return true;
    const owner = this.deps.runtimes.ownerOf(chatId);
    return (
      owner !== null &&
      owner.active_session_id === chatId &&
      this.deps.unsettledTurn(owner.runtime_id)
    );
  }

  private takeOver(chatId: string, by: PeerTakeoverBy): boolean {
    if (!this.deps.links.markTakenOver(chatId, new Date(this.now()))) return false;
    // The token dies now: the rotation revokes before it queues a check, and
    // that check reads the stored takeover (grant rule 7).
    this.rotate(chatId);
    this.deps.asks.ownerTookOver(chatId);
    const callerId = this.deps.links.get(chatId)?.caller_session_id ?? null;
    if (callerId !== null) this.event(chatId, callerId, 'peer_taken_over', { by });
    return true;
  }

  private rotate(chatId: string): void {
    void this.deps.grants.chatChanged(chatId).catch(() => {
      // The revocation is synchronous: only the fresh check can fail.
    });
  }

  private event(chatId: string, callerId: string, type: string, payload: object): void {
    try {
      this.deps.events.record(chatId, type, { ...payload, caller_id: callerId });
      this.deps.events.record(callerId, type, { ...payload, chat_id: chatId });
    } catch {
      // The link row is the record. A lost event changes no outcome.
    }
  }
}

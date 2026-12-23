/**
 * Quiet notifications for peer asks (peer agents X17, roadmap 3.12). A child's
 * turn that ends because a peer ask finished raises no idle notification, or
 * every relay would ping the owner. The runtime notifier asks `quiet` before
 * it reads a preview: a quiet attention is claimed and never told. Every other
 * notification of a chat another chat started names that chat (`preview`).
 *
 * Quiet needs all of these, read in one tick from what is stored:
 * - The attention is `waiting_input` of an agent chat with no usage limit.
 * - Another chat started it and the owner has not taken it over.
 * - The adapter reports no open prompt.
 * - The last ask sent to it on this runtime ran in the attention's segment,
 *   and its retained turn result is `completed`, `failed` or `cancelled`. A
 *   turn the owner's input ended is not quiet.
 * - The attention came at or after the ask, and no later than its settle
 *   plus a short grace, so a later turn of the owner's own still notifies.
 *
 * Nothing here writes, waits or keeps state, and no preview text is logged.
 */
import type { NotificationContent, Session } from '@puddle/shared';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import type { PeerTurnStore } from '../db/stores/peer-turns.js';
import type { PendingRuntimeAttention } from '../db/stores/runtime-attention.js';
import type { RuntimeObservationStore } from '../db/stores/runtime-observations.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { notificationSnippet, notificationTitle } from '../sessions/notification-content.js';

/** How long after an ask settles its turn's idle attention may still arrive. */
export const PEER_QUIET_GRACE_MS = 10_000;

const QUIET_RESULTS = new Set(['completed', 'failed', 'cancelled']);

export interface PeerAttentionDeps {
  links: Pick<PeerLinkStore, 'get'>;
  asks: Pick<PeerTurnStore, 'lastSentOn'>;
  turns: Pick<RuntimeObservationStore, 'turn'>;
  sessions: Pick<SessionStore, 'get'>;
  /** Whether the adapter reports an open prompt on the chat. */
  pendingPrompt?: (sessionId: string) => boolean;
}

/** What the runtime notifier asks of peer chats. */
export type PeerAttentionHooks = Pick<PeerAttention, 'quiet' | 'preview'>;

export class PeerAttention {
  constructor(private readonly deps: PeerAttentionDeps) {}

  /** Whether this attention only says a peer ask's turn ended. */
  quiet(session: Session, row: PendingRuntimeAttention): boolean {
    const attention = row.attention;
    if (attention.reason !== 'waiting_input' || session.kind !== 'agent') return false;
    if ((session.limit_reached_at ?? null) !== null) return false;
    const link = this.deps.links.get(session.id);
    if (link === null || link.caller_session_id === null || link.owner_took_over_at !== null)
      return false;
    if (this.deps.pendingPrompt?.(session.id) === true) return false;
    const ask = this.deps.asks.lastSentOn(row.runtimeId, session.id);
    if (ask === null || ask.turn === null || ask.segment_id !== attention.segment_id) return false;
    const result = this.deps.turns.turn(row.runtimeId, ask.turn);
    if (result === null || !QUIET_RESULTS.has(result.status)) return false;
    const at = Date.parse(attention.created_at);
    if (!(at >= Date.parse(ask.created_at))) return false;
    return ask.settled_at === null || at <= Date.parse(ask.settled_at) + PEER_QUIET_GRACE_MS;
  }

  /** The content with the starting chat named, within the usual body bound. */
  preview(session: Session, content: NotificationContent): NotificationContent {
    const link = this.deps.links.get(session.id);
    if (link === null || link.caller_session_id === null) return content;
    let caller: Session;
    try {
      caller = this.deps.sessions.get(link.caller_session_id);
    } catch {
      return content;
    }
    return {
      ...content,
      body: notificationSnippet(`Peer of "${notificationTitle(caller)}": ${content.body}`),
    };
  }
}

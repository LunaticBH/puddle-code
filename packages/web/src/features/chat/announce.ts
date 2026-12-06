import type { ChatStoreSnapshot } from './state/chat-store';

/** What the chat's polite live region says (roadmap chat-mode 3.7). */
export const CHAT_ANNOUNCEMENTS = Object.freeze({
  replied: 'Claude replied',
  limit: 'Usage limit reached',
});

/** What was last seen, so each reply and each limit is announced once. */
export interface ChatAnnounceState {
  /** The newest entry when the chat last settled on a complete reply, or was first shown. */
  newest: string | null;
  /** A usage limit was showing. */
  limit: boolean;
  /** The window the baseline was taken from: the store's generation and conversation. */
  generation: number;
  ref: string | null;
}

export interface ChatAnnouncement {
  state: ChatAnnounceState | null;
  text: string | null;
}

/**
 * What to announce for a new snapshot. "Claude replied" once for each reply
 * that completes while the chat is open: the window reaches the end, the
 * newest entry is Claude's text and no tool call is still open. "Usage limit
 * reached" once each time a limit appears. The first shown snapshot sets the
 * baseline and announces nothing, so opening a chat is never news. A window
 * the newest page replaced (a reset, a native switch, the Latest action) sets
 * the baseline again in the same way: its newest entry is old, not a reply
 * that just arrived. Pure, so it is tested without a DOM.
 */
export function chatAnnouncement(
  previous: ChatAnnounceState | null,
  snapshot: ChatStoreSnapshot,
): ChatAnnouncement {
  if (snapshot.status !== 'ready') return { state: previous, text: null };
  const newest = snapshot.entries.at(-1);
  const tail = snapshot.tail;
  const limit = tail?.last_error?.error === 'rate_limit';
  const settled =
    snapshot.atEnd &&
    newest?.kind === 'message' &&
    newest.role === 'assistant' &&
    tail?.last_kind === 'assistant_text' &&
    tail.open_tools.length === 0;
  const current = { generation: snapshot.generation, ref: snapshot.ref };
  if (
    previous === null ||
    previous.generation !== current.generation ||
    previous.ref !== current.ref
  )
    return { state: { newest: newest?.id ?? null, limit, ...current }, text: null };
  if (limit && !previous.limit)
    return {
      state: { newest: previous.newest, limit, ...current },
      text: CHAT_ANNOUNCEMENTS.limit,
    };
  if (settled && newest.id !== previous.newest)
    return { state: { newest: newest.id, limit, ...current }, text: CHAT_ANNOUNCEMENTS.replied };
  return { state: { newest: previous.newest, limit, ...current }, text: null };
}

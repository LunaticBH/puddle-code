import { CHAT_PANE_TEXT } from '../../chat/presentation';
import { CHAT_STORE_MESSAGES, type ChatStoreSnapshot } from '../../chat/state/chat-store';
import { SUBAGENT_TEXT } from '../../chat/subagent';
import type { LinksState } from '../archive/availability';
import type { ConversationFailure } from './store';

export type { ConversationFailure } from './store';

/**
 * The read-only conversation view's own wording (memory and history M10b).
 * None of it names a terminal or "this chat": the view has neither. Only
 * `loading` and `olderFailed` repeat the chat's words.
 */
export const CONVERSATION_LINES = Object.freeze({
  loading: CHAT_PANE_TEXT.loading,
  empty: 'This conversation has no messages.',
  pending: 'This conversation is still being read. Try again in a moment.',
  notFound: 'Puddle cannot show this conversation. It is gone, or it is not one Puddle reads.',
  busy: 'Puddle is busy reading history. Try again in a moment.',
  unavailable: 'This conversation cannot be read right now.',
  failed: 'This conversation could not be loaded.',
  gone: 'This conversation can no longer be read. What is shown may be out of date.',
  olderFailed: CHAT_STORE_MESSAGES.olderFailed,
  newerFailed: 'Newer messages could not be loaded.',
  remote: 'Past conversations open only on a local or SSH connection.',
  oldHost: 'Update the host to read this conversation here.',
  invalid: 'This is not a conversation Puddle can open.',
  subagent: SUBAGENT_TEXT.conversation,
  revealChanged:
    'This conversation has changed since that message was found, so it did not open there.',
  revealBusy: 'This conversation cannot be read right now, so it did not open at that message.',
  revealFailed: 'This conversation could not be opened at that message.',
  noChat: 'This conversation has no chat in Puddle.',
  openChat: 'Open the chat',
  back: 'Back',
  readOnly: 'Read only',
});

/** `invalid` for a path the view refuses, a links state, or `ready` once the store exists. */
export type ConversationState = 'invalid' | LinksState | 'ready';

export interface ConversationWording {
  notice: string | null;
  error: string | null;
  retry: boolean;
}

const L = CONVERSATION_LINES;

function historyBusy(failure: ConversationFailure | null): boolean {
  return failure?.status === 503 && failure.code === 'history_busy';
}

/** A failure with nothing shown: busy, any other 503, or anything else. */
function emptyFailure(failure: ConversationFailure | null): string {
  if (historyBusy(failure)) return L.busy;
  if (failure?.status === 503) return L.unavailable;
  return L.failed;
}

/** The store's fixed text while messages are shown, by equality. Nothing maps to itself. */
function shownError(error: string | null, failure: ConversationFailure | null): string | null {
  switch (error) {
    case null:
      return null;
    case CHAT_STORE_MESSAGES.olderFailed:
      return L.olderFailed;
    case CHAT_STORE_MESSAGES.newerFailed:
      return L.newerFailed;
    case CHAT_STORE_MESSAGES.busy:
      return historyBusy(failure) ? L.busy : L.unavailable;
    case CHAT_STORE_MESSAGES.unavailable:
    case CHAT_STORE_MESSAGES.unsupported:
      return L.gone;
    default:
      return L.failed;
  }
}

export function conversationWording({
  state,
  snapshot,
  lastFailure,
}: {
  state: ConversationState;
  snapshot: ChatStoreSnapshot;
  lastFailure: ConversationFailure | null;
}): ConversationWording {
  const quiet = (notice: string, retry = false): ConversationWording => ({
    notice,
    error: null,
    retry,
  });
  switch (state) {
    case 'invalid':
      return quiet(L.invalid);
    case 'remote':
      return quiet(L.remote);
    case 'old':
      return quiet(L.oldHost);
    case 'unknown':
      return quiet(L.loading);
    case 'failed':
      return quiet(L.failed, true);
    case 'yes':
    case 'ready':
      break;
  }
  if (snapshot.entries.length > 0)
    return { notice: null, error: shownError(snapshot.error, lastFailure), retry: false };
  switch (snapshot.status) {
    case 'idle':
    case 'loading':
      return quiet(L.loading);
    case 'pending':
      return quiet(L.pending, true);
    case 'unavailable':
      return quiet(L.notFound);
    case 'error':
      return quiet(emptyFailure(lastFailure), true);
    case 'ready':
      return quiet(L.empty);
  }
}

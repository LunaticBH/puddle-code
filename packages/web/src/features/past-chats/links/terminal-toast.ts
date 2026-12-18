import { PAST_CHAT_LINK_LINES } from './messages';
import type { PastChatLinkStatus } from './opener-core';

/** The one toast id of the terminals' links: each toast replaces the last. */
export const TERMINAL_LINK_TOAST_ID = 'past-chat-link';

/** What the terminals' toast shows for one opener status. */
export interface TerminalLinkToast {
  message: string;
  /** `Infinity` while Puddle is still looking, else sonner's default. */
  duration: number | undefined;
  /** The action's label, for `moved` only. */
  action: string | null;
}

/**
 * The toast a terminal link's status shows (memory and history M10e). A
 * terminal has no line under the link, so the terminals' opener says what
 * happened to the asking in a toast, with M10c's own lines.
 */
export function terminalLinkToast(status: PastChatLinkStatus | null): TerminalLinkToast | null {
  if (status === null) return null;
  return {
    message: PAST_CHAT_LINK_LINES[status.kind],
    duration: status.kind === 'looking' ? Infinity : undefined,
    action: status.kind === 'moved' ? PAST_CHAT_LINK_LINES.openConversation : null,
  };
}

import { PAST_CHAT_LINK_LINES } from './messages';
import type { PastChatLinkStatus } from './opener-core';

/** The prefix of the terminals' toast ids. */
export const TERMINAL_LINK_TOAST_ID = 'past-chat-link';

/** Every id `createTerminalLinkToasts` hands out, so none is ever used twice. */
let showings = 0;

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

/** The toaster the terminals' toast is shown on (sonner's `toast` in the app). */
export interface TerminalLinkToastSurface {
  /** Shows or replaces toast `id`. `closed` runs when the toaster closes it itself. */
  show(id: string, toast: TerminalLinkToast, closed: () => void): void;
  dismiss(id: string): void;
}

/**
 * The terminals' one toast at a time (M10e review). A status that changes
 * replaces the showing toast in place. Once a toast is dismissed or closed by
 * the toaster its id is never shown again: sonner applies a dismissal frames
 * later, and a toast shown again under that id within those frames vanished
 * with it, as when another link is clicked while one is looked up.
 */
export function createTerminalLinkToasts(surface: TerminalLinkToastSurface): {
  update(status: PastChatLinkStatus | null): void;
  close(): void;
} {
  let shown: string | null = null;
  const close = () => {
    if (shown === null) return;
    surface.dismiss(shown);
    shown = null;
  };
  return {
    update(status) {
      const toast = terminalLinkToast(status);
      if (toast === null) {
        close();
        return;
      }
      const id = (shown ??= `${TERMINAL_LINK_TOAST_ID}-${(showings += 1)}`);
      surface.show(id, toast, () => {
        if (shown === id) shown = null;
      });
    },
    close,
  };
}

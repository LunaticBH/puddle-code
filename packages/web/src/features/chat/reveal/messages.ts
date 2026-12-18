/**
 * Every line a chat reveal can show (memory and history M10a). Each is true
 * whoever started the reveal: a search hit, a link or another window. The
 * pane reads a line through one lookup (`ChatReader`), so a view that words
 * these differently replaces them in one place.
 */
export const CHAT_REVEAL_LINES = Object.freeze({
  changed: 'This chat has changed since that message was found, so it did not open there.',
  busy: 'This chat cannot be read right now, so it did not open at that message.',
  failed: 'This chat could not be opened at that message.',
  /** Announced only, once the message is on screen. */
  shown: 'Showing the requested message.',
  /** A toast only: the session opens as a terminal. */
  terminal: 'This chat can only be shown as a terminal here, so it did not open at that message.',
  /**
   * A toast only, in the source window: another desktop window handles the
   * session and this shell cannot pass the reveal on (memory and history M10d).
   */
  notCarried:
    'The other window did not jump to the message, because this desktop app cannot pass it on. Update the desktop app to jump.',
});

/** The lines a pane shows in its Latest band, by the value of `data-chat-reveal-line`. */
export type ChatRevealLineKey = 'changed' | 'busy' | 'failed';

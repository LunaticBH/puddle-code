import type { PeerAskReason } from '@puddle/shared';

/**
 * The texts only the Codex control ends an exact turn with (peer agents X38,
 * D31). A retained result carries them as its `error`, and the Codex adapter's
 * `turnFailureReasons` maps each to the reason a peer ask reports. The
 * provider-neutral texts are in `agents/turn-errors.ts`.
 *
 * Never change a value: an older pinned owner still writes the text it was
 * built with.
 */
export const CODEX_TURN_ERRORS = Object.freeze({
  /** The bridge bound another thread under a running ask. */
  conversationChanged: 'The agent changed its native conversation',
  /** The bridge's control connection closed under a running ask. */
  controlClosed: 'The agent control connection closed',
  /**
   * The Codex terminal sent a turn or navigation request of its own: human
   * input, or the terminal acting by itself, as in real run 1 where nobody
   * typed. Not the shared human input text, so it is never a takeover.
   */
  inputInterrupted: 'Human or native input interrupted the automated turn',
  /** The control's turn buffer allowance was spent. */
  turnBufferCapacity: 'Agent turn buffer capacity exhausted',
  /** The control's unanswered request allowance was spent. */
  requestCapacity: 'Agent unanswered request capacity exhausted',
  /** The app-server refused `turn/start` with no message of its own. */
  rejected: 'Agent rejected the turn',
  /** Events before the turn's identity was known overran their bound. */
  eventBuffer: 'Agent reply exceeded the bounded event buffer',
  /** The early event metadata allowance was spent. */
  metadataCapacity: 'Agent reply metadata capacity exhausted',
  /** A completed turn whose final reply was missing or over its bound. */
  noFinalReply: 'The completed turn has no bounded final reply',
} as const);

const REASONS: Record<keyof typeof CODEX_TURN_ERRORS, PeerAskReason> = {
  conversationChanged: 'conversation_changed',
  controlClosed: 'control_lost',
  inputInterrupted: 'input_interrupted',
  turnBufferCapacity: 'capacity',
  requestCapacity: 'capacity',
  rejected: 'agent_failed',
  eventBuffer: 'reply_too_large',
  metadataCapacity: 'capacity',
  noFinalReply: 'no_reply',
};

/**
 * The Codex adapter's `turnFailureReasons`: each Codex text and the reason a
 * peer ask reports for it (X38). A text the app-server sends, such as a
 * refusal message, is none of these and reads as `other`.
 */
export const CODEX_TURN_FAILURE_REASONS: Readonly<Record<string, PeerAskReason>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(REASONS) as Array<keyof typeof CODEX_TURN_ERRORS>).map((key) => [
      CODEX_TURN_ERRORS[key],
      REASONS[key],
    ]),
  ),
);

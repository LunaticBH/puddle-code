/**
 * The reason a failed peer ask reports (peer agents X38, roadmap 3.12, D31).
 * A pure map over a retained turn result's `error`, read only from Puddle's
 * own texts: exact equality with the provider-neutral texts, then with the
 * target adapter's `turnFailureReasons`, then the two Puddle heads `Agent
 * turn ` and `Agent exited without a successful result`, whatever provider
 * text follows them. Anything else, a provider's or a child's text, is
 * `other`. Only a code from `PEER_ASK_REASONS` is ever returned, never text.
 *
 * It holds no text of its own: the texts are the constants the controls end
 * turns with.
 */
import { peerAskReasonSchema, type PeerAskReason } from '@puddle/shared';
import { AGENT_EXITED_PREFIX, AGENT_TURN_PREFIX, TURN_ERRORS } from '../agents/turn-errors.js';

const SHARED: Record<keyof typeof TURN_ERRORS, PeerAskReason> = {
  conversationChanged: 'conversation_changed',
  conversationChangedUnexpectedly: 'conversation_changed',
  conversationEnded: 'agent_ended',
  // An `interrupted` result with this text is the owner's input, which keeps
  // owner_took_over (with the takeover mark) or owner_answered with no
  // reason. With neither, and on any other status, it says the turn was
  // ended by input.
  humanInput: 'input_interrupted',
  promptReplaced: 'prompt_replaced',
  turnFailed: 'agent_failed',
  noReply: 'no_reply',
  interactiveNotReady: 'not_ready',
  notReady: 'not_ready',
  // A peer prompt is normalised and checked before it is sent, so this is not
  // expected. No code of the list names it.
  controlCharacters: 'other',
  cancelled: 'cancelled',
  headlessCancelled: 'cancelled',
  notAcknowledged: 'not_acknowledged',
  terminalClosed: 'agent_ended',
  identityTooLong: 'other',
  replyTooLarge: 'reply_too_large',
  eventTooLarge: 'reply_too_large',
  sendCapacity: 'capacity',
  resultTooLarge: 'reply_too_large',
  providerFailed: 'agent_failed',
  runtimeExited: 'agent_ended',
};

const BY_TEXT: ReadonlyMap<string, PeerAskReason> = new Map(
  (Object.keys(SHARED) as Array<keyof typeof TURN_ERRORS>).map((key) => [
    TURN_ERRORS[key],
    SHARED[key],
  ]),
);

export function peerFailureReason(
  error: string | null | undefined,
  adapterReasons?: Readonly<Record<string, PeerAskReason>>,
): PeerAskReason {
  if (typeof error !== 'string') return 'other';
  const shared = BY_TEXT.get(error);
  if (shared !== undefined) return shared;
  if (adapterReasons !== undefined && Object.hasOwn(adapterReasons, error)) {
    const declared = peerAskReasonSchema.safeParse(adapterReasons[error]);
    return declared.success ? declared.data : 'other';
  }
  if (error.startsWith(AGENT_TURN_PREFIX) || error.startsWith(AGENT_EXITED_PREFIX))
    return 'agent_failed';
  return 'other';
}

import { z } from 'zod';
import { PEER_ASK_LIMITS } from './asks.js';
import { peerRequestIdSchema } from './start.js';

/**
 * Relay (application 28.101, peer agents X15, roadmap 3.11 and D18):
 * `POST /agent-peer/relays` sends the reply of one of the caller's asks to one
 * of its children as a new ask, so the text never passes through the caller.
 * The body is exactly what helper 1 already sends, and strict. The answer is
 * the new ask's record, as `POST /chats/:id/asks` answers.
 */

/** The application minor relay and report arrived in. */
export const PEER_RELAY_FEATURE = { major: 28, minor: 101 } as const;

export const PEER_RELAY_LIMITS = {
  /** UTF-8 bytes of the relayed reply and the instruction together (roadmap 3.11). */
  relayBytes: 57_344,
} as const;

export const peerRelayRequestSchema = z.strictObject({
  request_id: peerRequestIdSchema,
  /** One of the caller's own asks, completed, whose reply is relayed. */
  ask_id: z.uuid(),
  /** One of the caller's own children, which receives the relay as an ask. */
  chat_id: z.uuid(),
  /** Normalised and checked by the daemon, as a prompt is. */
  instruction: z.string().min(1),
  deadline_seconds: z
    .number()
    .int()
    .min(PEER_ASK_LIMITS.minDeadlineSeconds)
    .max(PEER_ASK_LIMITS.maxDeadlineSeconds)
    .optional(),
});
export type PeerRelayRequest = z.infer<typeof peerRelayRequestSchema>;

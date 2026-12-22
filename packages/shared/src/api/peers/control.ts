import { z } from 'zod';
import { agentEffortSchema, agentModelSchema } from '../agents/launch-options.js';
import { peerRequestIdSchema } from './start.js';

/**
 * Changing and stopping a running peer (application 28.100, peer agents X14,
 * roadmap 3.10 and 3.11). The helper sends fixed bodies (helper 1), so every
 * body is strict. Neither route carries a permission field.
 */
export const PEER_CONTROL_FEATURE = { major: 28, minor: 100 } as const;

/**
 * `PUT /agent-peer/chats/:id/settings`. A model or effort left out keeps the
 * stored one. `effort_optional` drops an effort the provider takes none of.
 * `now` restarts the chat only while no ask is open and no turn runs.
 */
export const peerSetRequestSchema = z.strictObject({
  request_id: peerRequestIdSchema,
  model: agentModelSchema.optional(),
  effort: agentEffortSchema.optional(),
  effort_optional: z.boolean().optional(),
  apply: z.enum(['now', 'next']).default('now'),
});
export type PeerSetRequest = z.infer<typeof peerSetRequestSchema>;

/**
 * Why a stored pair waits for the next launch: the caller asked for that, the
 * chat was busy, it was not running, Puddle could not restart it, or the
 * restart failed after the pair was stored.
 */
export const PEER_SET_DEFERRALS = [
  'requested',
  'peer_busy',
  'not_running',
  'restart_unavailable',
  'restart_failed',
] as const;

/** The pair as stored, and whether the chat restarted with it. */
export const peerSetResponseSchema = z.strictObject({
  chat_id: z.uuid(),
  model: agentModelSchema.nullable(),
  effort: agentEffortSchema.nullable(),
  applied: z.enum(['restarted', 'next_launch']),
  reason: z.enum(PEER_SET_DEFERRALS).nullable(),
});
export type PeerSetResponse = z.infer<typeof peerSetResponseSchema>;

/** `POST /agent-peer/chats/:id/stop` and `POST /agent-peer/chats/stop`. */
export const peerStopRequestSchema = z.strictObject({ request_id: peerRequestIdSchema });
export type PeerStopRequest = z.infer<typeof peerStopRequestSchema>;

/**
 * One chat's stop. `stop_sent` means the stop went out and its exit is not yet
 * confirmed: it is never sent again. `not_stopped` means nothing was sent.
 */
export const PEER_STOP_OUTCOMES = ['stopped', 'stop_sent', 'not_stopped'] as const;
export type PeerStopOutcome = (typeof PEER_STOP_OUTCOMES)[number];

export const peerStoppedChatSchema = z.strictObject({
  chat_id: z.uuid(),
  outcome: z.enum(PEER_STOP_OUTCOMES),
});

/**
 * The most chats one stop answer lists. A stop still reaches every chat it
 * found: the chats past this bound are stopped and not listed.
 */
export const PEER_STOP_LISTED = 1000;

/** Every chat a stop reached, parents before their children. */
export const peerStopResponseSchema = z.strictObject({
  chats: z.array(peerStoppedChatSchema).max(PEER_STOP_LISTED),
});
export type PeerStopResponse = z.infer<typeof peerStopResponseSchema>;

/** The owner's `POST /api/sessions/:id/peers/stop`: the whole subtree. */
export const sessionPeersStopResponseSchema = peerStopResponseSchema;
export type SessionPeersStopResponse = PeerStopResponse;

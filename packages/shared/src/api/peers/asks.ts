import { z } from 'zod';
import { isoTimestamp } from '../common.js';
import { peerSetResponseSchema, peerStoppedChatSchema } from './control.js';
import { peerMoveResponseSchema } from './move.js';
import { peerReportResponseSchema } from './report.js';
import { peerRequestIdSchema } from './start.js';

/**
 * Asks (application 28.109, peer agents X13, SPEC §6 "Agent peer routes"). A
 * caller sends one exact ask to a chat it started. `POST
 * /agent-peer/chats/:id/asks` answers 202 with the ask, and the daemon sends
 * it once the child is ready. `GET /agent-peer/asks/:id` reads it, with
 * `?wait=N` as a long poll. `POST /agent-peer/asks/:id/cancel` sends at most
 * one cancel. `POST /agent-peer/asks/:id/ack` releases a printed reply.
 * `GET /agent-peer/asks` lists the caller's asks and `GET
 * /agent-peer/requests/:id` observes what a request id did.
 *
 * The helper (helper 1) sends these bodies as they are, so each is strict. No
 * record carries the prompt. Only a completed record read through `wait` or
 * `reply` carries the reply.
 */

/** The application minor asks arrived in. */
export const PEER_ASKS_FEATURE = { major: 28, minor: 109 } as const;

export const PEER_ASK_LIMITS = {
  /** UTF-8 bytes of a prompt after normalising (roadmap 3.6). */
  promptBytes: 61_440,
  /** The shortest deadline, in seconds. */
  minDeadlineSeconds: 60,
  /** The deadline when none is given, unless `maxAskDeadline` is shorter. */
  defaultDeadlineSeconds: 1_800,
  /** The longest deadline one timer can hold, in seconds. */
  maxDeadlineSeconds: 2_147_483,
  /** A wait's default, as the helper's. */
  waitDefaultSeconds: 45,
  /** How long a new child may take to become ready for its first ask. */
  readyMs: 3 * 60 * 1000,
  /** Asks in one `asks` reply, newest first. */
  asks: 50,
} as const;

/**
 * Every status of roadmap 3.11. `awaiting_ready`, `running` and
 * `waiting_owner` are open, the rest are settled. `waiting_owner` is never
 * exact: it means the child probably waits on its owner.
 */
export const PEER_ASK_STATUSES = [
  'awaiting_ready',
  'running',
  'waiting_owner',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'owner_answered',
  'owner_took_over',
  'deadline',
  'limited',
  'child_not_ready',
  'not_sent',
  'unknown',
] as const;
export const peerAskStatusSchema = z.enum(PEER_ASK_STATUSES);
export type PeerAskStatus = z.infer<typeof peerAskStatusSchema>;

export const PEER_OPEN_ASK_STATUSES: readonly PeerAskStatus[] = Object.freeze([
  'awaiting_ready',
  'running',
  'waiting_owner',
]);

/** The application minor a failed ask's `reason` arrived in (peer agents X38). */
export const PEER_ASK_REASONS_FEATURE = { major: 28, minor: 112 } as const;

/** The application minor of the reason `permission_needed` (peer agents X47). */
export const PEER_PERMISSION_NEEDED_FEATURE = { major: 28, minor: 115 } as const;

/**
 * What Puddle saw when a sent ask ended `failed`, or `interrupted` by
 * something other than human input (roadmap 3.12, D31). The daemon classifies
 * it from Puddle's own literal texts only, never from text of the child or its
 * provider, and anything else is `other`. Every other status has no reason.
 * `permission_needed` (28.115, X47): a headless child's tool needed a
 * permission nobody can answer there.
 */
export const PEER_ASK_REASONS = [
  'prompt_replaced',
  'input_interrupted',
  'not_acknowledged',
  'agent_ended',
  'conversation_changed',
  'control_lost',
  'no_reply',
  'reply_too_large',
  'capacity',
  'not_ready',
  'agent_failed',
  'cancelled',
  'permission_needed',
  'other',
] as const;
export const peerAskReasonSchema = z.enum(PEER_ASK_REASONS);
export type PeerAskReason = z.infer<typeof peerAskReasonSchema>;

/** `POST /agent-peer/chats/:id/asks`. */
export const peerAskRequestSchema = z.strictObject({
  request_id: peerRequestIdSchema,
  /** Normalised and checked by the daemon too. */
  prompt: z.string().min(1),
  deadline_seconds: z
    .number()
    .int()
    .min(PEER_ASK_LIMITS.minDeadlineSeconds)
    .max(PEER_ASK_LIMITS.maxDeadlineSeconds)
    .optional(),
});
export type PeerAskRequest = z.infer<typeof peerAskRequestSchema>;

/** One ask as the caller sees it. */
export const peerAskRecordSchema = z
  .strictObject({
    ask_id: z.uuid(),
    request_id: peerRequestIdSchema,
    chat_id: z.uuid(),
    title: z.string().nullable(),
    account: z.string().nullable(),
    provider: z.string().nullable(),
    status: peerAskStatusSchema,
    created_at: isoTimestamp,
    deadline_at: isoTimestamp,
    settled_at: isoTimestamp.nullable(),
    /** A code, never text from the child. */
    error: z
      .string()
      .regex(/^[a-z_]{1,64}$/)
      .nullable(),
    reply_bytes: z.number().int().nonnegative().nullable(),
    /** 28.112 (X38): a code from `PEER_ASK_REASONS`, null for every other status. */
    reason: peerAskReasonSchema.nullable().optional(),
    reply: z.string().optional(),
  })
  .refine((value) => value.reply === undefined || value.status === 'completed', {
    message: 'Only a completed ask carries its reply',
  });
export type PeerAskRecord = z.infer<typeof peerAskRecordSchema>;

/** `GET /agent-peer/asks/:id`: `wait` in whole seconds, at most the caller provider's cap. */
export const peerAskWaitQuerySchema = z.strictObject({
  wait: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .optional(),
});

/** `GET /agent-peer/asks`. */
export const peerAsksQuerySchema = z.strictObject({ open: z.literal('1').optional() });

export const peerAsksResponseSchema = z.strictObject({
  asks: z.array(peerAskRecordSchema).max(PEER_ASK_LIMITS.asks),
});
export type PeerAsksResponse = z.infer<typeof peerAsksResponseSchema>;

/** `POST /agent-peer/asks/:id/cancel`. */
export const peerCancelRequestSchema = z.strictObject({ request_id: peerRequestIdSchema });
export const peerCancelOutcomeSchema = z.enum([
  'cancel_sent',
  'already_settled',
  'cancelled_unsent',
]);
export type PeerCancelOutcome = z.infer<typeof peerCancelOutcomeSchema>;
export const peerCancelResponseSchema = z.strictObject({
  ask_id: z.uuid(),
  outcome: peerCancelOutcomeSchema,
});
export type PeerCancelResponse = z.infer<typeof peerCancelResponseSchema>;

/** `POST /agent-peer/asks/:id/ack`: the helper's body is empty. */
export const peerAckRequestSchema = z.strictObject({});
export const peerAckResponseSchema = z.strictObject({
  ask_id: z.uuid(),
  /** False when there was nothing to release: not settled, or no retained result. */
  acknowledged: z.boolean(),
});
export type PeerAckResponse = z.infer<typeof peerAckResponseSchema>;

/** `GET /agent-peer/requests/:id`: what the daemon recorded for one request id. */
export const peerObserveResponseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ request_id: peerRequestIdSchema, kind: z.literal('start'), chat_id: z.uuid() }),
  z.strictObject({
    request_id: peerRequestIdSchema,
    kind: z.literal('ask'),
    ask: peerAskRecordSchema,
  }),
  z.strictObject({
    request_id: peerRequestIdSchema,
    kind: z.literal('cancel'),
    ask_id: z.uuid(),
    outcome: peerCancelOutcomeSchema,
  }),
  // 28.110 (X14): a set and a stop, for as long as the daemon runs.
  z.strictObject({
    request_id: peerRequestIdSchema,
    kind: z.literal('set'),
    set: peerSetResponseSchema,
  }),
  z.strictObject({
    request_id: peerRequestIdSchema,
    kind: z.literal('stop'),
    chats: z.array(peerStoppedChatSchema).max(1000),
  }),
  // 28.111 (X15): a report, for as long as the daemon runs.
  z.strictObject({
    request_id: peerRequestIdSchema,
    kind: z.literal('report'),
    report: peerReportResponseSchema,
  }),
  // 28.117 (X16): a move, read from its stored row.
  z.strictObject({
    request_id: peerRequestIdSchema,
    kind: z.literal('move'),
    move: peerMoveResponseSchema,
  }),
]);
export type PeerObserveResponse = z.infer<typeof peerObserveResponseSchema>;

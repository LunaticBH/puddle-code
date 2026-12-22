import { z } from 'zod';
import { agentEffortSchema, agentModelSchema } from '../agents/launch-options.js';
import { agentModeSchema, sessionStatusSchema } from '../agents/sessions.js';
import { rowId } from '../common.js';
import { PEER_ROUTE_LIMITS, peerChatSchema } from './read.js';

/**
 * Start (application 28.98, peer agents X12, SPEC §6 "Agent peer routes"):
 * `POST /agent-peer/chats` starts a child of the calling chat on an account of
 * its own profile, `GET /agent-peer/chats/:id` reads one of its children, and
 * the owner's `GET /api/sessions/:id/peers` lists the chats a chat started.
 *
 * The body is strict and has no permission field. A child runs in the target
 * account's own permission mode, never the caller's (roadmap 3.7, D4). Access
 * is a request the child is told, not enforced.
 */

/** The application minor start arrived in. */
export const PEER_START_FEATURE = { major: 28, minor: 98 } as const;

/** A request id the caller chose: one per mutating request, kept per caller. */
export const peerRequestIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);

// eslint-disable-next-line no-control-regex -- Titles are spliced into a header as text.
const oneLine = /^[^\u0000-\u001f\u007f-\u009f]+$/;

export const peerStartRequestSchema = z.strictObject({
  request_id: peerRequestIdSchema,
  /** An account of the caller's profile, by id or by label. */
  account: z.string().min(1).max(200),
  model: agentModelSchema.optional(),
  effort: agentEffortSchema.optional(),
  /** Drop the effort when the provider takes none, instead of refusing it. */
  effort_optional: z.boolean().optional(),
  mode: agentModeSchema.optional(),
  title: z.string().min(1).max(200).regex(oneLine).optional(),
  /** A request the child is told, not enforced. */
  access: z.enum(['read', 'write']).default('read'),
  lifetime: z.enum(['caller', 'independent']).default('caller'),
  /** Sent by the helper's `consult`: the child answers once. */
  pattern: z.literal('consult').optional(),
});
export type PeerStartRequest = z.infer<typeof peerStartRequestSchema>;

/** The started child, or the first chat a repeated request id started. */
export const peerStartResponseSchema = z.strictObject({
  chat_id: z.uuid(),
  title: z.string().nullable(),
  /** Null only when the account was removed since: a repeated request id. */
  account: z.string().nullable(),
  account_id: rowId.nullable(),
  provider: z.string().nullable(),
  model: agentModelSchema.nullable(),
  effort: agentEffortSchema.nullable(),
  mode: agentModeSchema,
  access: z.enum(['read', 'write']),
  lifetime: z.enum(['caller', 'independent', 'one_shot']),
  depth: z.number().int().positive(),
  status: sessionStatusSchema,
});
export type PeerStartResponse = z.infer<typeof peerStartResponseSchema>;

/** `GET /agent-peer/chats/:id`: one of the caller's children, as `chats` lists it. */
export const peerChatStatusResponseSchema = peerChatSchema;
export type PeerChatStatusResponse = z.infer<typeof peerChatStatusResponseSchema>;

/**
 * `GET /api/sessions/:id/peers`, local and SSH only: the chats this chat
 * started, continued or adopted, live ones and those archived in the last
 * day, newest first, as the caller's `chats` lists them.
 */
export const sessionPeersResponseSchema = z.strictObject({
  chats: z.array(peerChatSchema).max(PEER_ROUTE_LIMITS.chats),
  more: z.boolean(),
});
export type SessionPeersResponse = z.infer<typeof sessionPeersResponseSchema>;

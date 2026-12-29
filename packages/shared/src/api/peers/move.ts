import { z } from 'zod';
import { agentEffortSchema, agentModelSchema } from '../agents/launch-options.js';
import { rowId } from '../common.js';
import { peerMoveKindSchema, peerMoveStatusSchema } from './move-status.js';
import { peerRequestIdSchema } from './start.js';

export {
  peerMoveKindSchema,
  peerMoveStatusSchema,
  type PeerMoveKind,
  type PeerMoveStatus,
} from './move-status.js';

/**
 * Move (application 28.107, peer agents X16, roadmap 3.16, SPEC §6 "Agent
 * peer routes"): `POST /agent-peer/move` schedules one move of the calling
 * chat to another account. It runs once, after the chat's current turn ends.
 *
 * - A `continue` keeps the same chat. It is used only for the same agent when
 *   that agent's sessions migrate (today Claude Code). The chat stops and
 *   resumes on the target account, so its source process stops.
 * - A `hand_over` creates a new chat on the target account and sends it a
 *   briefing and the caller's note as its first exact ask. The source keeps
 *   running unless `stop_source` asked to stop it once the new chat runs.
 *
 * The body is strict and has no permission field. Skip follows the target
 * account and folder trust is never written. `chat` names the chat to move:
 * only the calling chat itself in this version. Moving a child is X32.
 */

/** The application minor move arrived in. */
export const PEER_MOVE_FEATURE = { major: 28, minor: 107 } as const;

export const PEER_MOVE_LIMITS = Object.freeze({
  /** The longest note, in UTF-8 bytes, after normalisation. */
  noteBytes: 16 * 1024,
});

export const peerMoveRequestSchema = z.strictObject({
  request_id: peerRequestIdSchema,
  /** The chat to move. Unset: the calling chat. */
  chat: z.uuid().optional(),
  /** An account of the caller's profile, by id or by label. */
  account: z.string().min(1).max(200),
  model: agentModelSchema.optional(),
  effort: agentEffortSchema.optional(),
  /** Drop the effort when the provider takes none, instead of refusing it. */
  effort_optional: z.boolean().optional(),
  /** What the new chat is told, after the briefing. Normalised and checked by the daemon too. */
  note: z.string().min(1),
  /** Hand over only: the source's children become the new chat's, in one update. */
  take_children: z.boolean().optional(),
  /** Hand over only: stop the source once the new chat runs. */
  stop_source: z.boolean().optional(),
});
export type PeerMoveRequest = z.infer<typeof peerMoveRequestSchema>;

/** The scheduled move, or the first move a repeated request id scheduled. */
export const peerMoveResponseSchema = z.strictObject({
  scheduled: z.uuid(),
  chat_id: z.uuid(),
  kind: peerMoveKindSchema,
  /** Null only when the account was removed since: a repeated request id. */
  account: z.string().nullable(),
  account_id: rowId,
  provider: z.string(),
  model: agentModelSchema.nullable(),
  effort: agentEffortSchema.nullable(),
  take_children: z.boolean(),
  /** True for every continue: the same chat stops and resumes on the target. */
  stops_source: z.boolean(),
  status: peerMoveStatusSchema,
  /** The hand-over chat, once created. */
  new_chat_id: z.uuid().nullable(),
  /** A refusal code, or the reason a move was dropped. */
  error: z.string().max(64).nullable(),
});
export type PeerMoveResponse = z.infer<typeof peerMoveResponseSchema>;

/**
 * `POST /api/sessions/:id/peer/move/cancel`, local and SSH only: the owner
 * cancels the chat's pending move. It works until the move runs, for a
 * continue until its preflight is read and the switch begins, and for a hand
 * over with `stop_source` until the source is stopped, which keeps it.
 */
export const peerMoveCancelRequestSchema = z.strictObject({ move_id: z.uuid() });
export type PeerMoveCancelRequest = z.infer<typeof peerMoveCancelRequestSchema>;
export const peerMoveCancelResponseSchema = z.strictObject({
  move_id: z.uuid(),
  cancelled: z.boolean(),
  status: peerMoveStatusSchema,
});
export type PeerMoveCancelResponse = z.infer<typeof peerMoveCancelResponseSchema>;

/**
 * `GET /api/sessions/:id/peer/move/:move_id/note` (application 28.108, peer
 * agents X22), local and SSH only: the note a move of this chat carries, read
 * when the owner opens it under the move's marker. The note never enters an
 * event or a transcript marker. Any other move answers 404 `move_not_found`.
 */
export const PEER_MOVE_NOTE_FEATURE = { major: 28, minor: 108 } as const;

export const peerMoveNoteResponseSchema = z.strictObject({
  move_id: z.uuid(),
  note: z
    .string()
    .refine((text) => new TextEncoder().encode(text).length <= PEER_MOVE_LIMITS.noteBytes, {
      message: 'The note is longer than a move allows.',
    }),
});
export type PeerMoveNoteResponse = z.infer<typeof peerMoveNoteResponseSchema>;

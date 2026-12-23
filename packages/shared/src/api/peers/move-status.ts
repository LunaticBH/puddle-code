import { z } from 'zod';

/**
 * A move's kind and status (application 28.107, peer agents X16), apart from
 * the rest of `move.ts` so the transcript's `peer_move` marker can take them
 * without importing the peer start schemas, which import the session schemas.
 */
export const peerMoveKindSchema = z.enum(['continue', 'hand_over']);
export type PeerMoveKind = z.infer<typeof peerMoveKindSchema>;

/**
 * `pending` until the moved chat's turn ends, then `running`. A hand over
 * with `stop_source` waits in `stopping_source` until the new chat runs.
 * `done`, `failed`, `dropped` (a continue that would interrupt processes) and
 * `cancelled` are final. A move is never run twice.
 */
export const peerMoveStatusSchema = z.enum([
  'pending',
  'running',
  'stopping_source',
  'done',
  'failed',
  'dropped',
  'cancelled',
]);
export type PeerMoveStatus = z.infer<typeof peerMoveStatusSchema>;

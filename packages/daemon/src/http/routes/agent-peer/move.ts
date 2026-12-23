/**
 * Move (peer agents X16, SPEC §6 "Agent peer routes"), as a row for the guard
 * in `guard.ts`. `POST /move` schedules one move of the calling chat, which
 * runs after its turn ends. It takes the caller scope, as start does: a move
 * obeys every start check (roadmap 3.16 step 6).
 */
import { peerMoveRequestSchema, type PeerMoveRequest } from '@puddle/shared';
import type { PeerMoves } from '../../../peers/move.js';
import type { PeerRouteSpec } from './guard.js';

export interface PeerMoveRouteDeps {
  moves: Pick<PeerMoves, 'move'>;
}

export function agentPeerMoveRoutes(deps: PeerMoveRouteDeps): PeerRouteSpec[] {
  return [
    {
      method: 'POST',
      path: '/move',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerMoveRequestSchema,
      handle: ({ caller, body }) => ({
        body: deps.moves.move(caller, body as PeerMoveRequest),
      }),
    },
  ];
}

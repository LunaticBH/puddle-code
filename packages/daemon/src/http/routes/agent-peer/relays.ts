/**
 * Relay (peer agents X15, SPEC §6 "Agent peer routes"), as a row for the guard
 * in `guard.ts`. `POST /relays` passes the reply of one of the caller's own
 * completed asks to one of its own children as a new ask, and answers 202 with
 * that ask as `POST /chats/:id/asks` does. Any other ask gets the same 404
 * `unknown_ask`, and any other chat the same 404 `unknown_chat`.
 */
import { peerRelayRequestSchema, type PeerRelayRequest } from '@puddle/shared';
import type { PeerRelays } from '../../../peers/relay.js';
import type { PeerRouteSpec } from './guard.js';

export interface PeerRelayRouteDeps {
  relays: Pick<PeerRelays, 'relay'>;
}

export function agentPeerRelayRoutes(deps: PeerRelayRouteDeps): PeerRouteSpec[] {
  return [
    {
      method: 'POST',
      path: '/relays',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerRelayRequestSchema,
      handle: ({ caller, body }) => ({
        status: 202,
        body: deps.relays.relay(caller, body as PeerRelayRequest),
      }),
    },
  ];
}

/**
 * Asks, waits and acknowledgement (peer agents X13, SPEC §6 "Agent peer
 * routes"), as rows for the guard in `guard.ts`. Every row takes the caller
 * scope only. An ask, a cancel and an ack of anything but the caller's own ask
 * get the same 404 `unknown_ask`, and an ask to anything but its own child the
 * same 404 `unknown_chat`, so nothing tells a model what exists.
 *
 * `GET /asks/:id?wait=N` is the guard's long poll: it is not counted unless the
 * ask has settled or the caller already waits on it. A wait over the caller
 * provider's cap is 400 `invalid_request` before any timer starts.
 */
import {
  peerAckRequestSchema,
  peerAskRequestSchema,
  peerAsksQuerySchema,
  peerAskWaitQuerySchema,
  peerCancelRequestSchema,
  type PeerAskRequest,
} from '@puddle/shared';
import type { PeerAsks } from '../../../peers/asks.js';
import type { PeerRouteSpec } from './guard.js';

export interface PeerAskRouteDeps {
  asks: Pick<PeerAsks, 'ask' | 'view' | 'wait' | 'settled' | 'list' | 'cancel' | 'ack' | 'observe'>;
}

const waitOf = (query: unknown): number | undefined => {
  const wait = (query as { wait?: string }).wait;
  return wait === undefined ? undefined : Number(wait);
};

export function agentPeerAskRoutes(deps: PeerAskRouteDeps): PeerRouteSpec[] {
  const { asks } = deps;
  return [
    {
      method: 'POST',
      path: '/chats/:id/asks',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerAskRequestSchema,
      handle: ({ caller, params, body }) => ({
        status: 202,
        body: asks.ask(caller, params.id!, body as PeerAskRequest),
      }),
    },
    {
      method: 'GET',
      path: '/asks',
      scopes: ['caller'],
      kind: 'read',
      query: peerAsksQuerySchema,
      handle: ({ caller, query }) => ({
        body: asks.list(caller, (query as { open?: '1' }).open === '1'),
      }),
    },
    {
      method: 'GET',
      path: '/asks/:id',
      scopes: ['caller'],
      kind: 'read',
      query: peerAskWaitQuerySchema,
      wait: {
        key: ({ params, query }) => {
          const wait = waitOf(query);
          return wait === undefined || wait === 0 ? null : `ask:${params.id!}`;
        },
        settled: ({ caller, params }) => asks.settled(caller, params.id!),
      },
      handle: async ({ caller, params, query, signal, immediate }) => {
        const wait = waitOf(query);
        if (wait === undefined) return { body: asks.view(caller, params.id!) };
        // A wait that must answer at once still refuses a timeout over the cap.
        return {
          body: await asks.wait(caller, params.id!, wait, immediate ? AbortSignal.abort() : signal),
        };
      },
    },
    {
      method: 'POST',
      path: '/asks/:id/cancel',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerCancelRequestSchema,
      handle: async ({ caller, params, body }) => ({
        body: await asks.cancel(caller, params.id!, (body as { request_id: string }).request_id),
      }),
    },
    {
      method: 'POST',
      path: '/asks/:id/ack',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerAckRequestSchema,
      handle: ({ caller, params }) => ({ body: asks.ack(caller, params.id!) }),
    },
    {
      method: 'GET',
      path: '/requests/:id',
      scopes: ['caller'],
      kind: 'read',
      handle: ({ caller, params }) => ({ body: asks.observe(caller, params.id!) }),
    },
  ];
}

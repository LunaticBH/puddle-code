/**
 * Start and status (peer agents X12, SPEC §6 "Agent peer routes"), as rows for
 * the guard in `guard.ts`. `POST /chats` starts a child of the calling chat
 * (`peers/start.ts`). `GET /chats/:id` reads one of its own children. Any other
 * chat, in this tree, another project or another profile, or unknown, gets the
 * same 404 `unknown_chat`, so nothing tells a model that it exists.
 *
 * X14 adds `PUT /chats/:id/settings`, `POST /chats/:id/stop` and
 * `POST /chats/stop` (`peers/control.ts`), with the same addressing.
 * X15 adds the chat's last report to its status.
 */
import {
  peerSetRequestSchema,
  peerStartRequestSchema,
  peerStopRequestSchema,
  type PeerChatStatusResponse,
  type PeerSetRequest,
  type PeerStartRequest,
  type PeerStopRequest,
  type Session,
} from '@puddle/shared';
import type { AccountStore } from '../../../db/stores/accounts.js';
import type { PeerLinkStore } from '../../../db/stores/peer-links.js';
import type { SessionStore } from '../../../db/stores/sessions.js';
import type { PeerControl } from '../../../peers/control.js';
import type { PeerStarts } from '../../../peers/start.js';
import { peerChatEntry } from '../../../peers/session-peers.js';
import { PeerRouteError, type PeerRouteSpec } from './guard.js';

export interface PeerChatDeps {
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get'>;
  links: Pick<PeerLinkStore, 'get'>;
  starts: Pick<PeerStarts, 'start'>;
  /** The open ask on each chat (X13). */
  asks?: { openOn(chatId: string): string | null };
  /** Set, stop and stop all (X14). Absent: those rows are not served. */
  control?: Pick<PeerControl, 'set' | 'stop' | 'stopAll'>;
}

function controlRoutes(control: NonNullable<PeerChatDeps['control']>): PeerRouteSpec[] {
  return [
    {
      method: 'PUT',
      path: '/chats/:id/settings',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerSetRequestSchema,
      handle: async ({ caller, params, body }) => ({
        body: await control.set(caller, params.id!, body as PeerSetRequest),
      }),
    },
    {
      method: 'POST',
      path: '/chats/stop',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerStopRequestSchema,
      handle: async ({ caller, body }) => ({
        body: await control.stopAll(caller, body as PeerStopRequest),
      }),
    },
    {
      method: 'POST',
      path: '/chats/:id/stop',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerStopRequestSchema,
      handle: async ({ caller, params, body }) => ({
        body: await control.stop(caller, params.id!, body as PeerStopRequest),
      }),
    },
  ];
}

export function agentPeerChatRoutes(deps: PeerChatDeps): PeerRouteSpec[] {
  return [
    {
      method: 'POST',
      path: '/chats',
      scopes: ['caller'],
      kind: 'mutate',
      body: peerStartRequestSchema,
      handle: async ({ caller, body }) => ({
        status: 201,
        body: await deps.starts.start(
          { profileId: caller.profileId, sessionId: caller.sessionId },
          body as PeerStartRequest,
        ),
      }),
    },
    {
      method: 'GET',
      path: '/chats/:id',
      scopes: ['caller'],
      kind: 'read',
      handle: ({ caller, params }) => {
        const link = deps.links.get(params.id!);
        // Only a chat this caller started, continued or adopted, in its profile.
        if (
          link === null ||
          link.caller_session_id !== caller.sessionId ||
          link.profile_id !== caller.profileId
        )
          throw new PeerRouteError('unknown_chat');
        let session: Session;
        try {
          session = deps.sessions.get(link.session_id);
        } catch {
          throw new PeerRouteError('unknown_chat');
        }
        // The last report (X15), which the helper prints fenced.
        const body: PeerChatStatusResponse = {
          ...peerChatEntry(deps, session, link, caller.profileId),
          ...(link.report !== null ? { report: link.report } : {}),
        };
        return { body };
      },
    },
    ...(deps.control ? controlRoutes(deps.control) : []),
  ];
}

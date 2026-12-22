/**
 * The read verbs of the agent peer routes (peer agents X11 and X27, SPEC §6
 * "Agent peer routes"): the probe, `whoami`, `guide`, `peers` (the helper's
 * `list`) and `chats`, as rows for the guard in `guard.ts`. Every lookup is
 * filtered by the caller's profile, taken from its grant, never from the
 * request.
 */
import {
  PEER_ROUTE_LIMITS,
  PEER_SERVED_HELPERS,
  peerListQuerySchema,
  type Account,
  type PeerChat,
  type PeerChatsResponse,
  type PeerGuideResponse,
  type PeerProbeResponse,
  type PeerWhoamiResponse,
  type Session,
} from '@puddle/shared';
import type { AccountStore } from '../../../db/stores/accounts.js';
import type { PeerLinkStore } from '../../../db/stores/peer-links.js';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import type { SessionStore } from '../../../db/stores/sessions.js';
import { peerGuide } from '../../../peers/guide.js';
import { peerLimitStates } from '../../../peers/limit-states.js';
import { listPeers, type PeerListingDeps } from '../../../peers/listing.js';
import { PeerRouteError, type PeerCaller, type PeerRouteSpec } from './guard.js';

export interface PeerReadDeps {
  sessions: Pick<SessionStore, 'get' | 'listByStatus'>;
  accounts: Pick<AccountStore, 'get' | 'list'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: Pick<
    PeerLinkStore,
    | 'position'
    | 'startsInLastDay'
    | 'movesInLastDay'
    | 'liveChildren'
    | 'liveInProfile'
    | 'children'
  >;
  adapters: PeerListingDeps['adapters'];
  /** The host's platform, for the guide's command form. Default `process.platform`. */
  platform?: NodeJS.Platform;
  now?: () => number;
}

/** The caller's own placement. The guard took it from a binding in the grant's profile. */
function own(deps: PeerReadDeps, caller: PeerCaller): Session {
  return deps.sessions.get(caller.sessionId);
}

/** An account of `profileId` by id, or null when it is gone or in another profile. */
function accountIn(deps: PeerReadDeps, id: number | null, profileId: string): Account | null {
  if (id === null) return null;
  try {
    const account = deps.accounts.get(id);
    return account.profile_id === profileId ? account : null;
  } catch {
    return null;
  }
}

function peerControlOn(deps: PeerReadDeps, profileId: string): void {
  if (deps.profiles.getSettings(profileId).peerControl !== true)
    throw new PeerRouteError('peer_control_off');
}

export function agentPeerReadRoutes(deps: PeerReadDeps): PeerRouteSpec[] {
  const now = deps.now ?? Date.now;
  return [
    {
      method: 'GET',
      path: '',
      scopes: ['caller', 'child'],
      kind: 'read',
      handle: () => ({ body: { helpers: [...PEER_SERVED_HELPERS] } satisfies PeerProbeResponse }),
    },
    {
      method: 'GET',
      path: '/whoami',
      scopes: ['caller', 'child'],
      kind: 'read',
      handle: ({ caller }) => {
        const session = own(deps, caller);
        const account = accountIn(deps, session.account_id, caller.profileId);
        const position = deps.links.position(session.id) ?? {
          root_session_id: session.id,
          depth: 0,
        };
        // A limit with no count here (the ask limits before X13, the ten-minute
        // start window before X12, and the deadline maximum, which is not a
        // count) sends no `left` at all.
        const limits = peerLimitStates(deps, {
          profileId: caller.profileId,
          sessionId: session.id,
          position,
          at: new Date(now()),
        });
        const body: PeerWhoamiResponse = {
          chat_id: session.id,
          title: session.title ?? session.agent_title ?? null,
          account: account?.label ?? null,
          account_id: account?.id ?? null,
          provider: session.agent_type ?? null,
          model: session.agent_model ?? null,
          effort: session.agent_effort ?? null,
          depth: position.depth,
          scope: caller.scope,
          limits,
          open_asks: 0,
        };
        return { body };
      },
    },
    {
      method: 'GET',
      path: '/guide',
      scopes: ['caller', 'child'],
      kind: 'read',
      handle: ({ caller }) => ({
        body: {
          guide: peerGuide(
            { ...deps, now },
            { profileId: caller.profileId, sessionId: caller.sessionId, scope: caller.scope },
          ),
        } satisfies PeerGuideResponse,
      }),
    },
    {
      method: 'GET',
      path: '/peers',
      scopes: ['caller'],
      kind: 'read',
      query: peerListQuerySchema,
      handle: ({ caller, query }) => {
        peerControlOn(deps, caller.profileId);
        const session = own(deps, caller);
        return {
          body: listPeers(deps, {
            profileId: caller.profileId,
            callerAccountId: session.account_id,
            query: query as ReturnType<typeof peerListQuerySchema.parse>,
          }),
        };
      },
    },
    {
      method: 'GET',
      path: '/chats',
      scopes: ['caller'],
      kind: 'read',
      handle: ({ caller }) => {
        const since = new Date(now() - PEER_ROUTE_LIMITS.recentMs);
        const { rows, more } = deps.links.children(
          caller.sessionId,
          caller.profileId,
          since,
          PEER_ROUTE_LIMITS.chats,
        );
        const chats: PeerChat[] = [];
        for (const link of rows) {
          let session: Session;
          try {
            session = deps.sessions.get(link.session_id);
          } catch {
            continue;
          }
          const account = accountIn(deps, session.account_id, caller.profileId);
          chats.push({
            chat_id: session.id,
            title: session.title ?? session.agent_title ?? null,
            account: account?.label ?? null,
            account_id: account?.id ?? null,
            provider: session.agent_type ?? null,
            model: session.agent_model ?? null,
            effort: session.agent_effort ?? null,
            status: session.status,
            access: link.access,
            lifetime: link.lifetime,
            open_ask: null,
            last_report_at: link.report_at,
            owner_took_over: link.owner_took_over_at !== null,
          });
        }
        const body: PeerChatsResponse = { chats, more };
        return { body };
      },
    },
  ];
}

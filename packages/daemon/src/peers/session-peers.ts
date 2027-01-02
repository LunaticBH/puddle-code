/**
 * The chats a chat started, continued or adopted, as one shape for the
 * caller's `chats` and `GET /agent-peer/chats/:id` (X11, X12) and the owner's
 * `GET /api/sessions/:id/peers` (X12). Every read is filtered by the profile
 * the request names, never by anything in a body.
 */
import {
  PEER_ROUTE_LIMITS,
  type Account,
  type PeerChat,
  type Session,
  type SessionPeersResponse,
} from '@puddle/shared';
import type { AccountStore } from '../db/stores/accounts.js';
import type { PeerLink, PeerLinkStore } from '../db/stores/peer-links.js';
import type { ProjectStore } from '../db/stores/projects.js';
import type { SessionStore } from '../db/stores/sessions.js';

export interface SessionPeersDeps {
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get'>;
  links: Pick<PeerLinkStore, 'children'>;
  /** The open ask on each chat (X13). Absent: none is shown. */
  asks?: PeerChatAsks;
}

/** What a chat record reads from the ask service. */
export interface PeerChatAsks {
  openOn(chatId: string): string | null;
  /** Whether the chat holds a prompt that was never sent (X46). Absent: never shown. */
  unsentPrompt?(chatId: string): boolean;
}

/** An account of `profileId` by id, or null when it is gone or in another profile. */
export function accountIn(
  accounts: Pick<AccountStore, 'get'>,
  id: number | null,
  profileId: string,
): Account | null {
  if (id === null) return null;
  try {
    const account = accounts.get(id);
    return account.profile_id === profileId ? account : null;
  } catch {
    return null;
  }
}

/** One child as `chats` shows it. */
export function peerChatEntry(
  deps: Pick<SessionPeersDeps, 'accounts' | 'asks'>,
  session: Session,
  link: PeerLink,
  profileId: string,
): PeerChat {
  const account = accountIn(deps.accounts, session.account_id, profileId);
  return {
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
    open_ask: deps.asks?.openOn(session.id) ?? null,
    last_report_at: link.report_at,
    owner_took_over: link.owner_took_over_at !== null,
    // Only when true (fork 114, X46): older helpers print every key they get.
    ...(deps.asks?.unsentPrompt?.(session.id) === true ? { unsent_prompt: true as const } : {}),
  };
}

/**
 * The children of `sessionId` in `profileId`: live ones and those archived
 * since `since`, newest first, at most `PEER_ROUTE_LIMITS.chats`.
 */
export function sessionPeers(
  deps: SessionPeersDeps,
  input: { sessionId: string; profileId: string; since: Date },
): SessionPeersResponse {
  const { rows, more } = deps.links.children(
    input.sessionId,
    input.profileId,
    input.since,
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
    chats.push(peerChatEntry(deps, session, link, input.profileId));
  }
  return { chats, more };
}

/**
 * `GET /api/sessions/:id/peers` (X12), local and SSH only: the owner's view of
 * the chats `sessionId` started, in its own profile. An unknown chat throws
 * the store's 404.
 */
export function ownerSessionPeers(
  deps: SessionPeersDeps & { projects: Pick<ProjectStore, 'get'> },
  sessionId: string,
  now: number,
): SessionPeersResponse {
  const session = deps.sessions.get(sessionId);
  const profileId = deps.projects.get(session.project_id).profile_id;
  return sessionPeers(deps, {
    sessionId: session.id,
    profileId,
    since: new Date(now - PEER_ROUTE_LIMITS.recentMs),
  });
}

/**
 * The peer list (peer agents X11, roadmap 3.9): the accounts a calling agent
 * may name in `start`, as `puddle-peer list` shows them. Only the caller's
 * profile's accounts are read, and only from what Puddle already holds: the
 * account rows, the adapters' catalogues, the live chats' limit marks and each
 * adapter's cached usage reading, read with `refresh: false` so no usage probe
 * starts.
 *
 * `peerLimitReading` is the limit rule `start` reuses (X12): an account is
 * limited when a live chat of it shows its limit, or when its fullest cached
 * usage window reads 95 per cent or more.
 */
import {
  PEER_NO_NOTE,
  PEER_ROUTE_LIMITS,
  type Account,
  type PeerAccount,
  type PeerLimitReading,
  type PeerListQuery,
  type PeerListResponse,
  type Session,
  type SessionStatus,
} from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { SessionStore } from '../db/stores/sessions.js';

/** What the list reads of an adapter. */
export type PeerListAdapter = Pick<AgentAdapter, 'id' | 'displayName'> &
  Partial<
    Pick<
      AgentAdapter,
      | 'scriptedTurns'
      | 'prepareHeadlessLaunch'
      | 'launchOptions'
      | 'readSubscriptionUsage'
      | 'windowsCommandShell'
      | 'peerWaitCapSeconds'
    >
  >;

export interface PeerListingDeps {
  accounts: Pick<AccountStore, 'list'>;
  sessions: Pick<SessionStore, 'listByStatus'>;
  adapters: { has(id: string): boolean; get(id: string): PeerListAdapter };
}

/** The fullest cached window at or above this reads as limited. */
export const PEER_LIMITED_PERCENT = 95;

/** A chat in one of these states shows a live limit mark. */
const LIVE: SessionStatus[] = ['starting', 'running', 'waiting_input'];

const UNKNOWN: PeerLimitReading = Object.freeze({
  state: 'unknown',
  source: null,
  used_percentage: null,
  read_at: null,
});

/** Accounts with a live chat that shows its limit, from one read of the live chats. */
export function limitedByChat(sessions: Pick<SessionStore, 'listByStatus'>): Set<number> {
  const limited = new Set<number>();
  for (const session of sessions.listByStatus(LIVE) as Session[])
    if (session.account_id !== null && session.limit_reached_at) limited.add(session.account_id);
  return limited;
}

/** The limit state of one account. Never starts a usage read. */
export function peerLimitReading(
  account: Account,
  adapter: PeerListAdapter | null,
  chatLimited: boolean,
): PeerLimitReading {
  if (chatLimited)
    return { state: 'limited', source: 'chat', used_percentage: null, read_at: null };
  if (!adapter?.readSubscriptionUsage) return UNKNOWN;
  try {
    const { reading } = adapter.readSubscriptionUsage(account, { refresh: false });
    const windows = reading.value ?? [];
    if (windows.length === 0) return UNKNOWN;
    const fullest = Math.max(...windows.map((window) => window.used_percentage));
    if (!Number.isFinite(fullest) || fullest < 0) return UNKNOWN;
    return {
      state: fullest >= PEER_LIMITED_PERCENT ? 'limited' : 'clear',
      source: 'usage',
      used_percentage: fullest,
      read_at: reading.capturedAt === null ? null : new Date(reading.capturedAt).toISOString(),
    };
  } catch {
    // A reading that cannot be read says nothing about the limit.
    return UNKNOWN;
  }
}

function describe(
  account: Account,
  adapter: PeerListAdapter | null,
  chatLimited: boolean,
  callerAccountId: number | null,
): PeerAccount {
  const access = account.peer_access ?? 'off';
  const startAccess = access === 'full' || access === 'start_only';
  const limit = peerLimitReading(account, adapter, chatLimited);
  const reason =
    adapter === null
      ? 'agent_unavailable'
      : !startAccess
        ? 'account_peer_off'
        : !account.logged_in
          ? 'account_logged_out'
          : limit.state === 'limited'
            ? 'account_limited'
            : null;
  const scripted = adapter?.scriptedTurns === true;
  const note = account.peer_note ?? null;
  return {
    id: account.id,
    account: account.label,
    provider: account.agent_type,
    provider_name: adapter?.displayName ?? account.agent_type,
    logged_in: account.logged_in,
    startable: reason === null,
    reason,
    askable: scripted && startAccess,
    modes:
      scripted && adapter?.prepareHeadlessLaunch ? ['interactive', 'headless'] : ['interactive'],
    models: adapter?.launchOptions
      ? adapter.launchOptions.models.map((model) => ({ ...model }))
      : 'any',
    efforts: adapter?.launchOptions ? [...adapter.launchOptions.efforts] : [],
    limit,
    note: note === null || note.length === 0 ? PEER_NO_NOTE : note,
    note_set: note !== null && note.length > 0,
    same_account_as_you: account.id === callerAccountId,
  };
}

/**
 * The list for a caller in `profileId`. `all` shows accounts that cannot be
 * started now. Without it they are counted in `hidden`.
 */
export function listPeers(
  deps: PeerListingDeps,
  input: { profileId: string; callerAccountId: number | null; query: PeerListQuery },
): PeerListResponse {
  const accounts = deps.accounts
    .list(input.profileId)
    .filter((account) => account.profile_id === input.profileId)
    .filter(
      (account) =>
        input.query.provider === undefined || account.agent_type === input.query.provider,
    );
  const chatLimited = limitedByChat(deps.sessions);
  const shown: PeerAccount[] = [];
  let hidden = 0;
  for (const account of accounts) {
    const adapter = deps.adapters.has(account.agent_type)
      ? deps.adapters.get(account.agent_type)
      : null;
    const entry = describe(account, adapter, chatLimited.has(account.id), input.callerAccountId);
    if ((!entry.startable && input.query.all !== '1') || shown.length >= PEER_ROUTE_LIMITS.accounts)
      hidden += 1;
    else shown.push(entry);
  }
  return { accounts: shown, hidden };
}

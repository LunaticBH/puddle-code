/**
 * Start (peer agents X12, roadmap 3.3, 3.6, 3.7, 3.11 and 3.14): a caller
 * starts a child on an account of its own profile. Every check that needs no
 * write runs first, in this order, and a refusal writes nothing:
 *
 * 1. The profile's peer switch, then a repeated request id, which returns the
 *    first chat, or 409 `request_conflict` for another body or an id the
 *    caller gave an ask or a cancel.
 * 2. The account, by id then by label, only among the caller's profile's
 *    accounts, so another profile's account is answered as a missing one.
 * 3. The account's peer access, login and limit, and whether its chats can
 *    take exact asks in the chosen mode: scripted turns and that mode's exact
 *    channel (X35).
 * 4. The model and effort, as creation checks them.
 * 5. Folder trust: the target account's own recorded answer, read only.
 * 6. Each limit the owner set, and the one live writer per folder.
 *
 * The child is created through managed creation: no prompt of the caller's.
 * A headless child, or an interactive one whose adapter declares
 * `promptlessAsk`, gets no launch prompt at all, not even the profile's
 * folder note (X37). Any other interactive child keeps that note as its
 * launch prompt until the input gate ships (X40, D35). Either way the first
 * ask's header carries the note too,
 * a `Peer of` title unless the caller gave one, the caller's own worktree and
 * project, `unattended`, and the peer creation caller, whose row
 * commits with the session. Skip is on only when the target account may skip
 * and the owner did not set `neverSkip`. It is never taken from the caller and
 * no request can carry it. The limits are counted again inside the session
 * insert transaction, before the row is written, so two starts at once cannot
 * both pass a limit. The first ask is X13.
 */
import { createHash } from 'node:crypto';
import {
  effortsFor,
  type Account,
  type AgentEffort,
  type AgentModel,
  type CreateSessionRequest,
  type PeerStartRequest,
  type PeerStartResponse,
  type Session,
} from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { EventStore } from '../db/stores/events.js';
import type {
  PeerChildPattern,
  PeerLifetime,
  PeerLink,
  PeerLinkStore,
  PeerPosition,
} from '../db/stores/peer-links.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { ApiError } from '../http/errors.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import type { PuddlePaths } from '../paths.js';
import type { SessionCreationCaller } from '../sessions/creation/caller.js';
import { checkLaunchOptions } from '../sessions/launch-options.js';
import { folderTrustAsks, ownFolderTrust } from '../sessions/migration/folder-trust.js';
import { targetAccountSkip } from '../sessions/migration/move-options.js';
import type { SessionService } from '../sessions/service.js';
import { peerCreationCaller } from './creation-caller.js';
import { cleanPeerLabel } from './first-message.js';
import { limitedByChat, peerLimitReading } from './listing.js';
import { accountIn } from './session-peers.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;
/** The start schema's longest title. */
const PEER_TITLE_MAX = 200;

export interface PeerStartDeps {
  sessions: Pick<SessionStore, 'get' | 'listByStatus'>;
  accounts: Pick<AccountStore, 'get' | 'list'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: PeerLinkStore;
  events: Pick<EventStore, 'record'>;
  adapters: { has(id: string): boolean; get(id: string): AgentAdapter };
  paths: Pick<PuddlePaths, 'profilesDir'>;
  service: Pick<SessionService, 'create'>;
  /** The caller's ask and cancel request ids (X13), which share its namespace. */
  asks?: { requestTaken(callerSessionId: string, requestId: string): boolean };
  now?: () => number;
}

/** The calling chat, from its grant. */
export interface PeerStartCaller {
  readonly profileId: string;
  readonly sessionId: string;
}

/**
 * The digest of a start body without its request id, in a fixed key order.
 * A repeated id with this digest returns the first chat.
 */
export function peerStartDigest(body: PeerStartRequest): string {
  const fields = [
    body.account,
    body.model ?? null,
    body.effort ?? null,
    body.effort_optional ?? null,
    body.mode ?? null,
    body.title ?? null,
    body.access,
    body.lifetime,
    body.pattern ?? null,
  ];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

/** Whole seconds until a window that holds `oldest` frees its first place. */
function secondsUntil(oldest: string | null, windowMs: number, at: number): number | undefined {
  if (oldest === null) return undefined;
  const opens = Date.parse(oldest) + windowMs;
  if (!Number.isFinite(opens)) return undefined;
  return Math.max(1, Math.ceil((opens - at) / 1000));
}

/**
 * The title of a child started with no `--title` (X37, D30), the same for
 * every provider: `Peer of "{caller title}" on {account label}`, each part
 * cleaned as the child header cleans it. It is the owner's `title` column, so
 * an owner rename wins, and the provider's own name stays in `agent_title`.
 */
export function peerDefaultTitle(
  caller: Pick<Session, 'title' | 'agent_title'>,
  account: Pick<Account, 'label'>,
): string {
  const title = cleanPeerLabel(caller.title ?? caller.agent_title ?? null, 'Untitled chat');
  const label = cleanPeerLabel(account.label, 'unknown');
  return `Peer of "${title}" on ${label}`.slice(0, PEER_TITLE_MAX);
}

/** The refusal code of an error `SessionService.create` threw. */
function createRefusal(error: unknown): PeerRouteError {
  if (error instanceof PeerRouteError) return error;
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'effort_unsupported':
      case 'launch_options_unsupported':
      case 'account_logged_out':
        return new PeerRouteError(error.code);
      case 'agent_mode':
        return new PeerRouteError('launch_options_unsupported');
      case 'foreign_account':
        return new PeerRouteError('account_unavailable');
      case 'host_maintenance':
        throw error;
    }
  }
  return new PeerRouteError('start_failed');
}

export class PeerStarts {
  private readonly now: () => number;
  /** Starts in flight, by caller and request id. */
  private readonly pending = new Map<
    string,
    { digest: string; outcome: Promise<PeerStartResponse> }
  >();

  constructor(private readonly deps: PeerStartDeps) {
    this.now = deps.now ?? Date.now;
  }

  async start(caller: PeerStartCaller, body: PeerStartRequest): Promise<PeerStartResponse> {
    this.peerControlOn(caller.profileId);
    const digest = peerStartDigest(body);
    const key = `${caller.sessionId}\n${body.request_id}`;
    const running = this.pending.get(key);
    if (running) {
      if (running.digest !== digest) throw new PeerRouteError('request_conflict');
      return running.outcome;
    }
    const first = this.deps.links.byRequest(caller.sessionId, body.request_id);
    if (first) {
      if (first.intent_digest !== digest || first.profile_id !== caller.profileId)
        throw new PeerRouteError('request_conflict');
      return this.reply(first, caller.profileId);
    }
    // An ask or cancel id is never a start's: observing it must find one thing.
    if (this.deps.asks?.requestTaken(caller.sessionId, body.request_id))
      throw new PeerRouteError('request_conflict');
    const outcome = this.run(caller, body, digest);
    this.pending.set(key, { digest, outcome });
    try {
      return await outcome;
    } finally {
      this.pending.delete(key);
    }
  }

  private peerControlOn(profileId: string): void {
    if (this.deps.profiles.getSettings(profileId).peerControl !== true)
      throw new PeerRouteError('peer_control_off');
  }

  private async run(
    caller: PeerStartCaller,
    body: PeerStartRequest,
    digest: string,
  ): Promise<PeerStartResponse> {
    const { deps } = this;
    const own = deps.sessions.get(caller.sessionId);
    const position: PeerPosition = deps.links.position(own.id) ?? {
      root_session_id: own.id,
      depth: 0,
    };
    // 2. The account, among the caller's profile's accounts only.
    const account = this.account(caller.profileId, body.account);
    if (account === null || !deps.adapters.has(account.agent_type))
      throw new PeerRouteError('account_unavailable');
    const adapter = deps.adapters.get(account.agent_type);
    // 3. Its peer access, login, limit and asks.
    this.startable(account);
    if (!account.logged_in) throw new PeerRouteError('account_logged_out');
    const chatLimited = limitedByChat(deps.sessions).has(account.id);
    if (peerLimitReading(account, adapter, chatLimited).state === 'limited')
      throw new PeerRouteError('account_limited');
    // The chosen mode needs its exact channel, the one the owner prepares (X35).
    // A CLI too old for it reads fallback and is refused at the first ask.
    const mode = body.mode ?? 'interactive';
    const channel =
      mode === 'headless' ? adapter.prepareHeadlessLaunch : adapter.prepareLifecycleLaunch;
    if (adapter.scriptedTurns !== true || !channel) throw new PeerRouteError('peer_not_askable');
    // 4. Model and effort.
    const choice = this.choice(adapter, body);
    // 5. Folder trust: read only, nothing is carried while nobody is present.
    const folder = own.worktree_path;
    if (
      folderTrustAsks(adapter, mode) &&
      ownFolderTrust(deps, adapter, account, folder).state !== 'trusted'
    )
      throw new PeerRouteError('folder_trust_required');
    // 6. The owner's limits and the one writer per folder.
    this.limits(caller, position, body.access);

    const pattern: PeerChildPattern =
      body.pattern === 'consult' ? 'consult' : body.access === 'write' ? 'delegate' : 'review';
    const lifetime: PeerLifetime = body.pattern === 'consult' ? 'one_shot' : body.lifetime;
    const settings = deps.profiles.getSettings(caller.profileId);
    const skip = targetAccountSkip(adapter, settings, account);
    const input: CreateSessionRequest = {
      project_id: own.project_id,
      account_id: account.id,
      join_worktree: folder,
      separate_branch: false,
      separate_worktree: false,
      title: body.title ?? peerDefaultTitle(own, account),
      ...(skip ? { skip_permissions: true } : {}),
      ...(choice.model !== null ? { model: choice.model } : {}),
      ...(choice.effort !== null ? { effort: choice.effort } : {}),
    };
    const creation = this.creation(caller, position, body, account, pattern, lifetime, digest);
    let failure: unknown = null;
    try {
      // No launch prompt for a headless child, or an interactive one whose
      // adapter was shown askable without one: the folder note goes only in
      // the child header (X37, D29). Any other interactive child keeps the
      // note as its launch prompt, so its control waits for that turn before
      // the first ask (X40, D35).
      const omitNote = mode === 'headless' || adapter.promptlessAsk !== undefined;
      await deps.service.create(input, mode, undefined, creation, {
        unattended: true,
        ...(omitNote ? { launchNote: 'omit' as const } : {}),
      });
    } catch (error) {
      failure = error;
    }
    // A chat that exists is the outcome, even when its launch failed: its
    // status says so, and a repeated request id returns the same chat.
    const link = deps.links.byRequest(caller.sessionId, body.request_id);
    if (link === null || link.intent_digest !== digest) throw createRefusal(failure);
    this.record(caller, link, account);
    return this.reply(link, caller.profileId);
  }

  /** An account of `profileId` by id, else by a label only one account holds. */
  private account(profileId: string, name: string): Account | null {
    const accounts = this.deps.accounts
      .list(profileId)
      .filter((account) => account.profile_id === profileId);
    if (/^[1-9][0-9]{0,15}$/.test(name)) {
      const byId = accounts.find((account) => account.id === Number(name));
      if (byId) return byId;
    }
    const byLabel = accounts.filter((account) => account.label === name);
    return byLabel.length === 1 ? byLabel[0]! : null;
  }

  private startable(account: Pick<Account, 'peer_access'>): void {
    const access = account.peer_access ?? 'off';
    if (access !== 'full' && access !== 'start_only') throw new PeerRouteError('account_peer_off');
  }

  /** The model and effort to create with: checked as creation checks them. */
  private choice(
    adapter: AgentAdapter,
    body: PeerStartRequest,
  ): { model: AgentModel | null; effort: AgentEffort | null } {
    const model = body.model ?? null;
    let effort = body.effort ?? null;
    if (effort !== null && body.effort_optional === true) {
      const efforts = adapter.launchOptions ? effortsFor(adapter.launchOptions, model) : [];
      if (efforts.length === 0) effort = null;
    }
    try {
      // The runtime release check runs in creation, with the selected release.
      return checkLaunchOptions(
        adapter,
        { ...(model !== null ? { model } : {}), ...(effort !== null ? { effort } : {}) },
        () => true,
      );
    } catch (error) {
      throw createRefusal(error);
    }
  }

  /** Each limit the owner set (3.6), and at most one live writer per folder (3.17). */
  private limits(caller: PeerStartCaller, position: PeerPosition, access: 'read' | 'write'): void {
    const { links } = this.deps;
    const limits = this.deps.profiles.getSettings(caller.profileId).peerLimits;
    const at = this.now();
    const maxDepth = limits.maxDepth ?? null;
    if (maxDepth !== null && position.depth >= maxDepth) throw new PeerRouteError('depth_exceeded');
    const maxChildren = limits.maxChildren ?? null;
    if (
      maxChildren !== null &&
      links.liveChildren(caller.sessionId, caller.profileId) >= maxChildren
    )
      throw new PeerRouteError('children_exceeded');
    const maxLive = limits.maxLive ?? null;
    if (maxLive !== null && links.liveInProfile(caller.profileId) >= maxLive)
      throw new PeerRouteError('profile_peers_exceeded');
    const maxDay = limits.maxStartsPerDay ?? null;
    if (maxDay !== null && links.startsInLastDay(position.root_session_id, new Date(at)) >= maxDay)
      throw new PeerRouteError(
        'budget_exhausted',
        secondsUntil(
          links.oldestStartInLastDay(position.root_session_id, new Date(at)),
          DAY_MS,
          at,
        ),
      );
    const maxRate = limits.maxStartsPer10Min ?? null;
    if (maxRate !== null) {
      const recent = links.startsByCallerSince(caller.sessionId, new Date(at - TEN_MINUTES_MS));
      if (recent.count >= maxRate)
        throw new PeerRouteError(
          'start_rate_exceeded',
          secondsUntil(recent.oldest, TEN_MINUTES_MS, at),
        );
    }
    if (access === 'write' && links.liveWritersBeside(caller.sessionId, caller.profileId) > 0)
      throw new PeerRouteError('worktree_writer_busy');
  }

  /**
   * The peer creation caller. Its check runs at every step of creation: the
   * switch and the account's peer access each time, and the limits until the
   * row is written, inside the insert transaction. After that the new chat is
   * counted, so counting again would refuse the chat that was just admitted.
   */
  private creation(
    caller: PeerStartCaller,
    position: PeerPosition,
    body: PeerStartRequest,
    account: Account,
    pattern: PeerChildPattern,
    lifetime: PeerLifetime,
    digest: string,
  ): SessionCreationCaller {
    let recorded = false;
    const check = () => {
      this.peerControlOn(caller.profileId);
      this.startable(this.deps.accounts.get(account.id));
      if (!recorded) this.limits(caller, position, body.access);
    };
    const inner = peerCreationCaller(
      this.deps.links,
      {
        kind: 'child',
        profileId: caller.profileId,
        callerSessionId: caller.sessionId,
        pattern,
        access: body.access,
        lifetime,
        requestId: body.request_id,
        intentDigest: digest,
      },
      { check, now: () => new Date(this.now()) },
    );
    return {
      ...inner,
      record(sessionId) {
        inner.record(sessionId);
        recorded = true;
      },
    };
  }

  /** Ids, codes and counts only (3.8). */
  private record(caller: PeerStartCaller, link: PeerLink, account: Account): void {
    this.deps.events.record(caller.sessionId, 'peer_started', {
      chat_id: link.session_id,
      account_id: account.id,
      pattern: link.pattern,
      access: link.access,
      lifetime: link.lifetime,
      depth: link.depth,
    });
    this.deps.events.record(link.session_id, 'peer_started_by', { caller_id: caller.sessionId });
  }

  private reply(link: PeerLink, profileId: string): PeerStartResponse {
    const session = this.deps.sessions.get(link.session_id);
    const account = accountIn(this.deps.accounts, session.account_id, profileId);
    return {
      chat_id: session.id,
      title: session.title ?? session.agent_title ?? null,
      account: account?.label ?? null,
      account_id: account?.id ?? null,
      provider: session.agent_type ?? null,
      model: session.agent_model ?? null,
      effort: session.agent_effort ?? null,
      mode: session.agent_mode ?? 'interactive',
      access: link.access,
      lifetime: link.lifetime,
      depth: link.depth,
      status: session.status,
    };
  }
}

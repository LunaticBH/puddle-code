/**
 * Move (peer agents X16, roadmap 3.16, D19, D22): a chat continues itself on
 * another account or provider after its turn ends.
 *
 * `move` schedules one `peer_moves` row and answers at once. Every check that
 * needs no write runs first, and a refusal writes nothing: the profile's peer
 * switch, a repeated request id, the chat (only the calling chat in this
 * version), one unsettled move per chat, the account among the profile's own,
 * `same_chat`, the account's peer access, login and limit, the kind, the
 * model and effort, folder trust read only, a continue's first message, and
 * each limit the owner set. On the same agent the model and effort checked
 * are the ones the chat will run with: what the move names, else the chat's
 * stored ones (X51).
 *
 * The move runs once, when the moved chat's status says its turn ended
 * (`waiting_input`), never at scheduling and with no polling. A chat that
 * stops instead (`exited`, `interrupted`, `archived`) cancels its pending
 * move with the reason, so an owner's stop is never overridden. The row goes from `pending` to `running` in one update, so it
 * can never run twice. A daemon that stopped during a run marks it failed at
 * boot and never runs it again. A hand over with `stop_source` waits in
 * `stopping_source` until the new chat reads running, then stops the source
 * once through the queued runtime stop. The owner may cancel a pending move,
 * and a waiting source stop, which keeps the source.
 *
 * Skip follows the target account and is never copied. Folder trust is never
 * written. A continue keeps its placement and counts against its root through
 * its row. A hand over counts through its `peer_links` row, which takes the
 * source's root and depth, so no move resets a budget.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  type Account,
  type PeerMoveCancelResponse,
  type PeerMoveNoteResponse,
  type PeerMoveKind,
  type PeerMoveRequest,
  type PeerMoveResponse,
  type PeerObserveResponse,
  type PeerStopOutcome,
  type SessionStatus,
} from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import type { Db } from '../db/db.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { EventStore } from '../db/stores/events.js';
import type { PeerLinkStore, PeerPosition } from '../db/stores/peer-links.js';
import { PeerMoveStore, type PeerMove } from '../db/stores/peer-moves.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { ApiError } from '../http/errors.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import type { PuddlePaths } from '../paths.js';
import { folderTrustAsks, ownFolderTrust } from '../sessions/migration/folder-trust.js';
import type { SessionService } from '../sessions/service.js';
import { peerAccountByName, peerLaunchChoice, peerStartable } from './account-choice.js';
import type { PeerAskCaller, PeerControlRequests } from './asks.js';
import { limitedByChat, peerLimitReading } from './listing.js';
import { assertMoveMessageFits } from './move-note.js';
import {
  continueMessage,
  keptLaunchChoice,
  runContinue,
  runHandOver,
  type PeerMoveOutcome,
  type PeerMoveRunDeps,
} from './move-run.js';
import { normalisePeerText } from './prompt-text.js';
import { PEER_MOVE_LIMITS } from '@puddle/shared';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The status that says the moved chat's turn ended and it waits at its prompt. */
const TURN_ENDED: SessionStatus = 'waiting_input';
/**
 * The statuses that say the moved chat stopped, by the owner, a kill, a failed
 * spawn, an interruption or archive: a pending move is cancelled, never run,
 * so a move never resumes or replaces a chat its owner stopped.
 */
const CHAT_ENDED: Readonly<Partial<Record<SessionStatus, string>>> = {
  exited: 'source_stopped',
  interrupted: 'source_stopped',
  archived: 'source_archived',
};
/** The statuses that say a hand-over chat runs. */
const NEW_CHAT_RUNS: readonly SessionStatus[] = ['running', 'waiting_input'];

export interface PeerMoveDeps extends Omit<PeerMoveRunDeps, 'moves' | 'now'> {
  db: Db;
  sessions: Pick<SessionStore, 'get' | 'listByStatus'>;
  accounts: Pick<AccountStore, 'get' | 'list'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: PeerLinkStore;
  events: Pick<EventStore, 'record'>;
  adapters: { has(id: string): boolean; get(id: string): AgentAdapter };
  paths: Pick<PuddlePaths, 'profilesDir'>;
  service: Pick<SessionService, 'create' | 'migrate' | 'migrationPreflight'>;
  /** The caller's ask, cancel and control request ids, which share its namespace. */
  requestTaken?: (callerSessionId: string, requestId: string) => boolean;
  /**
   * Stops a hand over's source once, through the queued runtime stop (X14),
   * and answers what is known of it. It is never sent again.
   */
  stopSource?: (
    sourceId: string,
    moverId: string,
    authorised: () => boolean,
  ) => Promise<PeerStopOutcome>;
  now?: () => number;
  /**
   * Windows only: why the target agent's resume launch would refuse a continue's
   * first message (cmd.exe), or null. The switch's own check, run again there.
   */
  continueRefusal?: (message: string, accountId: number) => string | null;
}

/** The digest of a move body without its request id, in a fixed key order. */
export function peerMoveDigest(body: PeerMoveRequest): string {
  const fields = [
    body.chat ?? null,
    body.account,
    body.model ?? null,
    body.effort ?? null,
    body.effort_optional ?? null,
    body.note,
    body.take_children ?? false,
    body.stop_source ?? false,
  ];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

function secondsUntil(oldest: string | null, at: number): number | undefined {
  if (oldest === null) return undefined;
  const opens = Date.parse(oldest) + DAY_MS;
  return Number.isFinite(opens) ? Math.max(1, Math.ceil((opens - at) / 1000)) : undefined;
}

export class PeerMoves implements PeerControlRequests {
  readonly store: PeerMoveStore;
  private readonly now: () => number;
  private readonly work = new Set<Promise<void>>();
  /** Continues still reading their preflight: nothing has stopped, so Cancel still works. */
  private readonly preflighting = new Set<string>();
  private closed = false;

  constructor(private readonly deps: PeerMoveDeps) {
    this.store = new PeerMoveStore(deps.db);
    this.now = deps.now ?? Date.now;
  }

  /** Once at boot: a run a stopped daemon left is recorded failed, never run again. */
  boot(): void {
    for (const move of this.store.running()) this.settle(move, 'running', 'failed', 'interrupted');
  }

  // ---- Scheduling ----

  move(caller: PeerAskCaller, body: PeerMoveRequest): PeerMoveResponse {
    const { deps } = this;
    if (this.closed) throw ApiError.conflict('host_maintenance', 'The daemon is stopping');
    this.peerControlOn(caller.profileId);
    const digest = peerMoveDigest(body);
    const first = this.store.byRequest(caller.sessionId, body.request_id);
    if (first) {
      if (first.intent_digest !== digest || first.profile_id !== caller.profileId)
        throw new PeerRouteError('request_conflict');
      return this.reply(first);
    }
    if (
      deps.links.byRequest(caller.sessionId, body.request_id) !== null ||
      deps.requestTaken?.(caller.sessionId, body.request_id) === true
    )
      throw new PeerRouteError('request_conflict');
    // Moving one of the caller's children is X32.
    if (body.chat !== undefined && body.chat !== caller.sessionId)
      throw new PeerRouteError('unknown_chat');
    const own = deps.sessions.get(caller.sessionId);
    if (this.store.unsettledOf(own.id) !== null) throw new PeerRouteError('move_pending');
    const account = peerAccountByName(deps.accounts, caller.profileId, body.account);
    if (account === null || !deps.adapters.has(account.agent_type))
      throw new PeerRouteError('account_unavailable');
    if (account.id === own.account_id) throw new PeerRouteError('same_chat');
    const adapter = deps.adapters.get(account.agent_type);
    this.usable(account, adapter);
    const kind: PeerMoveKind =
      account.agent_type === own.agent_type && adapter.capabilities.migratableSessions
        ? 'continue'
        : 'hand_over';
    if (kind === 'continue' && body.stop_source === true)
      throw new PeerRouteError('stop_source_unsupported');
    const mode = own.agent_mode ?? 'interactive';
    if (kind === 'hand_over') {
      const channel =
        mode === 'headless' ? adapter.prepareHeadlessLaunch : adapter.prepareLifecycleLaunch;
      if (adapter.scriptedTurns !== true || !channel) throw new PeerRouteError('peer_not_askable');
    }
    const choice = peerLaunchChoice(adapter, body);
    // The same agent keeps the chat's stored pair for what the move does not
    // name (X51), so that pair is checked as agent-settings checks a choice.
    // The switch and creation check it again, with the selected release.
    if (account.agent_type === own.agent_type) {
      const kept = keptLaunchChoice(own, choice, adapter.launchOptions);
      peerLaunchChoice(adapter, {
        ...(kept.model !== null ? { model: kept.model } : {}),
        ...(kept.effort !== null ? { effort: kept.effort } : {}),
      });
    }
    // Folder trust: read only, never written, for either kind (3.14).
    if (
      folderTrustAsks(adapter, mode) &&
      ownFolderTrust(deps, adapter, account, own.worktree_path).state !== 'trusted'
    )
      throw new PeerRouteError('folder_trust_required');
    const note = normalisePeerText(body.note, PEER_MOVE_LIMITS.noteBytes, 'prompt_too_large');
    // A continue's note becomes the chat's first message on the target. One
    // that cannot work is refused now, not dropped at the turn end (X51).
    if (kind === 'continue')
      assertMoveMessageFits(
        continueMessage(deps, own, { target_account_id: account.id, note }),
        deps.platform ?? process.platform,
        deps.continueRefusal && ((message) => deps.continueRefusal!(message, account.id)),
      );
    const position: PeerPosition = deps.links.position(own.id) ?? {
      root_session_id: own.id,
      depth: 0,
    };
    this.limits(caller.profileId, position, kind);
    const move = this.store.insert({
      id: randomUUID(),
      profile_id: caller.profileId,
      session_id: own.id,
      caller_session_id: caller.sessionId,
      request_id: body.request_id,
      intent_digest: digest,
      root_session_id: position.root_session_id,
      kind,
      target_account_id: account.id,
      model: choice.model,
      effort: choice.effort,
      note,
      take_children: kind === 'hand_over' && body.take_children === true,
      stop_source: kind === 'hand_over' && body.stop_source === true,
      created_at: new Date(this.now()).toISOString(),
    });
    this.event(own.id, 'peer_move_scheduled', {
      move_id: move.id,
      kind,
      account_id: account.id,
      stops_source: kind === 'continue' || move.stop_source,
    });
    return this.reply(move);
  }

  private peerControlOn(profileId: string): void {
    if (this.deps.profiles.getSettings(profileId).peerControl !== true)
      throw new PeerRouteError('peer_control_off');
  }

  /** The target account's peer access, login and usage limit, as start checks them. */
  private usable(account: Account, adapter: AgentAdapter): void {
    peerStartable(account);
    if (!account.logged_in) throw new PeerRouteError('account_logged_out');
    const chatLimited = limitedByChat(this.deps.sessions).has(account.id);
    if (peerLimitReading(account, adapter, chatLimited).state === 'limited')
      throw new PeerRouteError('account_limited');
  }

  /**
   * The owner's limits (3.6): moves and starts a day against the root, and a
   * hand over's new live chat. Each refuses only when the owner set it.
   */
  private limits(profileId: string, position: PeerPosition, kind: PeerMoveKind): void {
    const { links } = this.deps;
    const limits = this.deps.profiles.getSettings(profileId).peerLimits;
    const at = this.now();
    const day = (count: number, max: number | null | undefined) => {
      if (max !== undefined && max !== null && count >= max)
        throw new PeerRouteError(
          'budget_exhausted',
          secondsUntil(links.oldestStartInLastDay(position.root_session_id, new Date(at)), at),
        );
    };
    day(links.movesInLastDay(position.root_session_id, new Date(at)), limits.maxMovesPerDay);
    day(links.startsInLastDay(position.root_session_id, new Date(at)), limits.maxStartsPerDay);
    const maxLive = limits.maxLive ?? null;
    if (kind === 'hand_over' && maxLive !== null && links.liveInProfile(profileId) >= maxLive)
      throw new PeerRouteError('profile_peers_exceeded');
  }

  // ---- The trigger ----

  /** A chat's status changed. Wired to the session service's `status` events. */
  statusChanged(sessionId: string, status: SessionStatus): void {
    if (this.closed) return;
    if (status === TURN_ENDED) {
      const pending = this.store.pendingOf(sessionId);
      if (pending !== null) this.track(this.run(pending));
    }
    const ended = CHAT_ENDED[status];
    if (ended !== undefined) {
      const pending = this.store.pendingOf(sessionId);
      if (pending !== null) this.settle(pending, 'pending', 'cancelled', ended);
    }
    if (NEW_CHAT_RUNS.includes(status))
      for (const move of this.store.stoppingFor(sessionId)) this.track(this.stopSource(move));
  }

  private track(work: Promise<void>): void {
    const done = work.catch(() => {}).finally(() => this.work.delete(done));
    this.work.add(done);
  }

  private async run(move: PeerMove): Promise<void> {
    if (!this.store.transition(move.id, 'pending', 'running', new Date(this.now()))) return;
    const outcome = await this.outcome(move).catch((error: unknown): PeerMoveOutcome => ({
      status: 'failed',
      code:
        error instanceof PeerRouteError || error instanceof ApiError ? error.code : 'move_failed',
    }));
    if (outcome.status === 'stopping_source') {
      this.store.transition(move.id, 'running', 'stopping_source', new Date(this.now()));
      const created = this.store.get(move.id)!.new_session_id!;
      const status = this.statusOf(created);
      if (status !== null && NEW_CHAT_RUNS.includes(status))
        await this.stopSource(this.store.get(move.id)!);
      return;
    }
    this.settle(move, 'running', outcome.status, 'code' in outcome ? outcome.code : null);
  }

  private async outcome(move: PeerMove): Promise<PeerMoveOutcome> {
    const { deps } = this;
    const authorised = () => !this.closed && this.allowed(move) === null;
    const refused = this.allowed(move);
    if (refused !== null) return { status: 'failed', code: refused };
    const runDeps: PeerMoveRunDeps = { ...deps, moves: this.store, now: this.now };
    if (move.kind === 'continue') {
      // A Cancel during the preflight turns the row to `cancelled`: the
      // checks before the stop then refuse, and the switch never begins.
      const live = () => this.store.get(move.id)?.status === 'running';
      this.preflighting.add(move.id);
      try {
        return await runContinue(
          runDeps,
          move,
          () => authorised() && live(),
          () => {
            this.preflighting.delete(move.id);
            return live();
          },
        );
      } finally {
        this.preflighting.delete(move.id);
      }
    }
    const account = deps.accounts.get(move.target_account_id);
    const adapter = deps.adapters.get(account.agent_type);
    const source = deps.sessions.get(move.session_id);
    const position: PeerPosition = deps.links.position(source.id) ?? {
      root_session_id: source.id,
      depth: 0,
    };
    return runHandOver(runDeps, move, source, { adapter, account }, (recorded) => {
      const code = this.allowed(move);
      if (this.closed) throw ApiError.conflict('host_maintenance', 'The daemon is stopping');
      if (code !== null) throw new PeerRouteError(code as never);
      // Counted again until the row is written, then the new chat counts itself.
      if (!recorded) this.limits(move.profile_id, position, 'hand_over');
    });
  }

  /**
   * The checks a run repeats: peer control, and the target account's peer
   * access, login and limit. Null when the move may run, else the code.
   */
  private allowed(move: PeerMove): string | null {
    try {
      this.peerControlOn(move.profile_id);
      const account = this.deps.accounts.get(move.target_account_id);
      if (account.profile_id !== move.profile_id) return 'account_unavailable';
      this.usable(account, this.deps.adapters.get(account.agent_type));
      return null;
    } catch (error) {
      if (error instanceof PeerRouteError) return error.code;
      return 'account_unavailable';
    }
  }

  private async stopSource(move: PeerMove): Promise<void> {
    if (!this.store.transition(move.id, 'stopping_source', 'running', new Date(this.now()))) return;
    const authorised = () =>
      !this.closed && this.store.get(move.id)?.status === 'running' && this.allowed(move) === null;
    try {
      const outcome = await this.deps.stopSource?.(move.session_id, move.session_id, authorised);
      // Done only on a confirmed stop. A refused stop sent nothing, and a sent
      // stop whose exit is not confirmed is recorded so, never sent again.
      if (outcome === 'stopped') this.settle(move, 'running', 'done', null);
      else
        this.settle(
          move,
          'running',
          'failed',
          outcome === 'stop_sent' ? 'stop_uncertain' : 'stop_refused',
        );
    } catch (error) {
      this.settle(
        move,
        'running',
        'failed',
        error instanceof PeerRouteError || error instanceof ApiError ? error.code : 'stop_failed',
      );
    }
  }

  private statusOf(sessionId: string): SessionStatus | null {
    try {
      return this.deps.sessions.get(sessionId).status;
    } catch {
      return null;
    }
  }

  private settle(
    move: PeerMove,
    from: PeerMove['status'],
    to: PeerMove['status'],
    code: string | null,
  ): void {
    if (!this.store.transition(move.id, from, to, new Date(this.now()), code)) return;
    const row = this.store.get(move.id)!;
    this.event(move.session_id, 'peer_move_done', {
      move_id: move.id,
      kind: move.kind,
      account_id: move.target_account_id,
      stops_source: move.kind === 'continue' || move.stop_source,
      status: to,
      ...(code !== null ? { error_code: code } : {}),
      ...(row.new_session_id !== null ? { new_chat_id: row.new_session_id } : {}),
    });
  }

  // ---- The owner ----

  /**
   * The owner cancels `moveId` of chat `sessionId`: a pending move, a continue
   * still reading its preflight, or a hand over still waiting to stop its
   * source, which keeps the source.
   */
  cancel(sessionId: string, moveId: string): PeerMoveCancelResponse {
    const move = this.store.get(moveId);
    if (move === null || move.session_id !== sessionId)
      throw new ApiError(404, 'move_not_found', 'No such move of this chat');
    if (move.status === 'pending' || move.status === 'stopping_source')
      this.settle(move, move.status, 'cancelled', null);
    // A continue reading its preflight has stopped nothing yet.
    else if (move.status === 'running' && this.preflighting.has(moveId))
      this.settle(move, 'running', 'cancelled', null);
    const now = this.store.get(moveId)!;
    return { move_id: moveId, cancelled: now.status === 'cancelled', status: now.status };
  }

  /**
   * The note of `moveId`, a move of chat `sessionId`, for the owner (fork 118,
   * X22). Read only: nothing is written and no event names it.
   */
  note(sessionId: string, moveId: string): PeerMoveNoteResponse {
    const move = this.store.get(moveId);
    if (move === null || move.session_id !== sessionId)
      throw new ApiError(404, 'move_not_found', 'No such move of this chat');
    return { move_id: moveId, note: move.note };
  }

  // ---- Request ids (X13's shared namespace) ----

  taken(callerSessionId: string, requestId: string): boolean {
    return this.store.byRequest(callerSessionId, requestId) !== null;
  }

  observe(caller: PeerAskCaller, requestId: string): PeerObserveResponse | null {
    const move = this.store.byRequest(caller.sessionId, requestId);
    if (move === null || move.profile_id !== caller.profileId) return null;
    return { request_id: requestId, kind: 'move', move: this.reply(move) };
  }

  private reply(move: PeerMove): PeerMoveResponse {
    let account: Account | null = null;
    try {
      const found = this.deps.accounts.get(move.target_account_id);
      if (found.profile_id === move.profile_id) account = found;
    } catch {
      account = null;
    }
    return {
      scheduled: move.id,
      chat_id: move.session_id,
      kind: move.kind,
      account: account?.label ?? null,
      account_id: move.target_account_id,
      provider: account?.agent_type ?? 'unknown',
      model: move.model,
      effort: move.effort,
      take_children: move.take_children,
      stops_source: move.kind === 'continue' || move.stop_source,
      status: move.status,
      new_chat_id: move.new_session_id,
      error: move.error_code,
    };
  }

  private event(chatId: string, type: string, payload: Record<string, unknown>): void {
    try {
      this.deps.events.record(chatId, type, payload);
    } catch {
      // A record that cannot be written never undoes the move.
    }
  }

  /** Resolves once every run in flight has ended. */
  async idle(): Promise<void> {
    while (this.work.size > 0) await Promise.all([...this.work]);
  }

  /** Stops new runs and waits for the ones in flight. */
  async close(): Promise<void> {
    this.closed = true;
    await this.idle();
  }
}

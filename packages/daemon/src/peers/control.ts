/**
 * `PeerControl` (peer agents X14, roadmap 3.9, 3.10, 3.11 and 3.17): set,
 * stop and stop all for a caller, the owner's "Stop chats this chat started"
 * and the caller-end rule of D17.
 *
 * Set stores the pair through the agent-settings path, so the next launch and
 * every later resume carry it. With `now` it then restarts the chat through
 * the fingerprinted restart, only while no ask is open, no turn runs and no
 * question waits on the owner, and only when the agent's terminal is the
 * chat's one live terminal, since a restart does not recreate extra shells.
 * The busy check runs again after the inspection. A chat that does not
 * qualify keeps the stored pair for its next launch, and the answer says so.
 *
 * A stop is one exact stop through the queued runtime stop. It names the
 * runtime that owned the chat when the stop was decided, so a replacement
 * runtime is never stopped. The runtime's stop intent is durable before the
 * one send. Once it exists no stop is sent again, so a lost reply is only
 * observed. In the runtime's queue, just before that intent, an open ask on
 * the chat ends once, in Puddle only, and the link records the stop: the stop
 * ends the turn and nothing else reaches the child. A stop refused before
 * then writes nothing. A stop by a caller or by a caller's end never reaches
 * a chat the owner took over, or what is below it.
 *
 * Admission runs every check that needs no write first, and a refusal writes
 * nothing. The request id of a set or a stop is kept for as long as the
 * daemon runs, in a bounded ledger: a repeat gets the first answer, a reuse
 * for anything else is `request_conflict`. Events carry ids and codes only.
 * No timer or loop runs while nothing is being set or stopped.
 */
import { createHash } from 'node:crypto';
import {
  effortsFor,
  PEER_STOP_LISTED,
  type AgentEffort,
  type AgentModel,
  type AgentSettings,
  type AgentSettingsRequest,
  type PeerObserveResponse,
  type PeerSetRequest,
  type PeerSetResponse,
  type PeerStopOutcome,
  type PeerStopRequest,
  type PeerStopResponse,
  type RestartSessionRuntimeRequest,
  type SessionRuntimeInspection,
} from '@puddle/shared';
import type { AccountStore } from '../db/stores/accounts.js';
import type { EventStore } from '../db/stores/events.js';
import type { PeerLink, PeerLinkStore } from '../db/stores/peer-links.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { ApiError } from '../http/errors.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import type { PeerAskCaller, PeerAsks } from './asks.js';
import { peerSubtree } from './subtree.js';
import { peerTargetAllowed } from './turn-caller.js';

/** The most set and stop request ids kept; the oldest finished one goes first. */
export const PEER_CONTROL_REQUESTS = 4096;

/** An agent runtime's main terminal: the one a restart recreates. */
const AGENT_TERMINAL = 'agent';

export type PeerStopBy = 'caller' | 'owner' | 'lifetime' | 'move';

export interface PeerControlDeps {
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: Pick<
    PeerLinkStore,
    'get' | 'position' | 'byRequest' | 'inTree' | 'markStop' | 'profileOf'
  >;
  runtimes: Pick<RuntimeStore, 'get' | 'ownerOf' | 'stopRequested'>;
  events: Pick<EventStore, 'record'>;
  asks: Pick<
    PeerAsks,
    'store' | 'openOn' | 'endOnStop' | 'attachControl' | 'requestTaken' | 'callerEnded'
  >;
  /**
   * The queued runtime stop (`RuntimeControls.stop`). `review` runs in the
   * runtime's queue after its dispatch checks, just before the durable stop
   * intent and the one send.
   */
  controls: {
    stop(
      sessionId: string,
      authorised: () => boolean,
      review?: (state: unknown, askedAtMs: number) => void,
    ): Promise<void>;
  };
  /** Whether the chat has an open prompt its adapter reports (3.12). */
  pendingPrompt?: (sessionId: string) => boolean;
  /** Whether the runtime holds a turn that has not settled (`runtime-results/pending.ts`). */
  unsettledTurn?: (runtimeId: string) => boolean;
  /** Whether the chat still has daemon-owned legacy terminals, which no runtime stop reaches. */
  legacyLive?: (sessionId: string) => boolean;
  /** The agent-settings path and the fingerprinted restart (`SessionService`). */
  service: {
    agentSettings(id: string): AgentSettings;
    updateAgentSettings(id: string, request: AgentSettingsRequest): AgentSettings;
    inspectRuntime(id: string, authorised: () => boolean): Promise<SessionRuntimeInspection>;
    restartRuntime(
      id: string,
      request: RestartSessionRuntimeRequest,
      authorised: () => boolean,
    ): Promise<unknown>;
  };
  now?: () => number;
}

type Answer =
  { kind: 'set'; set: PeerSetResponse } | { kind: 'stop'; chats: PeerStopResponse['chats'] };

interface Entry {
  profileId: string;
  digest: string;
  answer: Promise<Answer>;
  /** The settled answer, for `observe`. */
  done: Answer | null;
}

function digestOf(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** A refusal of the agent-settings path, as the set route answers it. */
function settingsRefusal(error: unknown): PeerRouteError {
  if (error instanceof PeerRouteError) return error;
  if (error instanceof ApiError) {
    if (error.code === 'effort_unsupported' || error.code === 'launch_options_unsupported')
      return new PeerRouteError(error.code);
    if (error.code === 'not_found') return new PeerRouteError('unknown_chat');
    if (error.code === 'host_maintenance') throw error;
  }
  return new PeerRouteError('launch_options_unsupported');
}

export class PeerControl {
  private readonly now: () => number;
  private readonly requests = new Map<string, Entry>();
  /** One stop in flight per runtime: a second asker shares its outcome. */
  private readonly stopping = new Map<string, Promise<PeerStopOutcome>>();
  private readonly work = new Set<Promise<unknown>>();
  private closed = false;

  constructor(private readonly deps: PeerControlDeps) {
    this.now = deps.now ?? Date.now;
    deps.asks.attachControl({
      taken: (callerSessionId, requestId) =>
        this.requests.has(this.key(callerSessionId, requestId)),
      observe: (caller, requestId) => this.observe(caller, requestId),
    });
  }

  // ---- Request ids ----

  private key(callerSessionId: string, requestId: string): string {
    return `${callerSessionId}\u0000${requestId}`;
  }

  /** The first answer of a repeated request id, or null when the id is new. */
  private repeated(
    caller: PeerAskCaller,
    requestId: string,
    digest: string,
  ): Promise<Answer> | null {
    const entry = this.requests.get(this.key(caller.sessionId, requestId));
    if (entry === undefined) {
      const { asks, links } = this.deps;
      if (
        asks.requestTaken(caller.sessionId, requestId) ||
        links.byRequest(caller.sessionId, requestId) !== null
      )
        throw new PeerRouteError('request_conflict');
      return null;
    }
    if (entry.digest !== digest || entry.profileId !== caller.profileId)
      throw new PeerRouteError('request_conflict');
    return entry.answer;
  }

  private remember(
    caller: PeerAskCaller,
    requestId: string,
    digest: string,
    answer: Promise<Answer>,
  ) {
    if (this.requests.size >= PEER_CONTROL_REQUESTS)
      for (const [key, entry] of this.requests)
        if (entry.done !== null) {
          this.requests.delete(key);
          break;
        }
    const entry: Entry = { profileId: caller.profileId, digest, answer, done: null };
    this.requests.set(this.key(caller.sessionId, requestId), entry);
    const tracked = answer.then(
      (done) => {
        entry.done = done;
      },
      () => {
        // A request that failed after admission keeps its id taken.
      },
    );
    this.track(tracked);
  }

  private observe(caller: PeerAskCaller, requestId: string): PeerObserveResponse | null {
    const entry = this.requests.get(this.key(caller.sessionId, requestId));
    if (entry === undefined || entry.profileId !== caller.profileId || entry.done === null)
      return null;
    return { request_id: requestId, ...entry.done };
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.work.add(promise);
    void promise.then(
      () => this.work.delete(promise),
      () => this.work.delete(promise),
    );
    return promise;
  }

  private open(caller: PeerAskCaller): void {
    if (this.closed) throw ApiError.conflict('host_maintenance', 'The daemon is stopping');
    if (this.deps.profiles.getSettings(caller.profileId).peerControl !== true)
      throw new PeerRouteError('peer_control_off');
  }

  // ---- Set ----

  async set(caller: PeerAskCaller, chatId: string, body: PeerSetRequest): Promise<PeerSetResponse> {
    this.open(caller);
    const digest = digestOf([
      'set',
      chatId,
      body.model ?? null,
      body.effort ?? null,
      body.effort_optional ?? false,
      body.apply,
    ]);
    const first = this.repeated(caller, body.request_id, digest);
    if (first !== null) return ((await first) as { set: PeerSetResponse }).set;
    peerTargetAllowed(this.deps, caller, chatId);
    const { service } = this.deps;
    let stored: AgentSettings;
    try {
      const current = service.agentSettings(chatId);
      const model: AgentModel | null = body.model ?? current.model;
      let effort: AgentEffort | null = body.effort ?? current.effort;
      if (body.effort !== undefined && body.effort_optional === true) {
        const efforts = current.launch_options ? effortsFor(current.launch_options, model) : [];
        if (efforts.length === 0) effort = null;
      }
      stored = service.updateAgentSettings(chatId, { model, effort });
    } catch (error) {
      throw settingsRefusal(error);
    }
    this.event(chatId, 'peer_settings', { caller_id: caller.sessionId, apply: body.apply });
    const answer = this.track(this.apply(caller, chatId, stored, body.apply));
    this.remember(caller, body.request_id, digest, answer);
    return ((await answer) as { set: PeerSetResponse }).set;
  }

  /**
   * Busy: an open ask, a running or starting chat, an open prompt for the
   * owner, or a turn of its runtime that has not settled. The last covers an
   * ask that ended in Puddle only (a deadline, the off switch or a stop) while
   * its turn runs on, even when the chat reads idle (3.10, 3.12).
   */
  private busy(chatId: string, runtimeId: string): boolean {
    const { asks, sessions, pendingPrompt, unsettledTurn } = this.deps;
    if (asks.openOn(chatId) !== null) return true;
    if (pendingPrompt?.(chatId) === true) return true;
    if (unsettledTurn?.(runtimeId) === true) return true;
    try {
      const status = sessions.get(chatId).status;
      return status === 'running' || status === 'starting';
    } catch {
      return false;
    }
  }

  private async apply(
    caller: PeerAskCaller,
    chatId: string,
    stored: AgentSettings,
    apply: 'now' | 'next',
  ): Promise<Answer> {
    const set = (
      applied: PeerSetResponse['applied'],
      reason: PeerSetResponse['reason'],
    ): Answer => ({
      kind: 'set',
      set: { chat_id: chatId, model: stored.model, effort: stored.effort, applied, reason },
    });
    if (apply === 'next') return set('next_launch', 'requested');
    const { runtimes, service } = this.deps;
    const owner = runtimes.ownerOf(chatId);
    if (owner === null) return set('next_launch', 'not_running');
    if (this.busy(chatId, owner.runtime_id)) return set('next_launch', 'peer_busy');
    // Peer authority, and the chat's runtime is still the inspected one or,
    // once the restart's own stop has ended it, none. The restart checks this
    // before its stop, after it and before its launch. Its stop is bound to
    // the inspected runtime by the fingerprint, so a stopped chat is resumed,
    // and a runtime someone else started meanwhile is never stopped or joined.
    const authorised = () => {
      if (this.closed) return false;
      try {
        peerTargetAllowed(this.deps, caller, chatId);
        const current = runtimes.ownerOf(chatId);
        return current === null || current.runtime_id === owner.runtime_id;
      } catch {
        return false;
      }
    };
    let inspection: SessionRuntimeInspection;
    try {
      inspection = await service.inspectRuntime(chatId, authorised);
    } catch {
      return set('next_launch', 'restart_unavailable');
    }
    if (!inspection.restart.available) return set('next_launch', 'restart_unavailable');
    // The chat may have taken an ask or started a turn while it was inspected.
    if (
      !authorised() ||
      runtimes.ownerOf(chatId)?.runtime_id !== owner.runtime_id ||
      this.busy(chatId, owner.runtime_id)
    )
      return set('next_launch', 'peer_busy');
    // A restart does not recreate extra shells, and nobody here reviews their
    // loss, so only a chat whose one live terminal is the agent's restarts.
    const terminals = inspection.runtime?.terminals ?? null;
    if (terminals === null || terminals.some((terminal) => terminal.term !== AGENT_TERMINAL))
      return set('next_launch', 'restart_unavailable');
    try {
      await service.restartRuntime(
        chatId,
        { fingerprint: inspection.restart.fingerprint },
        authorised,
      );
    } catch {
      return set('next_launch', 'restart_failed');
    }
    return set('restarted', null);
  }

  // ---- Stop ----

  /** The caller's stop of one child and the `caller`-lifetime chats below it. */
  async stop(
    caller: PeerAskCaller,
    chatId: string,
    body: PeerStopRequest,
  ): Promise<PeerStopResponse> {
    this.open(caller);
    const digest = digestOf(['stop', chatId]);
    const first = this.repeated(caller, body.request_id, digest);
    if (first !== null)
      return { chats: ((await first) as { chats: PeerStopResponse['chats'] }).chats };
    const link = this.deps.links.get(chatId);
    if (
      link === null ||
      link.caller_session_id !== caller.sessionId ||
      link.profile_id !== caller.profileId
    )
      throw new PeerRouteError('unknown_chat');
    if (link.owner_took_over_at !== null) throw new PeerRouteError('owner_took_over');
    const below = peerSubtree(this.deps.links, caller.profileId, chatId, 'caller-lifetime');
    const answer = this.track(this.stopMany([link], below, 'caller', caller.sessionId));
    this.remember(caller, body.request_id, digest, answer);
    return { chats: ((await answer) as { chats: PeerStopResponse['chats'] }).chats };
  }

  /**
   * The caller's stop all: each of its own children the owner has not taken
   * over, and the `caller`-lifetime chats below each. Only chats that had
   * something to stop are listed.
   */
  async stopAll(caller: PeerAskCaller, body: PeerStopRequest): Promise<PeerStopResponse> {
    this.open(caller);
    const digest = digestOf(['stop-all']);
    const first = this.repeated(caller, body.request_id, digest);
    if (first !== null)
      return { chats: ((await first) as { chats: PeerStopResponse['chats'] }).chats };
    const { links } = this.deps;
    const position = links.position(caller.sessionId);
    const children =
      position === null
        ? []
        : links
            .inTree(position.root_session_id, caller.profileId, 10_000)
            .filter(
              (link) =>
                link.caller_session_id === caller.sessionId && link.owner_took_over_at === null,
            );
    const below = children.flatMap((child) =>
      peerSubtree(links, caller.profileId, child.session_id, 'caller-lifetime'),
    );
    const answer = this.track(
      this.stopMany([], [...children, ...below], 'caller', caller.sessionId),
    );
    this.remember(caller, body.request_id, digest, answer);
    return { chats: ((await answer) as { chats: PeerStopResponse['chats'] }).chats };
  }

  /**
   * The owner's "Stop chats this chat started" (3.9 item 6): every chat below
   * `sessionId`, `independent` ones included. Not gated on the peer switch:
   * the owner can always stop. `authorised` is the owner request's lease,
   * checked again at each stop's dispatch.
   */
  async ownerStop(
    sessionId: string,
    authorised: () => boolean = () => true,
  ): Promise<PeerStopResponse> {
    if (this.closed) throw ApiError.conflict('host_maintenance', 'The daemon is stopping');
    const profileId = this.profileOf(sessionId);
    const below = peerSubtree(this.deps.links, profileId, sessionId, 'all');
    const answer = (await this.track(this.stopMany([], below, 'owner', null, authorised))) as {
      chats: PeerStopResponse['chats'];
    };
    return { chats: answer.chats };
  }

  /**
   * Stops the source of a hand-over move that asked for it, once its new chat
   * runs (peer agents X16, roadmap 3.16 step 4): one exact queued stop of
   * that chat alone, never of what is below it. `authorised` is the move's
   * own check, run again in the runtime's queue before the stop intent.
   */
  async moveStop(
    sourceSessionId: string,
    moverSessionId: string,
    authorised: () => boolean,
  ): Promise<PeerStopOutcome> {
    if (this.closed) throw ApiError.conflict('host_maintenance', 'The daemon is stopping');
    const run = this.stopOne(sourceSessionId, 'move', moverSessionId, authorised);
    return (await this.track(run)).outcome;
  }

  /**
   * A caller was killed or archived (3.17, D17): its unread results are
   * marked consumed first (X26), then every `caller`-lifetime chat below it
   * gets one exact stop, at every depth. An `independent` chat, a chat the
   * owner took over and what is below either stay. Never throws: the kill or
   * archive already happened. The kill or archive does not wait for this: the
   * stops are tracked, so shutdown waits for them instead.
   */
  async callerEnded(
    sessionId: string,
    authorised: () => boolean = () => true,
  ): Promise<PeerStopResponse> {
    try {
      this.deps.asks.callerEnded(sessionId);
    } catch {
      // Unread results stay protected. A lost mark changes no stop.
    }
    if (this.closed) return { chats: [] };
    let profileId: string;
    try {
      profileId = this.profileOf(sessionId);
    } catch {
      return { chats: [] };
    }
    const below = peerSubtree(this.deps.links, profileId, sessionId, 'caller-lifetime');
    const answer = (await this.track(this.stopMany([], below, 'lifetime', null, authorised))) as {
      chats: PeerStopResponse['chats'];
    };
    return { chats: answer.chats };
  }

  private profileOf(sessionId: string): string {
    const profileId = this.deps.links.profileOf(sessionId);
    if (profileId === null) throw new PeerRouteError('unknown_chat');
    return profileId;
  }

  /**
   * `named` chats are always listed. `found` chats are listed only when there
   * was something to stop: a live runtime or an open ask. Every chat gets its
   * stop, but the answer lists at most `PEER_STOP_LISTED`, parents first.
   * `authority` is the request's own (a lease, or none for a model's grant,
   * whose checks run on admission), checked again at each stop's dispatch.
   */
  private async stopMany(
    named: PeerLink[],
    found: PeerLink[],
    by: PeerStopBy,
    callerId: string | null,
    authority: () => boolean = () => true,
  ): Promise<Answer> {
    const all = [
      ...named.map((link) => ({ link, listed: true })),
      ...found.map((link) => ({ link, listed: false })),
    ];
    const results = await Promise.all(
      all.map(async ({ link, listed }) => {
        const result = await this.stopOne(link.session_id, by, callerId, authority);
        return listed || result.acted
          ? { chat_id: link.session_id, outcome: result.outcome }
          : null;
      }),
    );
    return {
      kind: 'stop',
      chats: results
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        .slice(0, PEER_STOP_LISTED),
    };
  }

  private async stopOne(
    chatId: string,
    by: PeerStopBy,
    callerId: string | null,
    authority: () => boolean,
  ): Promise<{ outcome: PeerStopOutcome; acted: boolean }> {
    const { runtimes, asks, links, controls, legacyLive } = this.deps;
    const owner = runtimes.ownerOf(chatId);
    if (owner === null) {
      // Daemon-owned legacy terminals are not reached by a runtime stop, so a
      // chat still on them is not stopped, and nothing is written for it.
      if (legacyLive?.(chatId) === true) return { outcome: 'not_stopped', acted: true };
      return { outcome: 'stopped', acted: authority() && asks.endOnStop(chatId) };
    }
    const runtimeId = owner.runtime_id;
    const pending = this.stopping.get(runtimeId);
    if (pending !== undefined) return { outcome: await pending, acted: true };
    // A stop already recorded for this runtime is never sent again.
    if (runtimes.stopRequested(runtimeId))
      return { outcome: this.observed(runtimeId), acted: true };
    const authorised = () =>
      !this.closed &&
      authority() &&
      runtimes.ownerOf(chatId)?.runtime_id === runtimeId &&
      !runtimes.stopRequested(runtimeId);
    const run = (async (): Promise<PeerStopOutcome> => {
      // Ran in the runtime's queue after its dispatch checks, just before the
      // durable stop intent and the one send. A stop refused before it (a
      // maintenance pause, a changed runtime, lost authority) writes nothing.
      let reviewed = false;
      const review = () => {
        if (!authorised()) throw ApiError.conflict('runtime_changed', 'The runtime changed');
        reviewed = true;
        asks.endOnStop(chatId);
        links.markStop(chatId, new Date(this.now()));
      };
      let outcome: PeerStopOutcome;
      try {
        await controls.stop(chatId, authorised, review);
        outcome = 'stopped';
      } catch {
        outcome = this.observed(runtimeId);
      }
      if (reviewed)
        this.event(chatId, 'peer_stopped', {
          by,
          outcome,
          ...(callerId !== null ? { caller_id: callerId } : {}),
          ...(by === 'lifetime' ? { reason: 'caller_ended' } : {}),
        });
      return outcome;
    })();
    this.stopping.set(runtimeId, run);
    try {
      return { outcome: await run, acted: true };
    } finally {
      this.stopping.delete(runtimeId);
    }
  }

  /** A stop's outcome from what is recorded: never a reason to send it again. */
  private observed(runtimeId: string): PeerStopOutcome {
    const { runtimes } = this.deps;
    const state = runtimes.get(runtimeId)?.state;
    if (state === 'exited') return 'stopped';
    return runtimes.stopRequested(runtimeId) ? 'stop_sent' : 'not_stopped';
  }

  private event(chatId: string, type: string, payload: Record<string, unknown>): void {
    try {
      this.deps.events.record(chatId, type, payload);
    } catch {
      // The stores are the record. A lost event changes no outcome.
    }
  }

  /** Refuses new work and waits for what runs. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.work]);
  }
}

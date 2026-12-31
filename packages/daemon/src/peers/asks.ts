/**
 * `PeerAsks` (peer agents X13, roadmap 3.6, 3.11 and 3.12): exact asks from a
 * caller to a chat it started, on their own `peer_turns` rows.
 *
 * Admission runs every check that needs no write first, in this order, and a
 * refusal writes nothing: peer control, the prompt, a repeated request id
 * (the first ask, or `request_conflict`), the chat, its owner, account and
 * switch, whether it can take asks, whether it holds a prompt that was never
 * sent (`peer_prompt_unsent`, X46), the deadline, the owner's open and daily
 * ask limits, an open ask on the chat (`peer_busy`) and a full result store
 * (`results_full`). Then the row is written and the route answers 202. A
 * relay (X15, `relay.ts`) is admitted through the same checks by `admit`.
 *
 * The send runs in the background, only while the ask is open:
 *
 * 1. Readiness: at most 100 ms steps while the child is not reconciled or not
 *    ready, up to 3 minutes, then `child_not_ready` with nothing sent.
 * 2. One send through `RuntimeProgrammeTurns.askFor` with the peer turn
 *    caller, which reserves the turn before the send and never resends. The
 *    read wakes on the result's settle event (X30).
 * 3. Settle: the retained result decides the status. Only `ack` consumes it.
 *
 * The deadline is one timer per open ask, cleared when it settles. It sends
 * one exact cancel, or settles the ask in Puddle only while the child probably
 * waits on its owner, and so does the off switch. No timer, loop or watcher
 * runs while no ask is open. Events carry ids, codes and counts, never a
 * prompt or a reply.
 *
 * A `failed` ask, and an `interrupted` one human input did not end, carries
 * one reason code (X38, `failure-reason.ts`), read from Puddle's own literal
 * end texts and never from a child's text. Every other status has none.
 *
 * A daemon restart (X26): rows survive and the owner keeps the turn. `boot`
 * starts no observer. It settles each ask that was never sent `not_sent`,
 * since its prompt was never stored, and arms one deadline timer per open ask
 * that was sent. A read of such an ask (`settleUndriven`) settles it from its
 * retained result, or `unknown` once its runtime has gone with none. Its
 * deadline ends it once (`expire`): one exact cancel, never one already
 * attempted before the restart, and none while the child may wait on its
 * owner. A deadline whose owner is not reconciled yet waits up to 3 minutes
 * for the result that owner may have kept, one timer at a time. The off
 * switch ends such an ask with the same one cancel. A caller that resumed
 * reads its asks the same way, by placement.
 *
 * Disposal (X26, `disposal.ts`): `ack` marks one printed result consumed, and
 * a caller's kill or archive (`callerEnded`) marks every unread result of its
 * asks consumed, and the result of each of its open asks once it settles.
 */
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  PEER_ASK_LIMITS,
  RUNTIME_LIMITS,
  type PeerAckResponse,
  type PeerAskReason,
  type PeerAskRecord,
  type PeerAskRequest,
  type PeerAskStatus,
  type PeerAsksResponse,
  type PeerCancelResponse,
  type PeerObserveResponse,
  type RuntimeTurnResult,
  type Session,
} from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import { TURN_ERRORS } from '../agents/turn-errors.js';
import { peerFailureReason } from './failure-reason.js';
import type { Db } from '../db/db.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { EventStore } from '../db/stores/events.js';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import { isOpenAsk, PeerTurnStore, type PeerTurn } from '../db/stores/peer-turns.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import { ProjectStore } from '../db/stores/projects.js';
import { RuntimeObservationStore } from '../db/stores/runtime-observations.js';
import { reserveRuntimeTurn } from '../db/stores/runtime-results/admission.js';
import { ResultRetentionFull } from '../db/stores/runtime-results/capacity.js';
import type { ResultCapacityLimits } from '../db/stores/runtime-results/limits.js';
import { resultSettles, type RuntimeResultSettles } from '../db/stores/runtime-results/settle.js';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import type { HostAdmission } from '../host/lifecycle/admission.js';
import { ApiError } from '../http/errors.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import type { RuntimeProgrammeTurns } from '../runtime/controller/programme-turns.js';
import { ASK_FALLBACK_MAX_MS, ASK_READ_MS } from '../runtime/controller/turns/wake.js';
import { buildConcurrentWorktreeNote } from '../sessions/onboarding.js';
import { accountIn } from './session-peers.js';
import { acknowledgePeerResult, disposeCallerResults, disposeResult } from './disposal.js';
import { peerFirstMessage } from './first-message.js';
import { normalisePeerPrompt } from './prompt-text.js';
import {
  childState,
  ownerMayWait,
  PeerAskEnded,
  PeerTurnCaller,
  peerTargetAllowed,
} from './turn-caller.js';
import { peerWaitCap } from './wait-cap.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** `askFor`'s refusal when the runtime changed between its inspection and the send. */
const RUNTIME_CHANGED = 'Runtime changed before programme dispatch';
/** How long a failed send's result may take to appear, as `askFor`'s lost reply. */
const UNCERTAIN_DISCOVERY_MS = 15_000;
/**
 * How long a deadline that passed after a restart waits for its owner to be
 * reconciled (X26 review), and the first and longest step between its checks,
 * the owner connection retry's own steps.
 */
const RECONCILE_GRACE_MS = 3 * 60 * 1000;
const RECONCILE_FIRST_MS = 1_000;
const RECONCILE_MAX_MS = 30_000;

/**
 * What `PeerControl` (X14) answers for the request ids of its sets and stops,
 * and `PeerReports` (X15) for its reports.
 */
export interface PeerControlRequests {
  taken(callerSessionId: string, requestId: string): boolean;
  observe(caller: PeerAskCaller, requestId: string): PeerObserveResponse | null;
}

export interface PeerAskCaller {
  readonly profileId: string;
  readonly sessionId: string;
}

export interface PeerAskTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface PeerAskDeps {
  db: Db;
  sessions: Pick<SessionStore, 'get' | 'listByStatus'>;
  accounts: Pick<AccountStore, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: Pick<PeerLinkStore, 'get' | 'position' | 'byRequest'>;
  runtimes: Pick<RuntimeStore, 'get' | 'ownerOf'>;
  events: Pick<EventStore, 'record'>;
  adapters: {
    has(id: string): boolean;
    get(
      id: string,
    ): Pick<
      AgentAdapter,
      'scriptedTurns' | 'peerWaitCapSeconds' | 'turnFailureReasons' | 'launchRefusal'
    >;
  };
  turns: Pick<
    RuntimeProgrammeTurns,
    'inspect' | 'agentStatus' | 'controlReady' | 'askFor' | 'cancelFor'
  >;
  /** Whether a chat has an open prompt its adapter reports (3.12). */
  pendingPrompt?: (sessionId: string) => boolean;
  limits?: ResultCapacityLimits;
  /** Held around each send, so maintenance drains it. */
  admission?: Pick<HostAdmission, 'enter'>;
  /**
   * Whether the daemon holds a connection to a runtime's owner and its
   * reconciliation has committed what the owner kept (X26 review). Unset: always.
   */
  reconciled?: (runtimeId: string) => boolean;
  /** Injected by tests, which never wait on the real clock. */
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>;
  timers?: PeerAskTimers;
}

/**
 * One admission through the ask checks (X13), by an ask or a relay (X15).
 * `check` runs after the request id and before the chat's checks, and writes
 * nothing. `compose` makes the text sent: `first` puts a started child's
 * header round a task, or answers null when this is not its first ask.
 * `admitted` runs once the row is written, before the send begins.
 */
export interface PeerAdmission {
  requestId: string;
  digest: string;
  deadlineSeconds: number | undefined;
  check?: () => void;
  compose(askId: string, first: (task: string) => string | null): string;
  admitted?: (row: PeerTurn) => void;
}

/** One ask with work in this process: its send, its deadline and its waiters. */
interface Active {
  controller: AbortController;
  /** True: an abort must not send a cancel (settled in Puddle only). */
  preserve: boolean;
  deadline: unknown;
  work: Promise<void>;
}

/** The digest of an ask body without its request id, in a fixed order. */
export function peerAskDigest(chatId: string, prompt: string, deadline: number | null): string {
  return createHash('sha256')
    .update(JSON.stringify([chatId, prompt, deadline]))
    .digest('hex');
}

function secondsUntil(oldest: string | null, windowMs: number, at: number): number | undefined {
  if (oldest === null) return undefined;
  const opens = Date.parse(oldest) + windowMs;
  if (!Number.isFinite(opens)) return undefined;
  return Math.max(1, Math.ceil((opens - at) / 1000));
}

export class PeerAsks {
  readonly store: PeerTurnStore;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<unknown>;
  private readonly timers: PeerAskTimers;
  private readonly settles: RuntimeResultSettles;
  private readonly active = new Map<string, Active>();
  /** The deadline timer of each open ask a restart left, which no send drives (X26). */
  private readonly adopted = new Map<string, unknown>();
  /** Open asks whose caller ended: their result is consumed when they settle (X26). */
  private readonly disposed = new Set<string>();
  /** The one cancel of each ask a restart left that was ended, while it is in flight. */
  private readonly expiring = new Set<Promise<void>>();
  /**
   * Asks a restart left whose deadline waits for their owner to be reconciled:
   * when that wait ends, and the next step between checks (X26 review).
   */
  private readonly deferred = new Map<string, { until: number; stepMs: number }>();
  private booted = false;
  /** Wakes the waits of one ask when its row changes. */
  private readonly changed = new Map<string, Set<() => void>>();
  /** The request ids of sets and stops (X14) and reports (X15), in the caller's key space. */
  private readonly attached: PeerControlRequests[] = [];
  private closed = false;
  /**
   * Told once a peer turn's prompt left for the child, so the child's prompt
   * time counts it (upstream 054). Set once the session service exists.
   */
  onSent?: (sessionId: string) => void;

  constructor(private readonly deps: PeerAskDeps) {
    this.store = new PeerTurnStore(deps.db);
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
    this.timers = deps.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
    this.settles = resultSettles(deps.db);
  }

  // ---- After a restart (X26) ----

  /**
   * The boot pass, once, before any route serves. An ask never sent settles
   * `not_sent` (`peer_not_askable` when its child already reads fallback,
   * X35), with no reason and nothing sent. Each open ask that was sent gets
   * one deadline timer and nothing else: no loop, sleep or observer runs.
   */
  boot(): void {
    if (this.booted || this.closed) return;
    this.booted = true;
    for (const row of this.store.openAll()) {
      if (this.active.has(row.ask_id)) continue;
      if (row.turn === null) {
        let code = 'not_sent';
        try {
          this.deps.turns.inspect(row.target_session_id);
        } catch (error) {
          if (this.notAskable(row.target_session_id, error)) code = 'peer_not_askable';
        }
        this.settle(row.ask_id, 'not_sent', { error_code: code });
        continue;
      }
      const ms = Math.max(0, Date.parse(row.deadline_at) - this.now());
      this.arm(row.ask_id, Number.isFinite(ms) ? ms : 0);
    }
  }

  /** The one timer of an ask a restart left. A fired timer is dropped first. */
  private arm(askId: string, ms: number): void {
    this.adopted.set(
      askId,
      this.timers.set(() => {
        this.adopted.delete(askId);
        this.expire(askId);
      }, ms),
    );
  }

  /**
   * The deadline of an open ask no send drives. A retained result or a gone
   * runtime settles it as a read would. While its owner is not reconciled yet,
   * the result it kept may still be committed, so it waits: one timer at a
   * time, from 1 s doubling to 30 s, for at most 3 minutes, and a read in
   * that time does not end it. Then it ends `deadline` once (`endUndriven`).
   */
  private expire(askId: string): void {
    const row = this.store.get(askId);
    if (row === null || !isOpenAsk(row.status) || this.active.has(askId) || row.turn === null)
      return;
    if (this.settleFromKnown(row)) return;
    if (!this.closed && !this.isReconciled(row.runtime_id!)) {
      const at = this.now();
      const wait = this.deferred.get(askId) ?? {
        until: at + RECONCILE_GRACE_MS,
        stepMs: RECONCILE_FIRST_MS,
      };
      if (at < wait.until) {
        this.deferred.set(askId, wait);
        // A read while a timer is armed leaves it be.
        if (!this.adopted.has(askId)) {
          this.arm(askId, Math.min(wait.stepMs, wait.until - at));
          wait.stepMs = Math.min(wait.stepMs * 2, RECONCILE_MAX_MS);
        }
        return;
      }
    }
    this.endUndriven(row, 'deadline', 'deadline');
  }

  private isReconciled(runtimeId: string): boolean {
    try {
      return this.deps.reconciled?.(runtimeId) ?? true;
    } catch {
      return true;
    }
  }

  /**
   * Ends an open sent ask no send drives, once: the deadline or the off
   * switch. It settles, then sends one exact cancel through the turn caller,
   * which claims it on the row first. No cancel when one was attempted before
   * the restart, while the child may wait on its owner, or once the daemon is
   * closing. A cancel that cannot reach its owner is never sent later.
   */
  private endUndriven(row: PeerTurn, status: PeerAskStatus, code: string): void {
    const askId = row.ask_id;
    const preserve =
      this.closed || row.cancellation_attempted === 1 || ownerMayWait(this.deps, row);
    if (!this.settle(askId, status, { error_code: code }) || preserve) return;
    const work = this.deps.turns
      .cancelFor(
        row.target_session_id,
        this.caller(askId),
        { session_id: row.target_session_id, segment_id: row.segment_id! },
        row.turn!,
        () => true,
      )
      .catch(() => {
        // A refused, stale or lost cancel is never sent again.
      })
      .finally(() => this.expiring.delete(work));
    this.expiring.add(work);
  }

  /**
   * Settles a sent open ask from what is recorded, writing nothing to the
   * child: its retained result, or `unknown` once its runtime has gone with
   * none. True when it settled.
   */
  private settleFromKnown(row: PeerTurn): boolean {
    const result = new RuntimeObservationStore(this.deps.db).turn(row.runtime_id!, row.turn!);
    if (result !== null && result.status !== 'running') {
      this.settleResult(row, result);
      return true;
    }
    if (!['prepared', 'running'].includes(this.deps.runtimes.get(row.runtime_id!)?.state ?? '')) {
      this.settle(row.ask_id, 'unknown', { error_code: 'runtime_ended' });
      return true;
    }
    return false;
  }

  /**
   * A caller was killed or archived (X26, 3.12): every unread result of its
   * asks is marked consumed now, and each open ask's when it settles, so the
   * children's result windows can reclaim them. Its rows stay.
   */
  callerEnded(callerSessionId: string): void {
    disposeCallerResults(this.deps.db, callerSessionId);
    for (const row of this.store.list(callerSessionId, true, -1)) this.disposed.add(row.ask_id);
  }

  // ---- Admission ----

  /** The checks every admission starts with: the daemon is open and peers are on. */
  gate(caller: PeerAskCaller): void {
    if (this.closed) throw ApiError.conflict('host_maintenance', 'The daemon is stopping');
    if (this.deps.profiles.getSettings(caller.profileId).peerControl !== true)
      throw new PeerRouteError('peer_control_off');
  }

  ask(caller: PeerAskCaller, chatId: string, body: PeerAskRequest): PeerAskRecord {
    this.gate(caller);
    const prompt = normalisePeerPrompt(body.prompt);
    return this.admit(caller, chatId, {
      requestId: body.request_id,
      digest: peerAskDigest(chatId, prompt, body.deadline_seconds ?? null),
      deadlineSeconds: body.deadline_seconds,
      // A started child's first ask carries the child header (3.13.2).
      compose: (_askId, first) => first(prompt) ?? prompt,
    });
  }

  /** Admits one ask after `gate`. A refusal writes nothing. */
  admit(caller: PeerAskCaller, chatId: string, intent: PeerAdmission): PeerAskRecord {
    const { deps, store } = this;
    // A repeated request id returns the first ask, never a second send.
    const first = store.byRequest(caller.sessionId, intent.requestId);
    if (first !== null) {
      if (first.intent_digest !== intent.digest || first.profile_id !== caller.profileId)
        throw new PeerRouteError('request_conflict');
      return this.record(first, false);
    }
    if (
      deps.links.byRequest(caller.sessionId, intent.requestId) !== null ||
      store.byCancelRequest(caller.sessionId, intent.requestId) !== null ||
      this.attachedTaken(caller.sessionId, intent.requestId)
    )
      throw new PeerRouteError('request_conflict');
    intent.check?.();
    peerTargetAllowed(deps, caller, chatId, intent.requestId);
    const chat = deps.sessions.get(chatId);
    if (
      chat.agent_type === null ||
      !deps.adapters.has(chat.agent_type) ||
      deps.adapters.get(chat.agent_type).scriptedTurns !== true
    )
      throw new PeerRouteError('peer_not_askable');
    // A reconciled child without exact control can never take this ask (D27).
    try {
      deps.turns.inspect(chatId);
    } catch (error) {
      if (this.notAskable(chatId, error)) throw new PeerRouteError('peer_not_askable');
    }
    // A child still holding an unsent paste would only wait 3 minutes (D36).
    if (this.unsentPrompt(chatId)) throw new PeerRouteError('peer_prompt_unsent');
    const deadline = this.deadline(caller.profileId, intent.deadlineSeconds);
    const at = this.now();
    const position = deps.links.position(caller.sessionId) ?? {
      root_session_id: caller.sessionId,
      depth: 0,
    };
    const limits = deps.profiles.getSettings(caller.profileId).peerLimits;
    const maxOpen = limits.maxOpenAsks ?? null;
    if (maxOpen !== null && this.openCount(caller.sessionId) >= maxOpen)
      throw new PeerRouteError('asks_exceeded');
    const maxDay = limits.maxAsksPerDay ?? null;
    if (maxDay !== null) {
      const today = store.asksInLastDay(position.root_session_id, new Date(at));
      if (today.count >= maxDay)
        throw new PeerRouteError('budget_exhausted', secondsUntil(today.oldest, DAY_MS, at));
    }
    if (this.openOn(chatId) !== null) throw new PeerRouteError('peer_busy');
    const askId = randomUUID();
    const text = intent.compose(askId, (task) => this.firstMessage(caller, chat, task));
    if (Buffer.byteLength(text, 'utf8') > RUNTIME_LIMITS.turnPromptBytes)
      throw new PeerRouteError('prompt_too_large');
    this.resultsRoom(chatId);
    const row = store.insert({
      ask_id: askId,
      profile_id: caller.profileId,
      caller_session_id: caller.sessionId,
      root_session_id: position.root_session_id,
      request_id: intent.requestId,
      intent_digest: intent.digest,
      target_session_id: chatId,
      created_at: new Date(at).toISOString(),
      deadline_at: new Date(at + deadline * 1000).toISOString(),
    });
    intent.admitted?.(row);
    const reply = this.record(row, false);
    this.begin(row, text, deadline * 1000);
    return reply;
  }

  /**
   * The reply of one of the caller's own asks, for a relay (X15). Another
   * caller's ask, or none, is `unknown_ask`. An ask that did not complete,
   * or whose result is gone, is `reply_unavailable`. Reads only.
   */
  completedReply(caller: PeerAskCaller, askId: string): { reply: string; chatId: string } {
    const row = this.own(caller, askId);
    if (row.status !== 'completed' || row.turn === null)
      throw new PeerRouteError('reply_unavailable');
    const result = new RuntimeObservationStore(this.deps.db).turn(row.runtime_id!, row.turn);
    if (result?.status !== 'completed' || typeof result.reply !== 'string')
      throw new PeerRouteError('reply_unavailable');
    return { reply: result.reply, chatId: row.target_session_id };
  }

  /**
   * The header and task of a started child's first exact ask (3.13.2, X12's
   * `first-message.ts`), or null when this is not the first: the chat was not
   * started by this caller, or an earlier ask to it reserved a turn.
   */
  private firstMessage(caller: PeerAskCaller, chat: Session, task: string): string | null {
    const { deps } = this;
    const link = deps.links.get(chat.id);
    if (link === null || link.kind !== 'child' || this.store.hasSent(chat.id)) return null;
    const own = deps.sessions.get(caller.sessionId);
    const label = accountIn(deps.accounts, own.account_id, caller.profileId)?.label ?? null;
    const others = deps.sessions
      .listByStatus(['starting', 'running', 'waiting_input'])
      .filter(
        (session) =>
          session.worktree_path === chat.worktree_path &&
          session.id !== chat.id &&
          session.id !== caller.sessionId,
      ).length;
    // The child holds a caller grant when its account may call and it is not
    // at the owner's depth limit (the grant's rules 4 and 6).
    let calls = false;
    if (chat.account_id !== null) {
      const account = accountIn(deps.accounts, chat.account_id, caller.profileId);
      calls = account?.peer_access === 'full' || account?.peer_access === 'call_only';
    }
    const settings = deps.profiles.getSettings(caller.profileId);
    const maxDepth = settings.peerLimits.maxDepth;
    return peerFirstMessage({
      caller: {
        id: own.id,
        title: own.title ?? own.agent_title ?? null,
        provider: own.agent_type ?? 'unknown',
        label,
      },
      access: link.access,
      folder: chat.worktree_path,
      others,
      mayStart: calls && (maxDepth === undefined || link.depth < maxDepth),
      // The child launched with no prompt, so the folder note comes here (X37).
      // A chat project's chats never get the note (SPEC §4), so neither does
      // a child there.
      folderNote:
        new ProjectStore(deps.db).get(chat.project_id).kind === 'chat'
          ? undefined
          : buildConcurrentWorktreeNote(settings.concurrentTemplate, null),
      task,
    });
  }

  /** The deadline in seconds: the owner's maximum bounds it and its default (3.6). */
  private deadline(profileId: string, asked: number | undefined): number {
    const minutes = this.deps.profiles.getSettings(profileId).peerLimits.maxAskDeadline ?? null;
    const max = minutes === null ? null : minutes * 60;
    if (asked !== undefined) {
      if (max !== null && asked > max) throw new PeerRouteError('deadline_too_long');
      return asked;
    }
    return max === null
      ? PEER_ASK_LIMITS.defaultDeadlineSeconds
      : Math.min(PEER_ASK_LIMITS.defaultDeadlineSeconds, max);
  }

  /**
   * A full result store refuses before any row: the turn admission is tried in
   * a transaction that is always rolled back. A child with no running runtime
   * is checked again at the real reservation.
   */
  private resultsRoom(chatId: string): void {
    const binding = this.deps.runtimes.ownerOf(chatId);
    if (
      binding === null ||
      binding.state !== 'running' ||
      binding.active_session_id !== chatId ||
      binding.active_segment_id === null
    )
      return;
    const rollback = new Error('rollback');
    try {
      this.deps.db.transaction(() => {
        reserveRuntimeTurn(
          this.deps.db,
          binding.runtime_id,
          { session_id: chatId, segment_id: binding.active_segment_id! },
          0,
          this.deps.limits,
        );
        throw rollback;
      })();
    } catch (error) {
      if (error instanceof ResultRetentionFull) throw new PeerRouteError('results_full');
      // Any other admission error is the send's to meet.
    }
  }

  // ---- The send ----

  private caller(askId: string): PeerTurnCaller {
    return new PeerTurnCaller(
      {
        db: this.deps.db,
        asks: this.store,
        sessions: this.deps.sessions,
        accounts: this.deps.accounts,
        profiles: this.deps.profiles,
        links: this.deps.links,
        runtimes: this.deps.runtimes,
        ...(this.deps.pendingPrompt ? { pendingPrompt: this.deps.pendingPrompt } : {}),
        ...(this.deps.limits ? { limits: this.deps.limits } : {}),
      },
      askId,
    );
  }

  private begin(row: PeerTurn, prompt: string, deadlineMs: number): void {
    const entry: Active = {
      controller: new AbortController(),
      preserve: false,
      deadline: null,
      work: Promise.resolve(),
    };
    this.active.set(row.ask_id, entry);
    entry.deadline = this.timers.set(() => this.end(row.ask_id, 'deadline', null), deadlineMs);
    entry.work = this.run(row, prompt, entry).finally(() => {
      this.timers.clear(entry.deadline);
      if (this.active.get(row.ask_id) === entry) this.active.delete(row.ask_id);
    });
  }

  private async run(row: PeerTurn, prompt: string, entry: Active): Promise<void> {
    const signal = entry.controller.signal;
    const caller = this.caller(row.ask_id);
    const readyBy = this.now() + PEER_ASK_LIMITS.readyMs;
    for (;;) {
      if (signal.aborted || !this.open(row.ask_id)) return;
      // 1. Readiness: the child is reconciled and its provider control is ready.
      let ready: boolean;
      try {
        ready = this.deps.turns.inspect(row.target_session_id)?.ready === true;
      } catch (error) {
        // Fallback latched after launch preparation is final: nothing is sent.
        if (this.notAskable(row.target_session_id, error)) {
          this.settle(row.ask_id, 'not_sent', { error_code: 'peer_not_askable' });
          return;
        }
        ready = false;
      }
      if (ready) {
        const outcome = await this.send(row, prompt, entry, caller);
        if (outcome !== 'not_ready') return;
      }
      if (this.now() >= readyBy) {
        this.settle(row.ask_id, 'child_not_ready', { error_code: 'child_not_ready' });
        return;
      }
      try {
        await this.sleep(Math.min(ASK_READ_MS, Math.max(1, readyBy - this.now())), signal);
      } catch {
        return;
      }
    }
  }

  /** One send. `not_ready` when nothing was reserved and the child may become ready. */
  private async send(
    row: PeerTurn,
    prompt: string,
    entry: Active,
    caller: PeerTurnCaller,
  ): Promise<'done' | 'not_ready'> {
    let release: (() => void) | undefined;
    try {
      release = this.deps.admission?.enter();
    } catch {
      return 'not_ready';
    }
    let dispatched = false;
    let failure: unknown = null;
    try {
      await this.deps.turns.askFor(
        row.target_session_id,
        caller,
        prompt,
        entry.controller.signal,
        undefined,
        () => entry.preserve,
        () => {
          dispatched = true;
          release?.();
          release = undefined;
          this.onSent?.(row.target_session_id);
        },
        this.settles,
      );
    } catch (error) {
      failure = error;
    } finally {
      release?.();
    }
    const current = this.store.get(row.ask_id);
    if (current === null || !isOpenAsk(current.status)) return 'done';
    if (current.turn === null) {
      // Nothing was reserved. A refusal by the caller's own check ends the ask.
      if (failure instanceof PeerRouteError) {
        this.settle(row.ask_id, 'not_sent', { error_code: failure.code });
        return 'done';
      }
      if (failure instanceof ResultRetentionFull) {
        this.settle(row.ask_id, 'not_sent', { error_code: 'results_full' });
        return 'done';
      }
      if (failure instanceof PeerAskEnded) return 'done';
      if (this.notAskable(row.target_session_id, failure)) {
        this.settle(row.ask_id, 'not_sent', { error_code: 'peer_not_askable' });
        return 'done';
      }
      // The child was not live or ready, or its runtime changed: wait again.
      if (failure instanceof ApiError || (failure as Error)?.message === RUNTIME_CHANGED)
        return 'not_ready';
      this.settle(row.ask_id, 'not_sent', { error_code: 'not_sent' });
      return 'done';
    }
    if (!dispatched) {
      // Not sent only on proof: the reservation was released because the
      // prompt never left, or the owner refused it before admitting work.
      if (caller.released) {
        const code = failure instanceof PeerRouteError ? failure.code : 'not_sent';
        this.settle(row.ask_id, 'not_sent', { error_code: code });
        return 'done';
      }
      // Any other failure can follow accepted work: observe, never resend.
      await this.observeUncertain(current, entry, caller);
      return 'done';
    }
    this.settleFromResult(current, failure);
    return 'done';
  }

  /**
   * A send that failed after it may have reached the owner. The ask stays open
   * and reads the retained result, waking on its settle event or a fallback
   * read from 100 ms doubling to 2 s, until it settles, the runtime ends, or
   * no result appears within the discovery window (`unknown`). The deadline
   * and the off switch still end it with one cancel, or in Puddle only.
   */
  private async observeUncertain(
    row: PeerTurn,
    entry: Active,
    caller: PeerTurnCaller,
  ): Promise<void> {
    const signal = entry.controller.signal;
    const runtimeId = row.runtime_id!;
    const turn = row.turn!;
    const discoveryBy = this.now() + UNCERTAIN_DISCOVERY_MS;
    let fallback = ASK_READ_MS;
    while (!signal.aborted) {
      const current = this.store.get(row.ask_id);
      if (current === null || !isOpenAsk(current.status)) return;
      let result: RuntimeTurnResult | null;
      try {
        result = caller.read(runtimeId, turn);
      } catch {
        result = null;
      }
      if (result !== null && result.status !== 'running') {
        this.settleResult(current, result);
        return;
      }
      if (result === null && this.now() >= discoveryBy) {
        this.settle(row.ask_id, 'unknown', { error_code: 'runtime_outcome_unknown' });
        return;
      }
      if (!['prepared', 'running'].includes(this.deps.runtimes.get(runtimeId)?.state ?? '')) {
        this.settle(row.ask_id, 'unknown', { error_code: 'runtime_ended' });
        return;
      }
      const done = new AbortController();
      const both = AbortSignal.any([signal, done.signal]);
      const sleeping = this.sleep(fallback, both);
      try {
        await Promise.race([sleeping, this.settles.next(runtimeId, turn, both)]);
      } catch {
        // An aborted sleep: the loop ends below.
      } finally {
        done.abort();
        sleeping.catch(() => {});
      }
      fallback = Math.min(fallback * 2, ASK_FALLBACK_MAX_MS);
    }
    // Ended by the deadline or the off switch, which settled the row. Unless it
    // settled in Puddle only, one exact cancel, consumed before its one send.
    if (entry.preserve || this.closed) return;
    try {
      await this.deps.turns.cancelFor(
        row.target_session_id,
        caller,
        { session_id: row.target_session_id, segment_id: row.segment_id! },
        turn,
        () => true,
      );
    } catch {
      // A refused, stale or lost cancel is never sent again.
    }
  }

  /** The status the retained result shows, once a dispatched send has ended. */
  private settleFromResult(row: PeerTurn, failure: unknown): void {
    const result: RuntimeTurnResult | null = new RuntimeObservationStore(this.deps.db).turn(
      row.runtime_id!,
      row.turn!,
    );
    if (result === null || result.status === 'running') {
      if (failure instanceof ApiError && failure.code === 'runtime_outcome_unknown')
        this.settle(row.ask_id, 'unknown', { error_code: 'runtime_outcome_unknown' });
      else if (!this.active.get(row.ask_id)?.controller.signal.aborted)
        this.settle(row.ask_id, 'unknown', { error_code: 'runtime_ended' });
      return;
    }
    this.settleResult(row, result);
  }

  private settleResult(row: PeerTurn, result: RuntimeTurnResult): void {
    switch (result.status) {
      case 'completed':
        this.settle(row.ask_id, 'completed', {
          reply_bytes: Buffer.byteLength(result.reply ?? '', 'utf8'),
        });
        return;
      case 'failed': {
        let limited: boolean;
        try {
          limited =
            (this.deps.sessions.get(row.target_session_id).limit_reached_at ?? null) !== null;
        } catch {
          limited = false;
        }
        // A refused choice names what to do in its code, like limited, so it
        // carries no reason (X4 review): agent_failed's advice to try again
        // would repeat the refused choice, and a refusal the app-server sent
        // without the shared turn head would read other.
        const refusal = limited ? null : this.refusalOf(row, result.error);
        this.settle(row.ask_id, limited ? 'limited' : 'failed', {
          error_code: limited ? 'limited' : (refusal ?? 'turn_failed'),
          reason: limited || refusal !== null ? null : this.reasonOf(row, result.error),
        });
        return;
      }
      case 'cancelled':
        this.settle(row.ask_id, 'cancelled', { error_code: 'cancelled' });
        return;
      case 'interrupted': {
        if (result.error === TURN_ERRORS.humanInput) {
          // An answer to a question the child waited on is not a takeover (D21).
          const waited =
            row.owner_waited === 1 ||
            childState(this.deps, row.target_session_id, row.child_busy === 1).waiting;
          if (waited) {
            this.settle(row.ask_id, 'owner_answered', { error_code: 'owner_answered' });
            return;
          }
          // A takeover is what the stored mark says (X17, X50 review): input
          // the mark leaves out, such as a bare cursor key, ends the turn in
          // the owner process but takes nothing over, so the ask reads
          // interrupted with its reason and the grant keeps admitting asks.
          if (this.deps.links.get(row.target_session_id)?.owner_took_over_at != null) {
            this.settle(row.ask_id, 'owner_took_over', { error_code: 'owner_took_over' });
            return;
          }
        }
        this.settle(row.ask_id, 'interrupted', {
          error_code: 'interrupted',
          reason: this.reasonOf(row, result.error),
        });
        return;
      }
    }
  }

  /** The reason code for a retained end text, with the child's adapter literals (X38). */
  private reasonOf(row: PeerTurn, error: string | undefined): PeerAskReason {
    return peerFailureReason(error, this.childAdapter(row)?.turnFailureReasons);
  }

  /**
   * The choice the child's provider refused, when its adapter recognises the
   * end text (X4, roadmap 3.10 step 5): `effort_unsupported` or
   * `model_refused`. The code only, never the text.
   */
  private refusalOf(row: PeerTurn, error: string | undefined) {
    if (error === undefined) return null;
    return this.childAdapter(row)?.launchRefusal?.(error) ?? null;
  }

  /** The child's adapter, or null when the chat or its agent is gone. */
  private childAdapter(row: PeerTurn) {
    try {
      const type = this.deps.sessions.get(row.target_session_id).agent_type;
      if (type && this.deps.adapters.has(type)) return this.deps.adapters.get(type);
    } catch {
      // A chat that is gone still gets the shared reasons.
    }
    return null;
  }

  /**
   * Whether an inspection error says the child can never take an exact ask
   * (X35, D27): its runtime has no automated-turn channel, and the reading is
   * final because it was published after launch preparation. A runtime starts
   * with `fallback` and status `starting`, and prepare may still publish
   * `full`, so a reading while the status is `starting` is waited for, as are
   * `agent_not_live` and `runtime_busy`. Read in the same tick as the error.
   */
  private notAskable(chatId: string, error: unknown): boolean {
    if (!(error instanceof ApiError) || error.code !== 'scripted_turns_unavailable') return false;
    const status = this.deps.turns.agentStatus(chatId);
    return status !== null && status !== 'starting';
  }

  /**
   * Whether a chat holds a prompt Puddle pasted and never saw sent (X46, D36):
   * the last ask sent to it on its current runtime failed `not_acknowledged`,
   * and that runtime's published `control_ready` is false. The interactive
   * control stays busy after such an ask until a native turn has run, and
   * Puddle writes no key to clear the composer, so a new ask could only wait
   * for `child_not_ready`. An unknown `control_ready` (not reconciled), or a
   * new runtime of the chat, is not such a chat. Nor is one whose published
   * status is not the idle composer's `waiting_input`: once the held text is
   * submitted (by the owner, or late by the CLI) a native turn runs and the
   * control stays busy until it ends, so the prompt was sent and an ask waits
   * for that turn as any busy child's does (X46 review). Reads only, in one tick.
   */
  unsentPrompt(chatId: string): boolean {
    const owner = this.deps.runtimes.ownerOf(chatId);
    if (owner === null || owner.active_session_id !== chatId) return false;
    if (this.deps.turns.controlReady(owner.runtime_id) !== false) return false;
    if (this.deps.turns.agentStatus(chatId) !== 'waiting_input') return false;
    const last = this.store.lastSentOn(owner.runtime_id, chatId);
    return last !== null && last.status === 'failed' && last.reason === 'not_acknowledged';
  }

  private open(askId: string): boolean {
    const row = this.store.get(askId);
    return row !== null && isOpenAsk(row.status);
  }

  /** Settles an open ask once, records its event and wakes its waits. */
  private settle(
    askId: string,
    status: PeerAskStatus,
    fields: {
      error_code?: string | null;
      reply_bytes?: number | null;
      reason?: PeerAskReason | null;
    } = {},
  ): boolean {
    const settled = this.store.settle(askId, status, new Date(this.now()).toISOString(), fields);
    if (settled) {
      const row = this.store.get(askId)!;
      const entry = this.active.get(askId);
      if (entry) this.timers.clear(entry.deadline);
      const adopted = this.adopted.get(askId);
      if (adopted !== undefined) {
        this.timers.clear(adopted);
        this.adopted.delete(askId);
      }
      this.deferred.delete(askId);
      if (this.disposed.delete(askId) && row.turn !== null) {
        try {
          disposeResult(this.deps.db, row.runtime_id!, row.turn);
        } catch {
          // Unread stays protected. A lost mark changes no outcome.
        }
      }
      try {
        this.deps.events.record(row.caller_session_id, 'peer_ask_settled', {
          ask_id: row.ask_id,
          chat_id: row.target_session_id,
          status,
          ...(row.reply_bytes !== null ? { reply_bytes: row.reply_bytes } : {}),
          ...(row.reason !== null ? { reason: row.reason } : {}),
        });
      } catch {
        // The row is the record. A lost event changes no outcome.
      }
    }
    this.wake(askId);
    return settled;
  }

  private wake(askId: string): void {
    for (const resolve of this.changed.get(askId) ?? []) resolve();
  }

  /**
   * Ends an open ask once: the deadline, the off switch or a stop. While the
   * child probably waits on its owner, it settles in Puddle only and nothing
   * reaches the PTY. Otherwise the send's abort sends one exact cancel.
   */
  private end(askId: string, status: PeerAskStatus, code: string | null): void {
    const row = this.store.get(askId);
    if (row === null || !isOpenAsk(row.status)) return;
    const entry = this.active.get(askId);
    // An ask a restart left (X26 review): what is known settles it, else the
    // same one cancel as its deadline.
    if (!entry && row.turn !== null) {
      if (!this.settleFromKnown(row)) this.endUndriven(row, status, code ?? status);
      return;
    }
    // The safe reading: any waiting_input or open prompt writes nothing.
    if (entry) entry.preserve = ownerMayWait(this.deps, row);
    if (!this.settle(askId, status, { error_code: code ?? status })) return;
    entry?.controller.abort();
  }

  // ---- Reads ----

  /** The caller's own ask, else `unknown_ask`, the same for every other case. */
  private own(caller: PeerAskCaller, askId: string): PeerTurn {
    const row = this.store.get(askId);
    if (
      row === null ||
      row.caller_session_id !== caller.sessionId ||
      row.profile_id !== caller.profileId
    )
      throw new PeerRouteError('unknown_ask');
    return row;
  }

  /** The record as the caller sees it, with the reply when completed and `withReply`. */
  private record(row: PeerTurn, withReply: boolean): PeerAskRecord {
    let title: string | null = null;
    let account: string | null = null;
    let provider: string | null = null;
    try {
      const chat = this.deps.sessions.get(row.target_session_id);
      title = chat.title ?? chat.agent_title ?? null;
      account = accountIn(this.deps.accounts, chat.account_id, row.profile_id)?.label ?? null;
      provider = chat.agent_type ?? null;
    } catch {
      // A chat that is gone still has its ask.
    }
    let reply: string | undefined;
    if (withReply && row.status === 'completed' && row.turn !== null) {
      const result = new RuntimeObservationStore(this.deps.db).turn(row.runtime_id!, row.turn);
      if (result?.status === 'completed') reply = result.reply;
    }
    return {
      ask_id: row.ask_id,
      request_id: row.request_id,
      chat_id: row.target_session_id,
      title,
      account,
      provider,
      status: row.status,
      created_at: row.created_at,
      deadline_at: row.deadline_at,
      settled_at: row.settled_at,
      error: row.error_code,
      reply_bytes: row.reply_bytes,
      // Only when there is one, as in `peer_ask_settled`: helpers 1 and 2
      // print every key, so a null one would add `reason: none` to each ask.
      ...(row.reason !== null ? { reason: row.reason } : {}),
      ...(reply !== undefined ? { reply } : {}),
    };
  }

  /** The current state: an open ask observes the child first. */
  private current(row: PeerTurn): PeerTurn {
    row = this.settleUndriven(row);
    if (isOpenAsk(row.status) && row.turn !== null) this.caller(row.ask_id).observe();
    return this.store.get(row.ask_id) ?? row;
  }

  /**
   * An open ask that no work of this process drives: one a daemon restart
   * left (X26). Read on demand, it settles from what is known and writes
   * nothing to the child: a never sent ask is `not_sent`, since its prompt was
   * never stored, a retained result settles it, and a runtime that has gone
   * with no result leaves it `unknown`. A read after its deadline, before the
   * timer fires, ends it as the timer does (`expire`).
   */
  private settleUndriven(row: PeerTurn): PeerTurn {
    if (this.closed || !isOpenAsk(row.status) || this.active.has(row.ask_id)) return row;
    if (row.turn === null) this.settle(row.ask_id, 'not_sent', { error_code: 'not_sent' });
    else if (!this.settleFromKnown(row) && this.now() >= Date.parse(row.deadline_at))
      this.expire(row.ask_id);
    return this.store.get(row.ask_id) ?? row;
  }

  view(caller: PeerAskCaller, askId: string): PeerAskRecord {
    return this.record(this.current(this.own(caller, askId)), true);
  }

  /** Whether an ask the caller owns has settled. Unknown ids count as settled. */
  settled(caller: PeerAskCaller, askId: string): boolean {
    const row = this.store.get(askId);
    return (
      row === null ||
      row.caller_session_id !== caller.sessionId ||
      row.profile_id !== caller.profileId ||
      !isOpenAsk(row.status)
    );
  }

  /** The longest wait the caller's own provider may hold (3.11). */
  waitCap(caller: PeerAskCaller): number {
    try {
      const type = this.deps.sessions.get(caller.sessionId).agent_type;
      return peerWaitCap(
        type !== null && this.deps.adapters.has(type) ? this.deps.adapters.get(type) : null,
      );
    } catch {
      return peerWaitCap(null);
    }
  }

  /**
   * Waits up to `seconds` (default 45) for the ask to settle, waking on its
   * row's change, the settle event of its result, or a fallback read that
   * starts at 100 ms and doubles to 2 s. Nothing is left behind when it ends.
   */
  async wait(
    caller: PeerAskCaller,
    askId: string,
    seconds: number | undefined,
    signal: AbortSignal,
  ): Promise<PeerAskRecord> {
    const limit = seconds ?? PEER_ASK_LIMITS.waitDefaultSeconds;
    let row = this.own(caller, askId);
    if (limit > this.waitCap(caller)) throw new PeerRouteError('invalid_request');
    const end = this.now() + limit * 1000;
    let fallback = ASK_READ_MS;
    for (;;) {
      row = this.current(row);
      const remaining = end - this.now();
      if (!isOpenAsk(row.status) || signal.aborted || remaining <= 0) return this.record(row, true);
      const done = new AbortController();
      const both = AbortSignal.any([signal, done.signal]);
      const waiters = this.changed.get(askId) ?? new Set<() => void>();
      this.changed.set(askId, waiters);
      let resolveChange!: () => void;
      const change = new Promise<void>((resolve) => (resolveChange = resolve));
      waiters.add(resolveChange);
      const sleeping = this.sleep(Math.min(fallback, remaining), both);
      try {
        await Promise.race([
          sleeping,
          change,
          ...(row.turn !== null ? [this.settles.next(row.runtime_id!, row.turn, both)] : []),
        ]);
      } catch {
        // An aborted sleep: the loop reads the current state and returns.
      } finally {
        done.abort();
        sleeping.catch(() => {});
        waiters.delete(resolveChange);
        if (waiters.size === 0 && this.changed.get(askId) === waiters) this.changed.delete(askId);
      }
      fallback = Math.min(fallback * 2, ASK_FALLBACK_MAX_MS);
    }
  }

  list(caller: PeerAskCaller, open: boolean): PeerAsksResponse {
    return {
      asks: this.store
        .list(caller.sessionId, open, PEER_ASK_LIMITS.asks)
        .filter((row) => row.profile_id === caller.profileId)
        .map((row) => this.settleUndriven(row))
        .filter((row) => !open || isOpenAsk(row.status))
        .map((row) => this.record(row, false)),
    };
  }

  /** What the daemon recorded for one of the caller's request ids. */
  observe(caller: PeerAskCaller, requestId: string): PeerObserveResponse {
    const ask = this.store.byRequest(caller.sessionId, requestId);
    if (ask !== null && ask.profile_id === caller.profileId)
      return { request_id: requestId, kind: 'ask', ask: this.record(this.current(ask), false) };
    const cancel = this.store.byCancelRequest(caller.sessionId, requestId);
    if (cancel !== null && this.store.get(cancel.ask_id)?.profile_id === caller.profileId)
      return {
        request_id: requestId,
        kind: 'cancel',
        ask_id: cancel.ask_id,
        outcome: cancel.outcome,
      };
    const start = this.deps.links.byRequest(caller.sessionId, requestId);
    if (start !== null && start.profile_id === caller.profileId)
      return { request_id: requestId, kind: 'start', chat_id: start.session_id };
    for (const requests of this.attached) {
      const found = requests.observe(caller, requestId);
      if (found !== null) return found;
    }
    throw new PeerRouteError('unknown_request');
  }

  /** Whether the caller gave this request id to any ask, relay, cancel, set, stop or report. */
  requestTaken(callerSessionId: string, requestId: string): boolean {
    return (
      this.store.byRequest(callerSessionId, requestId) !== null ||
      this.store.byCancelRequest(callerSessionId, requestId) !== null ||
      this.attachedTaken(callerSessionId, requestId)
    );
  }

  private attachedTaken(callerSessionId: string, requestId: string): boolean {
    return this.attached.some((requests) => requests.taken(callerSessionId, requestId));
  }

  /**
   * Called once by `PeerControl` (X14) and once by `PeerReports` (X15), so
   * their request ids conflict and observe here.
   */
  attachControl(requests: PeerControlRequests): void {
    this.attached.push(requests);
  }

  /** Open asks of a caller, and the open ask on a chat, for `whoami` and `chats`. */
  openCount(sessionId: string): number {
    let count = 0;
    for (const row of this.store.list(sessionId, true, -1))
      if (isOpenAsk(this.settleUndriven(row).status)) count++;
    return count;
  }

  openOn(chatId: string): string | null {
    const row = this.store.openOn(chatId);
    return row !== null && isOpenAsk(this.settleUndriven(row).status) ? row.ask_id : null;
  }

  asksToday(rootSessionId: string, at: Date): number {
    return this.store.asksInLastDay(rootSessionId, at).count;
  }

  // ---- Mutations after the ask ----

  /** Marks a printed reply consumed, so its capacity can be reclaimed (3.12). */
  ack(caller: PeerAskCaller, askId: string): PeerAckResponse {
    const row = this.own(caller, askId);
    if (isOpenAsk(row.status) || row.turn === null)
      return { ask_id: row.ask_id, acknowledged: false };
    return {
      ask_id: row.ask_id,
      acknowledged: acknowledgePeerResult(this.deps.db, row.runtime_id!, row.turn),
    };
  }

  /**
   * At most one cancel per ask. While the child probably waits on its owner
   * it refuses with `waiting_owner` and writes nothing. An ask not yet sent
   * settles in Puddle only. A cancel whose send was claimed but not confirmed
   * answers `uncertain` and is never sent again.
   */
  async cancel(
    caller: PeerAskCaller,
    askId: string,
    requestId: string,
  ): Promise<PeerCancelResponse> {
    const row = this.own(caller, askId);
    const repeated = this.store.byCancelRequest(caller.sessionId, requestId);
    if (repeated !== null) {
      if (repeated.ask_id !== row.ask_id) throw new PeerRouteError('request_conflict');
      return { ask_id: row.ask_id, outcome: repeated.outcome };
    }
    if (
      this.store.byRequest(caller.sessionId, requestId) !== null ||
      this.deps.links.byRequest(caller.sessionId, requestId) !== null ||
      this.attachedTaken(caller.sessionId, requestId)
    )
      throw new PeerRouteError('request_conflict');
    const current = this.current(row);
    if (!isOpenAsk(current.status)) {
      this.store.recordCancel(caller.sessionId, row.ask_id, requestId, 'already_settled');
      return { ask_id: row.ask_id, outcome: 'already_settled' };
    }
    if (current.turn === null) {
      if (this.settle(row.ask_id, 'cancelled', { error_code: 'cancelled' })) {
        this.active.get(row.ask_id)?.controller.abort();
        this.store.recordCancel(caller.sessionId, row.ask_id, requestId, 'cancelled_unsent');
        return { ask_id: row.ask_id, outcome: 'cancelled_unsent' };
      }
      this.store.recordCancel(caller.sessionId, row.ask_id, requestId, 'already_settled');
      return { ask_id: row.ask_id, outcome: 'already_settled' };
    }
    if (ownerMayWait(this.deps, current)) throw new PeerRouteError('waiting_owner');
    if (current.cancellation_attempted === 1) {
      this.store.recordCancel(caller.sessionId, row.ask_id, requestId, 'cancel_sent');
      return { ask_id: row.ask_id, outcome: 'cancel_sent' };
    }
    const turnCaller = this.caller(row.ask_id);
    this.store.recordCancel(caller.sessionId, row.ask_id, requestId, 'cancel_sent');
    try {
      await this.deps.turns.cancelFor(
        current.target_session_id,
        turnCaller,
        { session_id: current.target_session_id, segment_id: current.segment_id! },
        current.turn,
        () => true,
      );
    } catch (error) {
      if (error instanceof PeerRouteError && error.code === 'waiting_owner') throw error;
      throw new PeerRouteError('uncertain');
    }
    return { ask_id: row.ask_id, outcome: 'cancel_sent' };
  }

  /**
   * A stop of the chat is about to be sent (X14): its open ask ends once, in
   * Puddle only, since the stop itself ends the turn and nothing else may be
   * written to the child. Returns whether an ask ended.
   */
  endOnStop(chatId: string): boolean {
    const row = this.store.openOn(chatId);
    if (row === null || !isOpenAsk(row.status)) return false;
    const entry = this.active.get(row.ask_id);
    if (entry) entry.preserve = true;
    if (!this.settle(row.ask_id, 'cancelled', { error_code: 'peer_stopped' })) return false;
    entry?.controller.abort();
    return true;
  }

  /**
   * The owner took the chat over (X17, D21): its open ask settles
   * `owner_took_over` once, in Puddle only. His own input ends the turn, so
   * nothing more is written to the child. Returns whether an ask ended.
   */
  ownerTookOver(chatId: string): boolean {
    const row = this.store.openOn(chatId);
    if (row === null || !isOpenAsk(row.status)) return false;
    const entry = this.active.get(row.ask_id);
    if (entry) entry.preserve = true;
    if (!this.settle(row.ask_id, 'owner_took_over', { error_code: 'owner_took_over' }))
      return false;
    entry?.controller.abort();
    return true;
  }

  /**
   * The owner answered a question the child waits on (X17, D21): the open sent
   * ask keeps going and keeps the wait, so the input that may end its turn
   * reads `owner_answered`, never a takeover. Writes nothing to the child.
   */
  ownerAnswered(chatId: string): void {
    const row = this.store.openOn(chatId);
    if (row === null || !isOpenAsk(row.status) || row.turn === null) return;
    this.store.observe(row.ask_id, row.child_busy === 1, true);
  }

  /**
   * The profile's peer switch changed. Turned off, it ends each open ask of
   * the profile once: one exact cancel, or in Puddle only while the child
   * probably waits on its owner (3.9, 3.12).
   */
  profileChanged(profileId: string): void {
    // A closed service leaves its rows open for the next daemon's boot pass.
    if (this.closed || this.deps.profiles.getSettings(profileId).peerControl === true) return;
    for (const row of this.store.openInProfile(profileId))
      this.end(row.ask_id, 'cancelled', 'peer_control_off');
  }

  /**
   * Stops the background work without a cancel or a settle: rows stay open
   * for the next daemon's boot pass (X26). A cancel already in flight ends.
   */
  async close(): Promise<void> {
    this.closed = true;
    const works: Promise<void>[] = [...this.expiring];
    for (const entry of this.active.values()) {
      entry.preserve = true;
      this.timers.clear(entry.deadline);
      entry.controller.abort();
      works.push(entry.work);
    }
    for (const handle of this.adopted.values()) this.timers.clear(handle);
    this.adopted.clear();
    this.deferred.clear();
    await Promise.allSettled(works);
    for (const waiters of this.changed.values()) for (const resolve of waiters) resolve();
  }
}

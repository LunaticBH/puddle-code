/**
 * `PeerTurnCaller` (peer agents X13, roadmap 3.12): the runtime turn caller of
 * one exact peer ask, over its `peer_turns` row.
 *
 * - `check` confirms, before the reservation and again immediately before the
 *   one send, that the ask is still open, peer control is on, the `peer_links`
 *   row still ties the target to the calling placement in its profile, the
 *   owner has not taken the target over, the target account may still be
 *   started and the target chat's `peer_control` is not false (3.3).
 * - `reserve` reserves the turn through the shared admission and writes it on
 *   the row in the same transaction, before anything is sent. A full result
 *   store throws `ResultRetentionFull`, which the ask maps to `results_full`.
 * - `read` reads the retained result without consuming it. Only the caller's
 *   `ack` consumes it. While the turn runs, each read also records whether the
 *   child probably waits on its owner (3.12).
 * - `checkCancellation` consumes the one cancel durably, and refuses while
 *   the child probably waits on its owner, so no interrupt byte reaches it.
 */
import type { RuntimePlacement, RuntimeTurnResult } from '@puddle/shared';
import type { Db } from '../db/db.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { PeerLink, PeerLinkStore } from '../db/stores/peer-links.js';
import { PeerMoveStore } from '../db/stores/peer-moves.js';
import { isOpenAsk, type PeerTurn, type PeerTurnStore } from '../db/stores/peer-turns.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import { RuntimeObservationStore } from '../db/stores/runtime-observations.js';
import { reserveRuntimeTurn } from '../db/stores/runtime-results/admission.js';
import type { ResultCapacityLimits } from '../db/stores/runtime-results/limits.js';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import type { RuntimeTurnCaller } from '../runtime/controller/turns/caller.js';

export interface PeerTurnCallerDeps {
  db: Db;
  asks: PeerTurnStore;
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: Pick<PeerLinkStore, 'get'>;
  runtimes: Pick<RuntimeStore, 'get'>;
  /** Whether the child has an open prompt the adapter reports. */
  pendingPrompt?: (sessionId: string) => boolean;
  limits?: ResultCapacityLimits;
}

/** The ask ended before its send: nothing may be sent for it. */
export class PeerAskEnded extends Error {
  constructor() {
    super('The peer ask has ended');
    this.name = 'PeerAskEnded';
  }
}

/**
 * What the child looks like now. `waiting` is what wait and reply show: the
 * idle prompt the ask found is not a wait, only waiting_input after work is.
 * `mayWait` is the safe reading for anything that writes: any open prompt or
 * waiting_input, since a dialogue can open between two reads before any read
 * saw the child running, or the status detector can report running late.
 */
export function childState(
  deps: Pick<PeerTurnCallerDeps, 'sessions' | 'pendingPrompt'>,
  targetSessionId: string,
  busySeen: boolean,
): { busy: boolean; waiting: boolean; mayWait: boolean } {
  let status: string;
  try {
    status = deps.sessions.get(targetSessionId).status;
  } catch {
    return { busy: false, waiting: false, mayWait: false };
  }
  const busy = status === 'running';
  const prompt = deps.pendingPrompt?.(targetSessionId) === true;
  const waiting = prompt || ((busySeen || busy) && status === 'waiting_input');
  return { busy, waiting, mayWait: prompt || status === 'waiting_input' };
}

/**
 * Whether nothing may be written to the child of a sent ask: it reads
 * `waiting_owner`, or may wait on its owner now (3.12, hard rule 6). Every
 * path that could send a cancel asks this, never the displayed status alone.
 */
export function ownerMayWait(
  deps: Pick<PeerTurnCallerDeps, 'sessions' | 'pendingPrompt'>,
  row: Pick<PeerTurn, 'turn' | 'status' | 'target_session_id' | 'child_busy'>,
): boolean {
  if (row.turn === null) return false;
  return (
    row.status === 'waiting_owner' ||
    childState(deps, row.target_session_id, row.child_busy === 1).mayWait
  );
}

/** The request id of a hand-over move's briefing ask (X16): never one a helper can send. */
export function peerMoveBriefingRequestId(moveId: string): string {
  return `move-${moveId}`;
}

/**
 * Whether `requestId` is the briefing of the hand-over move that created
 * `link`'s chat, sent by the moved chat (peer agents X16). The new chat takes
 * the source's caller, so the moved chat is not its caller: this one ask is
 * its only authority over it.
 */
function moveBriefing(
  deps: { db?: Db },
  link: PeerLink,
  callerSessionId: string,
  requestId: string | undefined,
): boolean {
  if (deps.db === undefined || link.kind !== 'move' || requestId === undefined) return false;
  if (!requestId.startsWith('move-')) return false;
  const moveId = requestId.slice('move-'.length);
  return new PeerMoveStore(deps.db).briefing(link.session_id, callerSessionId, moveId) !== null;
}

/**
 * Peer authority over the target chat, without the row: shared by admission
 * and by `check`. Throws the code the ask answers. `requestId` is the ask's,
 * which only a move's briefing needs.
 */
export function peerTargetAllowed(
  deps: Pick<PeerTurnCallerDeps, 'profiles' | 'links' | 'sessions' | 'accounts'> & { db?: Db },
  caller: { profileId: string; sessionId: string },
  targetSessionId: string,
  requestId?: string,
): void {
  if (deps.profiles.getSettings(caller.profileId).peerControl !== true)
    throw new PeerRouteError('peer_control_off');
  const link = deps.links.get(targetSessionId);
  if (
    link === null ||
    (link.caller_session_id !== caller.sessionId &&
      !moveBriefing(deps, link, caller.sessionId, requestId)) ||
    link.profile_id !== caller.profileId
  )
    throw new PeerRouteError('unknown_chat');
  if (link.owner_took_over_at !== null) throw new PeerRouteError('owner_took_over');
  const chat = deps.sessions.get(targetSessionId);
  let access = 'off';
  if (chat.account_id !== null) {
    try {
      const account = deps.accounts.get(chat.account_id);
      if (account.profile_id === caller.profileId) access = account.peer_access ?? 'off';
    } catch {
      access = 'off';
    }
  }
  if (access !== 'full' && access !== 'start_only') throw new PeerRouteError('account_peer_off');
  if (chat.peer_control === false) throw new PeerRouteError('peer_off');
}

export class PeerTurnCaller implements RuntimeTurnCaller {
  /**
   * True once `askFor` released the reservation: it does so only when the
   * prompt was never sent, or the owner refused it before admitting any work.
   * This is the only proof that a reserved ask was not sent.
   */
  released = false;

  constructor(
    private readonly deps: PeerTurnCallerDeps,
    readonly askId: string,
  ) {}

  private row() {
    const row = this.deps.asks.get(this.askId);
    if (row === null) throw new PeerAskEnded();
    return row;
  }

  check(runtimeId: string): void {
    const row = this.row();
    if (!isOpenAsk(row.status)) throw new PeerAskEnded();
    if (row.runtime_id !== null && row.runtime_id !== runtimeId)
      throw new Error('Peer ask runtime changed');
    peerTargetAllowed(
      this.deps,
      { profileId: row.profile_id, sessionId: row.caller_session_id },
      row.target_session_id,
      row.request_id,
    );
    const binding = this.deps.runtimes.get(runtimeId);
    if (binding === null || binding.active_session_id !== row.target_session_id)
      throw new PeerRouteError('unknown_chat');
  }

  reserve(
    runtimeId: string,
    placement: RuntimePlacement,
    expectedRef: string | null,
    observedTurn: number,
  ): number {
    return this.deps.db.transaction(() => {
      this.check(runtimeId);
      const turn = reserveRuntimeTurn(
        this.deps.db,
        runtimeId,
        placement,
        observedTurn,
        this.deps.limits,
      );
      this.deps.asks.bindTurn(this.askId, runtimeId, turn, placement.segment_id, expectedRef);
      return turn;
    })();
  }

  read(runtimeId: string, turn: number): RuntimeTurnResult | null {
    const row = this.row();
    if (row.runtime_id !== runtimeId || row.turn !== turn)
      throw new Error('Peer ask turn binding does not match');
    const result = new RuntimeObservationStore(this.deps.db).turn(runtimeId, turn);
    if (!result || result.status === 'running') this.observe();
    return result;
  }

  /** Records whether the child works or probably waits on its owner. */
  observe(): { waiting: boolean } {
    const row = this.row();
    if (!isOpenAsk(row.status) || row.turn === null) return { waiting: row.owner_waited === 1 };
    const state = childState(this.deps, row.target_session_id, row.child_busy === 1);
    this.deps.asks.observe(this.askId, state.busy, state.waiting);
    return state;
  }

  checkCancellation(runtimeId: string, turn: number): void {
    const row = this.row();
    if (row.runtime_id !== runtimeId || row.turn !== turn)
      throw new Error('Peer ask turn binding does not match');
    // Never write an interrupt byte to a chat that may wait on its owner.
    if (ownerMayWait(this.deps, row)) throw new PeerRouteError('waiting_owner');
    if (!this.deps.asks.claimCancellation(this.askId))
      throw new Error('Peer ask cancellation was already attempted');
  }

  releaseUnused(
    runtimeId: string,
    placement: RuntimePlacement,
    expectedRef: string | null,
    turn: number,
  ): void {
    // Set first: a lost storage write keeps the charge, not the proof.
    this.released = true;
    this.deps.db.transaction(() => {
      const row = this.row();
      if (
        row.runtime_id !== runtimeId ||
        row.turn !== turn ||
        row.segment_id !== placement.segment_id ||
        row.expected_ref !== expectedRef
      )
        throw new Error('Unused result reservation no longer matches its peer ask');
      // The turn number stays on the row, so it is never given again.
      this.deps.db
        .prepare(
          `DELETE FROM runtime_result_charges WHERE runtime_id = ? AND turn = ?
        AND NOT EXISTS (SELECT 1 FROM runtime_turns WHERE runtime_id = ? AND turn = ?)`,
        )
        .run(runtimeId, turn, runtimeId, turn);
    })();
  }
}

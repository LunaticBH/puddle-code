/**
 * The `peer_turns` rows (migration 064, peer agents X13): one per exact ask,
 * ids and codes only. A settled row never changes status again: every status
 * write is conditional on the row still being open. Each cancel request of an
 * ask is a `peer_cancel_requests` row (migration 065). A settled ask may carry
 * a reason code (migration 066, X38): only a code of `PEER_ASK_REASONS` is
 * written, and a value this daemon does not know reads as `other`.
 */
import {
  PEER_OPEN_ASK_STATUSES,
  peerAskReasonSchema,
  type PeerAskReason,
  type PeerAskStatus,
  type PeerCancelOutcome,
} from '@puddle/shared';
import type { Db } from '../db.js';

export interface PeerTurn {
  ask_id: string;
  profile_id: string;
  caller_session_id: string;
  root_session_id: string;
  request_id: string;
  intent_digest: string;
  target_session_id: string;
  runtime_id: string | null;
  turn: number | null;
  segment_id: string | null;
  expected_ref: string | null;
  created_at: string;
  deadline_at: string;
  status: PeerAskStatus;
  child_busy: 0 | 1;
  owner_waited: 0 | 1;
  cancellation_attempted: 0 | 1;
  error_code: string | null;
  reply_bytes: number | null;
  settled_at: string | null;
  /** What Puddle saw when the ask failed or was interrupted (X38). Null otherwise. */
  reason: PeerAskReason | null;
}

export interface PeerCancelRequest {
  ask_id: string;
  outcome: PeerCancelOutcome;
}

export type NewPeerTurn = Pick<
  PeerTurn,
  | 'ask_id'
  | 'profile_id'
  | 'caller_session_id'
  | 'root_session_id'
  | 'request_id'
  | 'intent_digest'
  | 'target_session_id'
  | 'created_at'
  | 'deadline_at'
>;

const OPEN = `status IN (${PEER_OPEN_ASK_STATUSES.map((status) => `'${status}'`).join(', ')})`;

export function isOpenAsk(status: PeerAskStatus): boolean {
  return PEER_OPEN_ASK_STATUSES.includes(status);
}

/** A stored reason as this daemon reads it: null, a known code, or `other`. */
function reasonOf(value: unknown): PeerAskReason | null {
  if (value === null || value === undefined) return null;
  const known = peerAskReasonSchema.safeParse(value);
  return known.success ? known.data : 'other';
}

function rowOf(value: unknown): PeerTurn | null {
  if (value === undefined) return null;
  const row = value as PeerTurn;
  return { ...row, reason: reasonOf(row.reason) };
}

const rowsOf = (values: unknown[]): PeerTurn[] => values.map((value) => rowOf(value)!);

export class PeerTurnStore {
  constructor(private readonly db: Db) {}

  insert(row: NewPeerTurn): PeerTurn {
    this.db
      .prepare(
        `INSERT INTO peer_turns (ask_id, profile_id, caller_session_id, root_session_id, request_id,
        intent_digest, target_session_id, created_at, deadline_at, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_ready')`,
      )
      .run(
        row.ask_id,
        row.profile_id,
        row.caller_session_id,
        row.root_session_id,
        row.request_id,
        row.intent_digest,
        row.target_session_id,
        row.created_at,
        row.deadline_at,
      );
    return this.get(row.ask_id)!;
  }

  get(askId: string): PeerTurn | null {
    return rowOf(this.db.prepare('SELECT * FROM peer_turns WHERE ask_id = ?').get(askId));
  }

  byTurn(runtimeId: string, turn: number): PeerTurn | null {
    return rowOf(
      this.db
        .prepare('SELECT * FROM peer_turns WHERE runtime_id = ? AND turn = ?')
        .get(runtimeId, turn),
    );
  }

  byRequest(callerSessionId: string, requestId: string): PeerTurn | null {
    return rowOf(
      this.db
        .prepare('SELECT * FROM peer_turns WHERE caller_session_id = ? AND request_id = ?')
        .get(callerSessionId, requestId),
    );
  }

  /** A cancel request of the caller: the ask it named and what it was answered. */
  byCancelRequest(callerSessionId: string, requestId: string): PeerCancelRequest | null {
    return (
      (this.db
        .prepare(
          `SELECT ask_id, outcome FROM peer_cancel_requests
          WHERE caller_session_id = ? AND request_id = ?`,
        )
        .get(callerSessionId, requestId) as PeerCancelRequest | undefined) ?? null
    );
  }

  /** The open ask on a chat, if any. */
  openOn(targetSessionId: string): PeerTurn | null {
    return rowOf(
      this.db
        .prepare(`SELECT * FROM peer_turns WHERE target_session_id = ? AND ${OPEN} LIMIT 1`)
        .get(targetSessionId),
    );
  }

  /** Whether any ask to a chat reserved a turn: its first message has gone. */
  hasSent(targetSessionId: string): boolean {
    return (
      this.db
        .prepare(
          'SELECT 1 FROM peer_turns WHERE target_session_id = ? AND turn IS NOT NULL LIMIT 1',
        )
        .get(targetSessionId) !== undefined
    );
  }

  /**
   * The last ask sent to a chat on one runtime: the one with the highest turn
   * (X46). It walks the `(runtime_id, turn)` unique index from the newest turn
   * and stops at the first row for the chat, so it reads only that runtime's
   * rows and never the whole table.
   */
  lastSentOn(runtimeId: string, targetSessionId: string): PeerTurn | null {
    return rowOf(
      this.db
        .prepare(
          `SELECT * FROM peer_turns WHERE runtime_id = ? AND target_session_id = ?
          ORDER BY turn DESC LIMIT 1`,
        )
        .get(runtimeId, targetSessionId),
    );
  }

  /** Every open ask, for the boot pass (X26). The partial `peer_turns_open` index covers it. */
  openAll(): PeerTurn[] {
    return rowsOf(this.db.prepare(`SELECT * FROM peer_turns WHERE ${OPEN}`).all());
  }

  /** Open asks of a profile, for the off switch. */
  openInProfile(profileId: string): PeerTurn[] {
    return rowsOf(
      this.db.prepare(`SELECT * FROM peer_turns WHERE profile_id = ? AND ${OPEN}`).all(profileId),
    );
  }

  asksInLastDay(rootSessionId: string, now: Date): { count: number; oldest: string | null } {
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM peer_turns
        WHERE root_session_id = ? AND created_at > ?`,
      )
      .get(rootSessionId, since) as { n: number; oldest: string | null };
    return { count: row.n, oldest: row.oldest };
  }

  /** The caller's asks, newest first. A limit of -1 reads them all. */
  list(callerSessionId: string, open: boolean, limit: number): PeerTurn[] {
    return rowsOf(
      this.db
        .prepare(
          `SELECT * FROM peer_turns WHERE caller_session_id = ? ${open ? `AND ${OPEN}` : ''}
          ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(callerSessionId, limit),
    );
  }

  /** Inside the turn admission transaction: the turn this ask will send. */
  bindTurn(
    askId: string,
    runtimeId: string,
    turn: number,
    segmentId: string,
    expectedRef: string | null,
  ): void {
    const changed = this.db
      .prepare(
        `UPDATE peer_turns SET runtime_id = ?, turn = ?, segment_id = ?, expected_ref = ?,
        status = 'running' WHERE ask_id = ? AND status = 'awaiting_ready' AND runtime_id IS NULL`,
      )
      .run(runtimeId, turn, segmentId, expectedRef, askId).changes;
    if (changed !== 1) throw new Error('Peer ask is no longer waiting to be sent');
  }

  /**
   * Records what the child looked like while the ask was open. True when a
   * value changed. An open ask is read about once per 2 s (X30), so an
   * unchanged row is not written again: an update that changes nothing still
   * commits a write (peer agents X23).
   */
  observe(askId: string, busy: boolean, waiting: boolean): boolean {
    const b = busy ? 1 : 0;
    const w = waiting ? 1 : 0;
    const status = waiting ? 'waiting_owner' : 'running';
    return (
      this.db
        .prepare(
          `UPDATE peer_turns SET
          child_busy = MAX(child_busy, ?),
          owner_waited = MAX(owner_waited, ?),
          status = CASE WHEN status = 'awaiting_ready' THEN status ELSE ? END
          WHERE ask_id = ? AND ${OPEN}
            AND (child_busy < ? OR owner_waited < ?
              OR (status != 'awaiting_ready' AND status != ?))`,
        )
        .run(b, w, status, askId, b, w, status).changes === 1
    );
  }

  /** Settles an open ask. False when it had already settled. A reason is always a known code. */
  settle(
    askId: string,
    status: PeerAskStatus,
    at: string,
    fields: {
      error_code?: string | null;
      reply_bytes?: number | null;
      reason?: PeerAskReason | null;
    } = {},
  ): boolean {
    const reason = fields.reason == null ? null : peerAskReasonSchema.parse(fields.reason);
    return (
      this.db
        .prepare(
          `UPDATE peer_turns SET status = ?, settled_at = ?, error_code = ?, reply_bytes = ?,
          reason = ? WHERE ask_id = ? AND ${OPEN}`,
        )
        .run(status, at, fields.error_code ?? null, fields.reply_bytes ?? null, reason, askId)
        .changes === 1
    );
  }

  /** Consumes the one cancel. False when it was already attempted. */
  claimCancellation(askId: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE peer_turns SET cancellation_attempted = 1
          WHERE ask_id = ? AND cancellation_attempted = 0`,
        )
        .run(askId).changes === 1
    );
  }

  /** Records one of the caller's cancel requests and its outcome. False when the id was taken. */
  recordCancel(
    callerSessionId: string,
    askId: string,
    requestId: string,
    outcome: PeerCancelOutcome,
  ): boolean {
    return (
      this.db
        .prepare(
          `INSERT OR IGNORE INTO peer_cancel_requests (caller_session_id, request_id, ask_id, outcome)
          VALUES (?, ?, ?, ?)`,
        )
        .run(callerSessionId, requestId, askId, outcome).changes === 1
    );
  }
}

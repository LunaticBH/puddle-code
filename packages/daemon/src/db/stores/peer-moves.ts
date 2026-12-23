import type { AgentEffort, AgentModel, PeerMoveKind, PeerMoveStatus } from '@puddle/shared';
import type { Db } from '../db.js';

/** One scheduled move (peer agents X16, migration 067). */
export interface PeerMove {
  id: string;
  profile_id: string;
  session_id: string;
  caller_session_id: string;
  request_id: string;
  intent_digest: string;
  root_session_id: string;
  kind: PeerMoveKind;
  target_account_id: number;
  model: AgentModel | null;
  effort: AgentEffort | null;
  note: string;
  take_children: boolean;
  stop_source: boolean;
  status: PeerMoveStatus;
  new_session_id: string | null;
  briefing_ask_id: string | null;
  error_code: string | null;
  created_at: string;
  settled_at: string | null;
}

export type NewPeerMove = Omit<
  PeerMove,
  'status' | 'new_session_id' | 'briefing_ask_id' | 'error_code' | 'settled_at'
>;

type Row = Omit<PeerMove, 'take_children' | 'stop_source'> & {
  take_children: number;
  stop_source: number;
};

const FINAL: readonly PeerMoveStatus[] = ['done', 'failed', 'dropped', 'cancelled'];

function toMove(row: Row | undefined): PeerMove | null {
  return row
    ? { ...row, take_children: row.take_children === 1, stop_source: row.stop_source === 1 }
    : null;
}

export class PeerMoveStore {
  constructor(private readonly db: Db) {}

  get(id: string): PeerMove | null {
    return toMove(this.db.prepare('SELECT * FROM peer_moves WHERE id = ?').get(id) as Row);
  }

  byRequest(callerSessionId: string, requestId: string): PeerMove | null {
    return toMove(
      this.db
        .prepare('SELECT * FROM peer_moves WHERE caller_session_id = ? AND request_id = ?')
        .get(callerSessionId, requestId) as Row,
    );
  }

  /** The chat's pending move, if any: at most one (the partial unique index). */
  pendingOf(sessionId: string): PeerMove | null {
    return toMove(
      this.db
        .prepare("SELECT * FROM peer_moves WHERE session_id = ? AND status = 'pending'")
        .get(sessionId) as Row,
    );
  }

  /**
   * The chat's move that has not ended: pending, running or waiting to stop
   * its source. A second move of the chat refuses while one exists.
   */
  unsettledOf(sessionId: string): PeerMove | null {
    return toMove(
      this.db
        .prepare(
          `SELECT * FROM peer_moves WHERE session_id = ?
          AND status IN ('pending', 'running', 'stopping_source') LIMIT 1`,
        )
        .get(sessionId) as Row,
    );
  }

  /**
   * The hand overs whose new chat is `newSessionId` and that wait to stop
   * their source, read through the `new_session_id` index.
   */
  stoppingFor(newSessionId: string): PeerMove[] {
    return (
      this.db
        .prepare("SELECT * FROM peer_moves WHERE new_session_id = ? AND status = 'stopping_source'")
        .all(newSessionId) as Row[]
    ).map((row) => toMove(row)!);
  }

  /** Moves a stopped daemon left running: never run again, only recorded as failed. */
  running(): PeerMove[] {
    return (
      this.db.prepare("SELECT * FROM peer_moves WHERE status = 'running'").all() as Row[]
    ).map((row) => toMove(row)!);
  }

  /** The hand-over move whose briefing is `askRequestId` to `newSessionId`, from `callerSessionId`. */
  briefing(newSessionId: string, callerSessionId: string, moveId: string): PeerMove | null {
    return toMove(
      this.db
        .prepare(
          `SELECT * FROM peer_moves WHERE id = ? AND new_session_id = ? AND session_id = ?
          AND kind = 'hand_over'`,
        )
        .get(moveId, newSessionId, callerSessionId) as Row,
    );
  }

  insert(input: NewPeerMove): PeerMove {
    this.db
      .prepare(
        `INSERT INTO peer_moves (id, profile_id, session_id, caller_session_id, request_id,
        intent_digest, root_session_id, kind, target_account_id, model, effort, note,
        take_children, stop_source, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        input.id,
        input.profile_id,
        input.session_id,
        input.caller_session_id,
        input.request_id,
        input.intent_digest,
        input.root_session_id,
        input.kind,
        input.target_account_id,
        input.model,
        input.effort,
        input.note,
        input.take_children ? 1 : 0,
        input.stop_source ? 1 : 0,
        input.created_at,
      );
    return this.get(input.id)!;
  }

  /**
   * Moves `id` from `from` to `to`, settling it when `to` is final. Returns
   * whether this call made the change: two callers can never both take it.
   */
  transition(
    id: string,
    from: PeerMoveStatus,
    to: PeerMoveStatus,
    at: Date,
    errorCode: string | null = null,
  ): boolean {
    return (
      this.db
        .prepare(
          `UPDATE peer_moves SET status = ?, error_code = COALESCE(?, error_code),
          settled_at = CASE WHEN ? THEN ? ELSE settled_at END
          WHERE id = ? AND status = ?`,
        )
        .run(to, errorCode, FINAL.includes(to) ? 1 : 0, at.toISOString(), id, from).changes === 1
    );
  }

  /** Records the hand-over chat. Call it inside the session insert transaction. */
  setNewSession(id: string, sessionId: string): void {
    this.db.prepare('UPDATE peer_moves SET new_session_id = ? WHERE id = ?').run(sessionId, id);
  }

  setBriefing(id: string, askId: string): void {
    this.db.prepare('UPDATE peer_moves SET briefing_ask_id = ? WHERE id = ?').run(askId, id);
  }
}

import type { Db } from '../db.js';
import {
  completedStop,
  interruptedByReboot,
  limitOwnerCounts,
  stopHidesLimit,
} from './limit-stops.js';

/**
 * The second decisions automatic continue keeps for limits it refused only
 * for capacity (migration 058, SPEC §5 "Auto-continue", K13). One row per
 * limit. A row is `pending` until it is consumed just before the coordinator
 * acts, cancelled when the owner used the session or turned automatic continue
 * off, or refused when the second decision found nothing to do. None of these
 * goes back to `pending`, so a restart never decides a limit a third time,
 * except a consumption whose act the closing daemon cut off before it did
 * anything (`restore`, K26.30).
 *
 * The store keeps the ids of sessions with a pending row in memory, read once
 * at construction and refreshed by every write here, so the owner's input can
 * be checked against it on every keystroke without a database read.
 */

/** Pending rows kept at once. A further limit refused for capacity stores nothing. */
export const REDECISIONS_MAX = 64;
/** Settled rows older than this are pruned. */
const KEPT_MS = 2 * 24 * 60 * 60_000;

/**
 * Session events that happen without the owner: the agent ending by itself,
 * the daemon losing an owner, the agent naming its conversation or a limit.
 * Every other event (a resume, a stop, an archive, a switch by hand, a native
 * switch, a failed launch) is the owner's, or a launch's, and cancels.
 */
export const PASSIVE_EVENTS: readonly string[] = [
  'exited',
  'interrupted',
  'native_session_end',
  'runtime_failed',
  'limit_reached',
  'session_ref_captured',
  'onboarding_notes_updated',
];

export type RedecisionState = 'pending' | 'consumed' | 'cancelled' | 'refused';

export interface RedecisionKey {
  runtimeId: string;
  limitId: string;
}

/** A row cancelled without acting, by its key and session. */
export interface CancelledRedecision extends RedecisionKey {
  sessionId: string;
  /**
   * Whether the session still showed the row's limit when it was cancelled,
   * read before the hold's reboot mark was cleared (K26.16): the withdrawal
   * notice follows this, since the cleared mark hides the limit afterwards.
   */
  shown?: boolean;
}

/** What the second decision is bound to, written with the first decision's refusal. */
export interface NewRedecision extends RedecisionKey {
  sessionId: string;
  /** The account the limit was on, from the owner's binding. */
  accountId: number;
  segmentId: string;
  conversationId: number | null;
  agentSessionRef: string | null;
  /** The session's stored model when the limit was decided, null for none. */
  agentModel: string | null;
  /** The model the limit's text named (K19), null for none. */
  limitModel: string | null;
  /** The newest session event at that time: any later one of the owner's cancels. */
  eventMark: number;
  resetAt: string;
  dueAt: string;
}

export interface Redecision extends NewRedecision {
  storedAt: string;
}

export interface RedecisionRow {
  runtime_id: string;
  limit_id: string;
  session_id: string;
  account_id: number;
  segment_id: string;
  conversation_id: number | null;
  agent_session_ref: string | null;
  agent_model: string | null;
  limit_model: string | null;
  event_mark: number;
  reset_at: string;
  due_at: string;
  stored_at: string;
  state: RedecisionState;
  action: 'source' | 'switch' | null;
  reason: string | null;
  settled_at: string | null;
}

const toRedecision = (row: RedecisionRow): Redecision => ({
  runtimeId: row.runtime_id,
  limitId: row.limit_id,
  sessionId: row.session_id,
  accountId: row.account_id,
  segmentId: row.segment_id,
  conversationId: row.conversation_id,
  agentSessionRef: row.agent_session_ref,
  agentModel: row.agent_model,
  limitModel: row.limit_model,
  eventMark: row.event_mark,
  resetAt: row.reset_at,
  dueAt: row.due_at,
  storedAt: row.stored_at,
});

export class RedecisionStore {
  private readonly pendingSessions = new Set<string>();

  constructor(private readonly db: Db) {
    const rows = db
      .prepare(`SELECT DISTINCT session_id FROM auto_continue_redecisions WHERE state = 'pending'`)
      .all() as Array<{ session_id: string }>;
    for (const row of rows) this.pendingSessions.add(row.session_id);
  }

  /**
   * Stores one pending row, false when the bound is reached or the limit
   * already has one. Settled rows past their keeping time are pruned first.
   */
  insert(entry: NewRedecision, now: Date): boolean {
    const inserted = this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM auto_continue_redecisions
          WHERE state != 'pending' AND settled_at IS NOT NULL AND settled_at < ?`,
        )
        .run(new Date(now.getTime() - KEPT_MS).toISOString());
      const { n } = this.db
        .prepare(`SELECT COUNT(*) AS n FROM auto_continue_redecisions WHERE state = 'pending'`)
        .get() as { n: number };
      if (n >= REDECISIONS_MAX) return false;
      return (
        this.db
          .prepare(
            `INSERT INTO auto_continue_redecisions
            (runtime_id, limit_id, session_id, account_id, segment_id, conversation_id,
             agent_session_ref, agent_model, limit_model, event_mark, reset_at, due_at,
             stored_at, state)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT DO NOTHING`,
          )
          .run(
            entry.runtimeId,
            entry.limitId,
            entry.sessionId,
            entry.accountId,
            entry.segmentId,
            entry.conversationId,
            entry.agentSessionRef,
            entry.agentModel,
            entry.limitModel,
            entry.eventMark,
            entry.resetAt,
            entry.dueAt,
            now.toISOString(),
          ).changes === 1
      );
    })();
    if (inserted) this.pendingSessions.add(entry.sessionId);
    return inserted;
  }

  /** The newest event id of the session, 0 for none. */
  eventMark(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT MAX(id) AS id FROM events WHERE session_id = ?`)
      .get(sessionId) as { id: number | null };
    return row.id ?? 0;
  }

  /** Pending rows due at or before `now`, earliest first. */
  due(now: Date, limit: number): Redecision[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM auto_continue_redecisions WHERE state = 'pending' AND due_at <= ?
          ORDER BY due_at, runtime_id LIMIT ?`,
        )
        .all(now.toISOString(), limit) as RedecisionRow[]
    ).map(toRedecision);
  }

  /** The earliest due time after `after` of a pending row, or null. */
  nextDue(after: Date): string | null {
    const row = this.db
      .prepare(
        `SELECT MIN(due_at) AS due FROM auto_continue_redecisions
        WHERE state = 'pending' AND due_at > ?`,
      )
      .get(after.toISOString()) as { due: string | null };
    return row.due;
  }

  /** Whether the session has a pending row: a set lookup, for every keystroke. */
  hasPending(sessionId: string): boolean {
    return this.pendingSessions.has(sessionId);
  }

  /** Cancels every pending row of the session. The rows cancelled. */
  cancelSession(sessionId: string, reason: string, now = new Date()): CancelledRedecision[] {
    const cancelled = this.db.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT runtime_id, limit_id FROM auto_continue_redecisions
          WHERE session_id = ? AND state = 'pending'`,
        )
        .all(sessionId) as Array<{ runtime_id: string; limit_id: string }>;
      const shown = rows.map((row) =>
        this.limitShown({ runtimeId: row.runtime_id, limitId: row.limit_id }),
      );
      this.db
        .prepare(
          `UPDATE auto_continue_redecisions SET state = 'cancelled', reason = ?, settled_at = ?
          WHERE session_id = ? AND state = 'pending'`,
        )
        .run(reason, now.toISOString(), sessionId);
      for (const row of rows) this.endHold(row.runtime_id);
      return rows.map((row, index) => ({
        runtimeId: row.runtime_id,
        limitId: row.limit_id,
        sessionId,
        shown: shown[index]!,
      }));
    })();
    this.refresh(sessionId);
    return cancelled;
  }

  /**
   * Cancels every pending row (Shut down, K26.16): sessions stay stopped after
   * a shut down, so no entry continues one at the next start.
   */
  cancelAll(reason: string, now = new Date()): CancelledRedecision[] {
    const sessions = this.db
      .prepare(`SELECT DISTINCT session_id FROM auto_continue_redecisions WHERE state = 'pending'`)
      .all() as Array<{ session_id: string }>;
    return sessions.flatMap((row) => this.cancelSession(row.session_id, reason, now));
  }

  /** Cancels every pending row of a profile's accounts (automatic continue turned off). */
  cancelProfile(profileId: string, reason: string, now = new Date()): CancelledRedecision[] {
    const sessions = this.db
      .prepare(
        `SELECT DISTINCT r.session_id FROM auto_continue_redecisions r
        JOIN accounts a ON a.id = r.account_id
        WHERE r.state = 'pending' AND a.profile_id = ?`,
      )
      .all(profileId) as Array<{ session_id: string }>;
    return sessions.flatMap((row) => this.cancelSession(row.session_id, reason, now));
  }

  /**
   * Whether the session still shows the row's limit, by the rule of its
   * `limit_reached_at` (`sessions.ts`): the chat's limit banner may then still
   * show the promise the row's notice made.
   */
  limitShown(key: RedecisionKey): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM runtime_limits l
        JOIN runtime_bindings rb ON rb.runtime_id = l.runtime_id
        JOIN terminal_placements tp ON tp.runtime_id = rb.runtime_id AND tp.session_id = l.session_id
        JOIN sessions s ON s.id = l.session_id
        WHERE l.runtime_id = ? AND l.limit_id = ? AND l.cleared_at IS NULL
          AND s.kind = 'agent' AND s.status != 'archived'
          AND rb.active_session_id = s.id AND rb.active_segment_id = l.segment_id
          AND rb.account_id = s.account_id AND ${limitOwnerCounts('rb')}
          AND NOT ${stopHidesLimit('rb.runtime_id')}`,
      )
      .get(key.runtimeId, key.limitId);
  }

  /**
   * Consumes the row for one way of acting, before any launch or input intent.
   * `check` runs first, in the same transaction, and may write what goes with
   * the consumption. False, with nothing written, when it returns false or the
   * row is no longer pending.
   */
  consume(
    key: RedecisionKey & { sessionId: string },
    action: 'source' | 'switch',
    now: Date,
    check: () => boolean = () => true,
  ): boolean {
    const consumed = this.db.transaction(() => {
      if (!check()) throw new Rollback();
      const changes = this.db
        .prepare(
          `UPDATE auto_continue_redecisions SET state = 'consumed', action = ?, settled_at = ?
          WHERE runtime_id = ? AND limit_id = ? AND state = 'pending'`,
        )
        .run(action, now.toISOString(), key.runtimeId, key.limitId).changes;
      if (changes !== 1) throw new Rollback();
    });
    let done: boolean;
    try {
      consumed();
      done = true;
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
      done = false;
    }
    this.refresh(key.sessionId);
    return done;
  }

  /**
   * Returns a row consumed at `consumedAt` for `action` to pending, when its
   * act ended as the daemon closed and left nothing for the next boot to
   * finish (account switching K26.30): the session carries no switch record
   * and no kept continue message. `check` runs last, in the same transaction,
   * and may write what goes back with it. False, with nothing written, when
   * it returns false or the row is not that consumption.
   */
  restore(
    key: RedecisionKey & { sessionId: string },
    action: 'source' | 'switch',
    consumedAt: Date,
    check: () => boolean,
  ): boolean {
    const restored = this.db.transaction(() => {
      const changes = this.db
        .prepare(
          `UPDATE auto_continue_redecisions SET state = 'pending', action = NULL, settled_at = NULL
          WHERE runtime_id = ? AND limit_id = ? AND session_id = ? AND state = 'consumed'
            AND action = ? AND settled_at = ?
            AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = ?
              AND s.continue_switch IS NULL AND s.continue_pending IS NULL)`,
        )
        .run(
          key.runtimeId,
          key.limitId,
          key.sessionId,
          action,
          consumedAt.toISOString(),
          key.sessionId,
        ).changes;
      if (changes !== 1 || !check()) throw new Rollback();
    });
    let done: boolean;
    try {
      restored();
      done = true;
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
      done = false;
    }
    this.refresh(key.sessionId);
    return done;
  }

  /** Settles a pending row without acting. False when it was not pending. */
  settle(
    key: RedecisionKey & { sessionId: string },
    state: 'cancelled' | 'refused',
    reason: string,
    now: Date,
  ): boolean {
    const changes = this.db.transaction(() => {
      const settled = this.db
        .prepare(
          `UPDATE auto_continue_redecisions SET state = ?, reason = ?, settled_at = ?
          WHERE runtime_id = ? AND limit_id = ? AND state = 'pending'`,
        )
        .run(state, reason, now.toISOString(), key.runtimeId, key.limitId).changes;
      if (settled === 1) this.endHold(key.runtimeId);
      return settled;
    })();
    this.refresh(key.sessionId);
    return changes === 1;
  }

  /**
   * A consumed entry whose act launched nothing (account switching K26.24):
   * the reboot mark its hold kept is cleared while its runtime is still the
   * session's selected owner, so the chat stays stopped for the owner's
   * Resume and no boot resumes it into the account at its limit. An act that
   * launched selected a new owner, and the old mark is left alone.
   */
  releaseHold(key: RedecisionKey & { sessionId: string }): void {
    this.db
      .prepare(
        `UPDATE runtime_bindings SET reboot_resume_boot_id = NULL
        WHERE runtime_id = ? AND state IN ('interrupted', 'exited')
          AND EXISTS (SELECT 1 FROM terminal_placements tp
            WHERE tp.session_id = ? AND tp.runtime_id = runtime_bindings.runtime_id)`,
      )
      .run(key.runtimeId, key.sessionId);
  }

  /**
   * A second decision that ends without a launch leaves its chat stopped for
   * the owner's Resume (K26.9): the reboot mark the hold kept is cleared, so
   * no later boot resumes the chat into the account at its limit. An owner
   * that survived carries no mark, and a live binding is never touched.
   */
  private endHold(runtimeId: string): void {
    this.db
      .prepare(
        `UPDATE runtime_bindings SET reboot_resume_boot_id = NULL
        WHERE runtime_id = ? AND state IN ('interrupted', 'exited')`,
      )
      .run(runtimeId);
  }

  /**
   * Whether the session is still stopped at that exact limit, as the first
   * decision left it: the limit open on the owner the placement selects, for
   * the same segment and account, the binding not stopped on request, the
   * first decision still the refusal, and no session event of the owner's
   * since. The session row's own fields (conversation, model, status) are
   * compared by the caller.
   */
  held(entry: Redecision): boolean {
    const passive = PASSIVE_EVENTS.map(() => '?').join(', ');
    return !!this.db
      .prepare(
        `SELECT 1 FROM auto_continue_redecisions r
        JOIN runtime_limits l ON l.runtime_id = r.runtime_id AND l.limit_id = r.limit_id
        JOIN runtime_bindings rb ON rb.runtime_id = l.runtime_id
        JOIN terminal_placements tp ON tp.runtime_id = rb.runtime_id AND tp.session_id = l.session_id
        JOIN sessions s ON s.id = l.session_id
        JOIN auto_continue_attempts a
          ON a.runtime_id = r.runtime_id AND a.limit_id = r.limit_id AND a.outcome = 'no_target'
        WHERE r.runtime_id = ? AND r.limit_id = ? AND r.state = 'pending'
          AND r.session_id = l.session_id AND r.segment_id = l.segment_id
          AND l.cleared_at IS NULL AND l.source != 'screen'
          AND s.kind = 'agent' AND s.status != 'archived'
          AND rb.active_session_id = s.id AND rb.active_segment_id = l.segment_id
          AND rb.account_id = s.account_id AND s.account_id = r.account_id
          AND ${limitOwnerCounts('rb')} AND ${interruptedByReboot('s', 'rb')}
          AND NOT ${stopHidesLimit('rb.runtime_id')}
          AND NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id
            AND e.id > r.event_mark AND e.type NOT IN (${passive})
            AND NOT (e.type = 'runtime_shell_exited'
              AND (${completedStop('rb.runtime_id')} OR rb.reboot_resume_boot_id IS NOT NULL)))`,
      )
      .get(entry.runtimeId, entry.limitId, ...PASSIVE_EVENTS);
  }

  /**
   * Whether a finished huddle run's cleanup is still stopping the row's chat
   * (A8). The second decision waits for the exit: it must never act on a
   * chat that is being stopped.
   */
  stopping(entry: RedecisionKey): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM runtime_bindings rb
        WHERE rb.runtime_id = ? AND rb.state IN ('prepared', 'running')
          AND ${completedStop('rb.runtime_id')}`,
      )
      .get(entry.runtimeId);
  }

  /** Whether a finished run's cleanup is stopping the session's selected owner (A8). */
  completedStop(sessionId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM terminal_placements tp
        WHERE tp.session_id = ? AND ${completedStop('tp.runtime_id')}`,
      )
      .get(sessionId);
  }

  /**
   * Whether the session's selected owner carries the reconciler's reboot mark:
   * its shells ended with the computer, not by the owner's hand (K26.13).
   */
  rebootEnded(sessionId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM terminal_placements tp
        JOIN runtime_bindings rb ON rb.runtime_id = tp.runtime_id
        WHERE tp.session_id = ? AND rb.reboot_resume_boot_id IS NOT NULL`,
      )
      .get(sessionId);
  }

  /** One row as stored, for tests and inspection. */
  get(key: RedecisionKey): RedecisionRow | null {
    return (
      (this.db
        .prepare(`SELECT * FROM auto_continue_redecisions WHERE runtime_id = ? AND limit_id = ?`)
        .get(key.runtimeId, key.limitId) as RedecisionRow | undefined) ?? null
    );
  }

  private refresh(sessionId: string): void {
    const pending = this.db
      .prepare(
        `SELECT 1 FROM auto_continue_redecisions WHERE session_id = ? AND state = 'pending' LIMIT 1`,
      )
      .get(sessionId);
    if (pending) this.pendingSessions.add(sessionId);
    else this.pendingSessions.delete(sessionId);
  }
}

/** Rolls back a consumption whose check failed or whose row was settled meanwhile. */
class Rollback extends Error {}

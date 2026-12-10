import type { RuntimeLimitSource } from '@puddle/shared';
import type { Db } from '../db.js';

export type AutoContinueOutcome =
  | 'disabled'
  | 'expired'
  | 'invalid_template'
  | 'guard_interval'
  | 'guard_daily'
  | 'blocked'
  | 'no_target'
  | 'switching'
  | 'switched'
  | 'failed';

/** Outcomes that called the migration, counted by the per-session guards. */
const ATTEMPTED: readonly AutoContinueOutcome[] = ['switching', 'switched', 'failed'];
/** Claims older than this no longer feed any guard and are pruned. */
const KEPT_MS = 2 * 24 * 60 * 60_000;
/** Rows `pending` returns at most, by default. */
export const PENDING_PAGE = 32;

/** An open limit the coordinator has not decided on yet. */
export interface PendingAutoContinue {
  runtimeId: string;
  limitId: string;
  sessionId: string;
  /** The account the owner runs on, from its binding. */
  accountId: number;
  source: RuntimeLimitSource;
  observedAt: string;
}

interface Row {
  runtime_id: string;
  limit_id: string;
  session_id: string;
  account_id: number;
  source: RuntimeLimitSource;
  observed_at: string;
}

/**
 * Which limits count, following the session projection of `limit_reached_at`
 * (P10): the open row of the owner the placement currently selects, for its
 * active segment and the session's own account, with the binding `prepared`,
 * `running` or `exited` and no stop request. A lost or failed owner keeps its
 * row open, so the binding decides, never `cleared_at` alone. A plain screen
 * match never drives a switch, so those rows are not listed at all.
 */
const ELIGIBLE = `
  FROM runtime_limits l
  JOIN runtime_bindings rb ON rb.runtime_id = l.runtime_id
  JOIN terminal_placements tp ON tp.runtime_id = rb.runtime_id AND tp.session_id = l.session_id
  JOIN sessions s ON s.id = l.session_id
  WHERE l.cleared_at IS NULL AND l.source != 'screen'
    AND s.kind = 'agent' AND s.status != 'archived'
    AND rb.active_session_id = s.id AND rb.active_segment_id = l.segment_id
    AND rb.account_id = s.account_id
    AND rb.state IN ('prepared', 'running', 'exited')
    AND NOT EXISTS (SELECT 1 FROM runtime_stop_requests q WHERE q.runtime_id = rb.runtime_id)
    AND NOT EXISTS (SELECT 1 FROM auto_continue_attempts a
      WHERE a.runtime_id = l.runtime_id AND a.limit_id = l.limit_id)`;

const COLUMNS = `l.runtime_id, l.limit_id, l.session_id, rb.account_id, l.source, l.observed_at`;

const toPending = (row: Row): PendingAutoContinue => ({
  runtimeId: row.runtime_id,
  limitId: row.limit_id,
  sessionId: row.session_id,
  accountId: row.account_id,
  source: row.source,
  observedAt: row.observed_at,
});

/** The durable claims of the auto-continue coordinator (migration 054). */
export class AutoContinueStore {
  constructor(private readonly db: Db) {}

  /** Undecided eligible limits after `after` (a runtime id), in runtime order. */
  pending(after = '', limit = PENDING_PAGE): PendingAutoContinue[] {
    return (
      this.db
        .prepare(`SELECT ${COLUMNS} ${ELIGIBLE} AND l.runtime_id > ? ORDER BY l.runtime_id LIMIT ?`)
        .all(after, limit) as Row[]
    ).map(toPending);
  }

  /** Whether this exact limit is still eligible and undecided. */
  isPending(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>): boolean {
    return !!this.db
      .prepare(`SELECT 1 ${ELIGIBLE} AND l.runtime_id = ? AND l.limit_id = ?`)
      .get(row.runtimeId, row.limitId);
  }

  /** Records the decision once. False when the limit was already decided. */
  claim(
    row: PendingAutoContinue,
    outcome: AutoContinueOutcome,
    targetAccountId: number | null = null,
    now = new Date(),
  ): boolean {
    return this.db.transaction(() => {
      this.db
        .prepare(`DELETE FROM auto_continue_attempts WHERE julianday(decided_at) < julianday(?)`)
        .run(new Date(now.getTime() - KEPT_MS).toISOString());
      return (
        this.db
          .prepare(
            `INSERT INTO auto_continue_attempts
            (runtime_id, limit_id, session_id, target_account_id, outcome, decided_at)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
          .run(
            row.runtimeId,
            row.limitId,
            row.sessionId,
            targetAccountId,
            outcome,
            now.toISOString(),
          ).changes === 1
      );
    })();
  }

  /** The final outcome of a claimed switch. */
  settle(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>, outcome: 'switched' | 'failed') {
    this.db
      .prepare(
        `UPDATE auto_continue_attempts SET outcome = ?
        WHERE runtime_id = ? AND limit_id = ? AND outcome = 'switching'`,
      )
      .run(outcome, row.runtimeId, row.limitId);
  }

  /**
   * A switch whose target could not start (K2): `failed`, whether or not the
   * migration had returned. Changes no other outcome.
   */
  fail(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>) {
    this.db
      .prepare(
        `UPDATE auto_continue_attempts SET outcome = 'failed'
        WHERE runtime_id = ? AND limit_id = ? AND outcome IN ('switching', 'switched')`,
      )
      .run(row.runtimeId, row.limitId);
  }

  /** Switches the coordinator attempted for the session at or after `since`. */
  attemptsSince(sessionId: string, since: Date): number {
    const placeholders = ATTEMPTED.map(() => '?').join(', ');
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM auto_continue_attempts
        WHERE session_id = ? AND outcome IN (${placeholders})
          AND julianday(decided_at) >= julianday(?)`,
      )
      .get(sessionId, ...ATTEMPTED, since.toISOString()) as { n: number };
    return row.n;
  }

  /**
   * The owner's open limit for the session, newest first, with the decision
   * recorded for it (null while undecided), for the limit notification
   * (`limit-alert.ts`). Screen matches are included: the caller never holds
   * their alert. The account comes from the owner's binding, since a migrated
   * session row names its new account.
   */
  openLimit(
    runtimeId: string,
    sessionId: string,
  ): {
    limitId: string;
    source: RuntimeLimitSource;
    observedAt: string;
    accountId: number;
    outcome: AutoContinueOutcome | null;
  } | null {
    const row = this.db
      .prepare(
        `SELECT l.limit_id, l.source, l.observed_at, rb.account_id, a.outcome
        FROM runtime_limits l
        JOIN runtime_bindings rb ON rb.runtime_id = l.runtime_id
        LEFT JOIN auto_continue_attempts a
          ON a.runtime_id = l.runtime_id AND a.limit_id = l.limit_id
        WHERE l.runtime_id = ? AND l.session_id = ? AND l.cleared_at IS NULL
          AND rb.account_id IS NOT NULL
        ORDER BY l.observed_at DESC LIMIT 1`,
      )
      .get(runtimeId, sessionId) as
      | {
          limit_id: string;
          source: RuntimeLimitSource;
          observed_at: string;
          account_id: number;
          outcome: AutoContinueOutcome | null;
        }
      | undefined;
    return row
      ? {
          limitId: row.limit_id,
          source: row.source,
          observedAt: row.observed_at,
          accountId: row.account_id,
          outcome: row.outcome,
        }
      : null;
  }

  /** The decision recorded for a limit, for tests and inspection. */
  outcome(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>): {
    outcome: AutoContinueOutcome;
    target_account_id: number | null;
  } | null {
    return (
      (this.db
        .prepare(
          `SELECT outcome, target_account_id FROM auto_continue_attempts
          WHERE runtime_id = ? AND limit_id = ?`,
        )
        .get(row.runtimeId, row.limitId) as
        { outcome: AutoContinueOutcome; target_account_id: number | null } | undefined) ?? null
    );
  }
}

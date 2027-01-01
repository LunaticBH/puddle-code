import type { RuntimeLimitSource } from '@puddle/shared';
import type { Db } from '../db.js';
import { limitOwnerCounts, spawnStopRequested } from './limit-stops.js';
import { peerStartedSql } from './peer-links.js';
import { RedecisionStore, type NewRedecision } from './auto-continue-redecisions.js';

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

/** Outcomes that called the migration, counted by the daily cap. */
const ATTEMPTED: readonly AutoContinueOutcome[] = ['switching', 'switched', 'failed'];
/**
 * A switch that ran, counted by the 30 minute guard (K13): one that switched,
 * or one in progress or failed after it got past its own refusals (`ran`). A
 * claim written before migration 058 has no `ran` and counts, as it did.
 */
const RAN = `(outcome = 'switched' OR (outcome IN ('switching', 'failed') AND (ran IS NULL OR ran = 1)))`;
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
  /** The limit's native segment, as `pending` lists it. */
  segmentId?: string;
  /**
   * A reboot took the owner (its binding carries the reconciler's reboot
   * mark, K26.10): its turn ended at the loss, and the limit's age runs to
   * `aliveAt`, not to now.
   */
  rebooted?: boolean;
  /**
   * The owner's last owner-stamped evidence of life for the limit's segment:
   * the later of the limit's own time and its attention's `created_at`.
   */
  aliveAt?: string;
}

interface Row {
  runtime_id: string;
  limit_id: string;
  session_id: string;
  account_id: number;
  source: RuntimeLimitSource;
  observed_at: string;
  segment_id: string;
  rebooted: number;
  attention_at: string | null;
}

/**
 * Which limits count, following the session projection of `limit_reached_at`
 * (P10): the open row of the owner the placement currently selects, for its
 * active segment and the session's own account, with the binding `prepared`,
 * `running` or `exited`, or `interrupted` with the reconciler's reboot mark
 * (K26.2), and no stop request. An owner lost or failed any other way keeps its
 * row open, so the binding decides, never `cleared_at` alone. A plain screen
 * match never drives a switch, so those rows are not listed at all. A huddle
 * spawn's cleanup stop counts from its own request, which comes before the
 * runtime's stop request (A8). A chat a peer started never counts while open
 * question 14 of the peer agents plan stands at its default (D16, X28): an
 * automatic move would interrupt its caller's ask with a message the caller
 * did not write, so the caller decides. Its limit is never decided, its
 * notification is not held and it holds no finished huddle runtime.
 */
const COUNTS = `
  FROM runtime_limits l
  JOIN runtime_bindings rb ON rb.runtime_id = l.runtime_id
  JOIN terminal_placements tp ON tp.runtime_id = rb.runtime_id AND tp.session_id = l.session_id
  JOIN sessions s ON s.id = l.session_id
  WHERE l.cleared_at IS NULL AND l.source != 'screen'
    AND s.kind = 'agent' AND s.status != 'archived'
    AND rb.active_session_id = s.id AND rb.active_segment_id = l.segment_id
    AND rb.account_id = s.account_id
    AND ${limitOwnerCounts('rb')}
    AND NOT EXISTS (SELECT 1 FROM runtime_stop_requests q WHERE q.runtime_id = rb.runtime_id)
    AND NOT ${spawnStopRequested('rb.runtime_id')}
    AND NOT ${peerStartedSql('s.id')}`;
/** The limits that count and are still undecided. */
const ELIGIBLE = `${COUNTS}
    AND NOT EXISTS (SELECT 1 FROM auto_continue_attempts a
      WHERE a.runtime_id = l.runtime_id AND a.limit_id = l.limit_id)`;

const COLUMNS = `l.runtime_id, l.limit_id, l.session_id, rb.account_id, l.source, l.observed_at,
  l.segment_id, rb.reboot_resume_boot_id IS NOT NULL AS rebooted,
  (SELECT json_extract(ra.attention, '$.created_at') FROM runtime_attention ra
    WHERE ra.runtime_id = l.runtime_id
      AND json_extract(ra.attention, '$.segment_id') = l.segment_id) AS attention_at`;

const toPending = (row: Row): PendingAutoContinue => ({
  runtimeId: row.runtime_id,
  limitId: row.limit_id,
  sessionId: row.session_id,
  accountId: row.account_id,
  source: row.source,
  observedAt: row.observed_at,
  segmentId: row.segment_id,
  ...(row.rebooted ? { rebooted: true, aliveAt: aliveAt(row) } : {}),
});

/** The later of the limit's time and the attention's, both stamped by the owner. */
function aliveAt(row: Row): string {
  const limit = Date.parse(row.observed_at);
  const attention = row.attention_at === null ? Number.NaN : Date.parse(row.attention_at);
  return Number.isFinite(attention) && attention > limit ? row.attention_at! : row.observed_at;
}

/** The durable claims of the auto-continue coordinator (migration 054). */
export class AutoContinueStore {
  /** The second decisions at a reset (migration 058, K13). */
  readonly redecisions: RedecisionStore;

  constructor(private readonly db: Db) {
    this.redecisions = new RedecisionStore(db);
  }

  /** Undecided eligible limits after `after` (a runtime id), in runtime order. */
  pending(after = '', limit = PENDING_PAGE): PendingAutoContinue[] {
    return (
      this.db
        .prepare(`SELECT ${COLUMNS} ${ELIGIBLE} AND l.runtime_id > ? ORDER BY l.runtime_id LIMIT ?`)
        .all(after, limit) as Row[]
    ).map(toPending);
  }

  /**
   * Whether a finished huddle run must leave this runtime live for automatic
   * continue (A8): an open limit that counts is still undecided, or its
   * switch is under way. A refusal for capacity with a pending second
   * decision does not hold: that decision relaunches the exited chat at the
   * reset. Any other decision left nothing to continue.
   */
  cleanupHold(runtimeId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 ${COUNTS} AND l.runtime_id = ?
        AND (
          NOT EXISTS (SELECT 1 FROM auto_continue_attempts a
            WHERE a.runtime_id = l.runtime_id AND a.limit_id = l.limit_id)
          OR EXISTS (SELECT 1 FROM auto_continue_attempts a
            WHERE a.runtime_id = l.runtime_id AND a.limit_id = l.limit_id
              AND a.outcome = 'switching'))`,
      )
      .get(runtimeId);
  }

  /**
   * Whether a limit whose owner a reboot took is still undecided (K26.1,
   * K26.10). A mark of `bootId`, the current boot, is not a reboot yet (K26.18).
   */
  rebootUndecided(bootId?: string | null): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 ${ELIGIBLE} AND rb.reboot_resume_boot_id IS NOT NULL
        AND rb.reboot_resume_boot_id IS NOT ? LIMIT 1`,
      )
      .get(bootId ?? null);
  }

  /** Whether this exact limit is still eligible and undecided. */
  isPending(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>): boolean {
    return !!this.db
      .prepare(`SELECT 1 ${ELIGIBLE} AND l.runtime_id = ? AND l.limit_id = ?`)
      .get(row.runtimeId, row.limitId);
  }

  /**
   * Records the decision once. False when the limit was already decided. A
   * switch is claimed as not yet run, until the migration marks it (`ran`).
   */
  claim(
    row: PendingAutoContinue,
    outcome: AutoContinueOutcome,
    targetAccountId: number | null = null,
    now = new Date(),
  ): boolean {
    return this.db.transaction(() => {
      // A refusal whose second decision is still pending is kept: it is what
      // that decision checks, and its limit must not read as undecided (K13).
      this.db
        .prepare(
          `DELETE FROM auto_continue_attempts AS a WHERE julianday(a.decided_at) < julianday(?)
          AND NOT EXISTS (SELECT 1 FROM auto_continue_redecisions r
            WHERE r.runtime_id = a.runtime_id AND r.limit_id = a.limit_id AND r.state = 'pending')`,
        )
        .run(new Date(now.getTime() - KEPT_MS).toISOString());
      return (
        this.db
          .prepare(
            `INSERT INTO auto_continue_attempts
            (runtime_id, limit_id, session_id, target_account_id, outcome, decided_at, ran)
            VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
          .run(
            row.runtimeId,
            row.limitId,
            row.sessionId,
            targetAccountId,
            outcome,
            now.toISOString(),
            outcome === 'switching' ? 0 : null,
          ).changes === 1
      );
    })();
  }

  /**
   * A refusal for capacity with its second decision (K13), in one transaction.
   * `claimed` is false when the limit was already decided, and `held` says
   * whether the second decision was stored (it may be refused by its bound).
   */
  claimHeld(
    row: PendingAutoContinue,
    entry: NewRedecision,
    now = new Date(),
  ): { claimed: boolean; held: boolean } {
    return this.db.transaction(() => {
      if (!this.claim(row, 'no_target', null, now)) return { claimed: false, held: false };
      return { claimed: true, held: this.redecisions.insert(entry, now) };
    })();
  }

  /**
   * The second decision's switch (K13): the refusal recorded for the limit
   * becomes the switch's claim, as not yet run. False when it is not that
   * refusal any more.
   */
  reclaim(
    row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>,
    targetAccountId: number,
    now = new Date(),
  ): boolean {
    return (
      this.db
        .prepare(
          `UPDATE auto_continue_attempts
          SET outcome = 'switching', target_account_id = ?, decided_at = ?, ran = 0
          WHERE runtime_id = ? AND limit_id = ? AND outcome = 'no_target'`,
        )
        .run(targetAccountId, now.toISOString(), row.runtimeId, row.limitId).changes === 1
    );
  }

  /**
   * Undoes `reclaim` for a second decision whose switch never ran and that
   * goes back to pending as the daemon closes (K26.30): the refusal returns
   * with the time it was first recorded, `decidedAt`. False when the claim is
   * not that switch, or it ran.
   */
  unreclaim(
    row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>,
    targetAccountId: number,
    reclaimedAt: Date,
    decidedAt: string,
  ): boolean {
    return (
      this.db
        .prepare(
          `UPDATE auto_continue_attempts
          SET outcome = 'no_target', target_account_id = NULL, decided_at = ?, ran = NULL
          WHERE runtime_id = ? AND limit_id = ? AND outcome IN ('switching', 'failed')
            AND target_account_id = ? AND decided_at = ? AND ran = 0`,
        )
        .run(decidedAt, row.runtimeId, row.limitId, targetAccountId, reclaimedAt.toISOString())
        .changes === 1
    );
  }

  /** The claimed switch got past its own refusals: it counts toward the 30 minute guard. */
  ran(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>): void {
    this.db
      .prepare(`UPDATE auto_continue_attempts SET ran = 1 WHERE runtime_id = ? AND limit_id = ?`)
      .run(row.runtimeId, row.limitId);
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

  /**
   * Every claim a restart cut off (account switching K26.7): at boot no
   * switch is in flight, so each `switching` row is settled once.
   */
  switchingClaims(): Array<{
    runtimeId: string;
    limitId: string;
    sessionId: string;
    targetAccountId: number | null;
  }> {
    return this.db
      .prepare(
        `SELECT runtime_id AS runtimeId, limit_id AS limitId, session_id AS sessionId,
          target_account_id AS targetAccountId
        FROM auto_continue_attempts WHERE outcome = 'switching' ORDER BY decided_at, runtime_id`,
      )
      .all() as Array<{
      runtimeId: string;
      limitId: string;
      sessionId: string;
      targetAccountId: number | null;
    }>;
  }

  /**
   * A cut-off switch that continues on its source (K26.7): `failed`, and it
   * no longer counts toward the 30 minute guard, since no target launched.
   */
  settleOnSource(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>): void {
    this.db
      .prepare(
        `UPDATE auto_continue_attempts SET outcome = 'failed', ran = 0
        WHERE runtime_id = ? AND limit_id = ? AND outcome = 'switching'`,
      )
      .run(row.runtimeId, row.limitId);
  }

  /**
   * A cut-off switch that stopped nothing (K26.7): its claim goes, so its limit
   * is decided again under the usual age rule. Only a `switching` row.
   */
  dropSwitching(row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>): void {
    this.db
      .prepare(
        `DELETE FROM auto_continue_attempts
        WHERE runtime_id = ? AND limit_id = ? AND outcome = 'switching'`,
      )
      .run(row.runtimeId, row.limitId);
  }

  /** Switches that ran for the session at or after `since`, for the 30 minute guard. */
  switchesSince(sessionId: string, since: Date): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM auto_continue_attempts
        WHERE session_id = ? AND ${RAN} AND julianday(decided_at) >= julianday(?)`,
      )
      .get(sessionId, since.toISOString()) as { n: number };
    return row.n;
  }

  /** Switches the coordinator attempted for the session at or after `since`, for the daily cap. */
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

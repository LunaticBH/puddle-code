import { runtimeLimitSchema, type RuntimeLimit, type RuntimeLimitSource } from '@puddle/shared';
import type { Db } from '../db.js';

export interface RuntimeLimitRow {
  runtimeId: string;
  limitId: string;
  sessionId: string;
  segmentId: string;
  source: RuntimeLimitSource;
  observedAt: string;
  clearedAt: string | null;
}

interface Row {
  runtime_id: string;
  limit_id: string;
  session_id: string;
  segment_id: string;
  source: RuntimeLimitSource;
  observed_at: string;
  cleared_at: string | null;
}

/** Cleared conditions kept per owner, beside the open one. */
const KEPT_CLEARED = 16;

const toRow = (row: Row): RuntimeLimitRow => ({
  runtimeId: row.runtime_id,
  limitId: row.limit_id,
  sessionId: row.session_id,
  segmentId: row.segment_id,
  source: row.source,
  observedAt: row.observed_at,
  clearedAt: row.cleared_at,
});

/**
 * Usage limits observed from runtime owners. The owner keeps one replaceable
 * condition, and each new condition id becomes a row here. A cleared row is
 * never reopened, so a stale observation cannot bring a condition back.
 */
export class RuntimeLimitStore {
  constructor(private readonly db: Db) {}

  /** Callers run this inside the reconciler's state transaction. */
  observe(runtimeId: string, sessionId: string, limit: RuntimeLimit | null): void {
    const current = limit === null ? null : runtimeLimitSchema.parse(limit);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE runtime_limits SET cleared_at = ?
          WHERE runtime_id = ? AND cleared_at IS NULL AND limit_id != ?`,
        )
        .run(now, runtimeId, current?.id ?? '');
      if (!current) return;
      const inserted = this.db
        .prepare(
          `INSERT INTO runtime_limits
          (runtime_id, limit_id, session_id, segment_id, source, observed_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        )
        .run(
          runtimeId,
          current.id,
          sessionId,
          current.segment_id,
          current.source,
          current.observed_at,
        );
      if (inserted.changes === 0) return;
      this.db
        .prepare(
          `DELETE FROM runtime_limits WHERE runtime_id = ? AND cleared_at IS NOT NULL
          AND rowid NOT IN (SELECT rowid FROM runtime_limits
            WHERE runtime_id = ? AND cleared_at IS NOT NULL ORDER BY rowid DESC LIMIT ?)`,
        )
        .run(runtimeId, runtimeId, KEPT_CLEARED);
    })();
  }

  /** The owner's open condition, if any. */
  current(runtimeId: string): RuntimeLimitRow | null {
    const row = this.db
      .prepare(`SELECT * FROM runtime_limits WHERE runtime_id = ? AND cleared_at IS NULL`)
      .get(runtimeId) as Row | undefined;
    return row ? toRow(row) : null;
  }

  /**
   * Accounts of the profile whose owners reported a limit at or after `since`,
   * open or cleared. The account comes from the owner's binding, since a
   * migrated session row names its new account.
   */
  accountsLimitedSince(profileId: string, since: string): Set<number> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT rb.account_id AS account_id FROM runtime_limits l
        JOIN runtime_bindings rb ON rb.runtime_id = l.runtime_id
        WHERE rb.profile_id = ? AND rb.account_id IS NOT NULL
          AND julianday(l.observed_at) >= julianday(?)`,
      )
      .all(profileId, since) as Array<{ account_id: number }>;
    return new Set(rows.map((row) => row.account_id));
  }

  /** Newest first, bounded by the cleared rows kept per owner. */
  history(runtimeId: string): RuntimeLimitRow[] {
    return (
      this.db
        .prepare(`SELECT * FROM runtime_limits WHERE runtime_id = ? ORDER BY rowid DESC`)
        .all(runtimeId) as Row[]
    ).map(toRow);
  }
}

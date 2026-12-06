import type { Db } from '../db.js';

export interface EventRow {
  id: number;
  session_id: string;
  type: string;
  payload: unknown;
  created_at: string;
}

function parsePayload(payload: string | null): unknown {
  if (payload === null) return null;
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return null;
  }
}

/** Lifecycle audit trail (SPEC §3): created|resumed|interrupted|exited|killed|archived|… */
export class EventStore {
  constructor(private readonly db: Db) {}

  record(sessionId: string, type: string, payload?: unknown): void {
    this.db
      .prepare(`INSERT INTO events (session_id, type, payload, created_at) VALUES (?, ?, ?, ?)`)
      .run(
        sessionId,
        type,
        payload === undefined ? null : JSON.stringify(payload),
        new Date().toISOString(),
      );
  }

  /** Claim one exact automatic lifecycle action before dispatch, without replay. */
  recordOnce(sessionId: string, type: string, payload: unknown): boolean {
    const value = JSON.stringify(payload);
    return (
      this.db
        .prepare(
          `INSERT INTO events (session_id, type, payload, created_at)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM events WHERE session_id = ? AND type = ? AND payload = ?
      )`,
        )
        .run(sessionId, type, value, new Date().toISOString(), sessionId, type, value).changes === 1
    );
  }

  /** The most rows `listTypes` returns, whatever limit it is given. */
  static readonly LIST_TYPES_MAX = 500;

  /**
   * A bounded read of one session's events of the given types, over the
   * `events(session_id)` index: `since` is inclusive and `until` exclusive
   * (ISO times, compared as text like `created_at`). The oldest `limit` rows
   * by default, the newest with `newest`, always returned oldest first. A
   * payload that does not parse comes back as null.
   */
  listTypes(
    sessionId: string,
    types: readonly string[],
    options: { since?: string; until?: string; limit: number; newest?: boolean },
  ): EventRow[] {
    const limit = Math.min(Math.max(Math.floor(options.limit), 0), EventStore.LIST_TYPES_MAX);
    const kinds = types.slice(0, 32);
    if (!limit || !kinds.length || !Number.isFinite(limit)) return [];
    const where = [`session_id = ?`, `type IN (${kinds.map(() => '?').join(', ')})`];
    const params: unknown[] = [sessionId, ...kinds];
    if (options.since !== undefined) {
      where.push(`created_at >= ?`);
      params.push(options.since);
    }
    if (options.until !== undefined) {
      where.push(`created_at < ?`);
      params.push(options.until);
    }
    const order = options.newest ? 'DESC' : 'ASC';
    const rows = this.db
      .prepare(
        `SELECT * FROM events WHERE ${where.join(' AND ')} ORDER BY created_at ${order}, id ${order} LIMIT ?`,
      )
      .all(...params, limit) as Array<Omit<EventRow, 'payload'> & { payload: string | null }>;
    if (options.newest) rows.reverse();
    return rows.map((r) => ({ ...r, payload: parsePayload(r.payload) }));
  }

  list(sessionId: string): EventRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE session_id = ? ORDER BY id`)
      .all(sessionId) as Array<Omit<EventRow, 'payload'> & { payload: string | null }>;
    return rows.map((r) => ({ ...r, payload: r.payload === null ? null : JSON.parse(r.payload) }));
  }
}

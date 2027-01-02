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

/** Told the session and type of each recorded event, never its payload. */
export type EventRecordListener = (sessionId: string, type: string) => void;

/** Lifecycle audit trail (SPEC §3): created|resumed|interrupted|exited|killed|archived|… */
export class EventStore {
  private readonly listeners = new Set<EventRecordListener>();

  constructor(private readonly db: Db) {}

  /**
   * Listen for recorded events (chat-mode C12: the live chat learns of a
   * switch, migration or resume). A listener runs synchronously after the
   * insert, possibly inside the caller's transaction, so one that acts on the
   * event should defer the work. A transaction that rolls back afterwards has
   * still told its listeners. A listener that throws is skipped.
   */
  onRecord(listener: EventRecordListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Runs `work` in one SQLite transaction, so an event and the records it
   * reports commit together: a reader on another connection sees all or none.
   */
  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  /** Records one event and returns its row id. */
  record(sessionId: string, type: string, payload?: unknown): number {
    const { lastInsertRowid } = this.db
      .prepare(`INSERT INTO events (session_id, type, payload, created_at) VALUES (?, ?, ?, ?)`)
      .run(
        sessionId,
        type,
        payload === undefined ? null : JSON.stringify(payload),
        new Date().toISOString(),
      );
    this.recorded(sessionId, type);
    return Number(lastInsertRowid);
  }

  /** Claim one exact automatic lifecycle action before dispatch, without replay. */
  recordOnce(sessionId: string, type: string, payload: unknown): boolean {
    const value = JSON.stringify(payload);
    const inserted =
      this.db
        .prepare(
          `INSERT INTO events (session_id, type, payload, created_at)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM events WHERE session_id = ? AND type = ? AND payload = ?
      )`,
        )
        .run(sessionId, type, value, new Date().toISOString(), sessionId, type, value).changes ===
      1;
    if (inserted) this.recorded(sessionId, type);
    return inserted;
  }

  private recorded(sessionId: string, type: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(sessionId, type);
      } catch (error) {
        // A listener never changes what was recorded. Only the name is logged.
        console.warn(`event listener failed (${error instanceof Error ? error.name : 'unknown'})`);
      }
    }
  }

  /** The most rows `listTypes` returns, whatever limit it is given. */
  static readonly LIST_TYPES_MAX = 500;

  /**
   * A bounded read of one session's events of the given types, over the
   * `events(session_id)` index: `since` is inclusive and `until` exclusive
   * (ISO times, compared as text like `created_at`). The oldest `limit` rows
   * by default, the newest with `newest`, always returned oldest first. A
   * payload that does not parse comes back as null.
   *
   * `withdrawn` leaves out rows of type `type` whose id a later row of type
   * `by` names in its payload field `field` (an account switch marker taken
   * back, fork 77), before the limit applies, so a page still holds `limit`
   * shown rows when there are that many.
   */
  listTypes(
    sessionId: string,
    types: readonly string[],
    options: {
      since?: string;
      until?: string;
      limit: number;
      newest?: boolean;
      withdrawn?: { type: string; by: string; field: string };
    },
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
    if (options.withdrawn !== undefined && /^[a-z_]+$/.test(options.withdrawn.field)) {
      // Only integer ids: a NULL in the list would make IN unknown, which drops every row.
      const path = `$.${options.withdrawn.field}`;
      where.push(
        `NOT (type = ? AND id IN (SELECT json_extract(payload, ?) FROM events
        WHERE session_id = ? AND type = ? AND json_valid(payload)
        AND json_type(payload, ?) = 'integer'))`,
      );
      params.push(options.withdrawn.type, path, sessionId, options.withdrawn.by, path);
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

  /**
   * Which of `ids` a row of type `by` of the same session names by an integer
   * in its payload field `field` (a failed switch naming its account switch
   * marker, K4). At most `LIST_TYPES_MAX` ids are looked up, over the
   * `events(session_id)` index.
   */
  namedBy(sessionId: string, by: string, field: string, ids: readonly number[]): Set<number> {
    const wanted = ids.filter((id) => Number.isSafeInteger(id)).slice(0, EventStore.LIST_TYPES_MAX);
    if (!wanted.length || !/^[a-z_]+$/.test(field)) return new Set();
    const path = `$.${field}`;
    const rows = this.db
      .prepare(
        `SELECT DISTINCT json_extract(payload, ?) AS named FROM events
        WHERE session_id = ? AND type = ? AND json_valid(payload)
        AND json_type(payload, ?) = 'integer'
        AND json_extract(payload, ?) IN (${wanted.map(() => '?').join(', ')})`,
      )
      .all(path, sessionId, by, path, path, ...wanted) as Array<{ named: number }>;
    return new Set(rows.map((row) => row.named));
  }

  list(sessionId: string): EventRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE session_id = ? ORDER BY id`)
      .all(sessionId) as Array<Omit<EventRow, 'payload'> & { payload: string | null }>;
    return rows.map((r) => ({ ...r, payload: r.payload === null ? null : JSON.parse(r.payload) }));
  }
}

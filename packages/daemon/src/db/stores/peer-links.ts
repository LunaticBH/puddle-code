import type { Db } from '../db.js';

/**
 * Provenance of peer chats (SPEC §3, "peer_links"; peer agents X8). A row
 * says who started or continued a chat, at what depth and under which root.
 * A chat with no row is its own root at depth 0. Child and move rows are
 * written only inside the session insert transaction
 * (`peers/creation-caller.ts`). Adopted rows (X31) are written for a chat
 * that already exists. The schema refuses any change to a row's root, depth,
 * kind, profile or time.
 */
export type PeerLinkKind = 'child' | 'move' | 'adopted';
export type PeerPattern = 'consult' | 'delegate' | 'review' | 'move' | 'adopted';
export type PeerChildPattern = Extract<PeerPattern, 'consult' | 'delegate' | 'review'>;
export type PeerAccess = 'read' | 'write';
export type PeerLifetime = 'caller' | 'independent' | 'one_shot';

export interface PeerLink {
  session_id: string;
  profile_id: string;
  /** Null only for a continuation of a root, which has no caller. */
  caller_session_id: string | null;
  root_session_id: string;
  depth: number;
  kind: PeerLinkKind;
  pattern: PeerPattern;
  access: PeerAccess;
  lifetime: PeerLifetime;
  request_id: string | null;
  intent_digest: string | null;
  created_at: string;
  stop_requested_at: string | null;
  stop_attempted: boolean;
  owner_took_over_at: string | null;
  report: string | null;
  report_at: string | null;
}

export interface PeerPosition {
  root_session_id: string;
  depth: number;
}

interface Common {
  session_id: string;
  profile_id: string;
  access: PeerAccess;
  lifetime: PeerLifetime;
  intent_digest: string | null;
  created_at: Date;
}

/**
 * `child` and `adopted` sit one level below `caller_session_id`, under its
 * root, and keep the request id that caller sent. `move` takes the source's
 * caller, depth and root, so a continuation is never a new root and a move
 * never resets a budget (roadmap 3.5). A move row keeps no request id: the
 * inherited caller did not send the move, so its id would share that caller's
 * key space with the caller's own starts. `peer_moves` (X16) keeps the
 * requester and request id of a move.
 */
export type NewPeerLink =
  | (Common & {
      kind: 'child';
      caller_session_id: string;
      pattern: PeerChildPattern;
      request_id: string | null;
    })
  | (Common & { kind: 'adopted'; caller_session_id: string; request_id: string | null })
  | (Common & { kind: 'move'; source_session_id: string });

/**
 * SQL that holds when the chat `sessionColumn` names was started by a peer:
 * a child, or a continuation of a chat that has a caller. The owner's own
 * root chat handed over (a move row with no caller) and a chat the owner
 * started that a caller adopted are not. `RuntimeStore.automatedLaunch`
 * (roadmap 3.18, open question 9) and automatic continue (X28, open
 * question 14) read the same rule. `sessionColumn` is a column or `?`, never
 * outside input. One primary key lookup.
 */
export function peerStartedSql(sessionColumn: string): string {
  return `EXISTS (SELECT 1 FROM peer_links WHERE session_id = ${sessionColumn}
    AND (kind = 'child' OR (kind = 'move' AND caller_session_id IS NOT NULL)))`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A continue that counts against its root (peer agents X16). It keeps its
 * placement and writes no `peer_links` row, so its `peer_moves` row counts
 * in the tree's daily starts and moves, unless it was cancelled or dropped.
 */
const COUNTED_CONTINUE = "kind = 'continue' AND status NOT IN ('cancelled', 'dropped')";

/** The session states a live peer chat is in, as SQL. */
const LIVE = "('starting', 'running', 'waiting_input')";

type Row = Omit<PeerLink, 'stop_attempted'> & { stop_attempted: number };

export class PeerLinkStore {
  constructor(private readonly db: Db) {}

  get(sessionId: string): PeerLink | null {
    const row = this.db.prepare('SELECT * FROM peer_links WHERE session_id = ?').get(sessionId) as
      Row | undefined;
    return row ? { ...row, stop_attempted: row.stop_attempted === 1 } : null;
  }

  /** The root and depth of an existing chat. No row: its own root at depth 0. Unknown chat: null. */
  position(sessionId: string): PeerPosition | null {
    const row = this.db
      .prepare('SELECT root_session_id, depth FROM peer_links WHERE session_id = ?')
      .get(sessionId) as PeerPosition | undefined;
    if (row) return row;
    return this.profileOf(sessionId) === null ? null : { root_session_id: sessionId, depth: 0 };
  }

  /** The child or adopted row a caller's request created, for request id deduplication. */
  byRequest(callerSessionId: string, requestId: string): PeerLink | null {
    const row = this.db
      .prepare('SELECT session_id FROM peer_links WHERE caller_session_id = ? AND request_id = ?')
      .get(callerSessionId, requestId) as { session_id: string } | undefined;
    return row ? this.get(row.session_id) : null;
  }

  /**
   * Chats started or continued in the tree of `rootSessionId` in the 24 hours
   * before `now`. A row stamped after `now` (a clock set back) still counts.
   * A continue counts through its `peer_moves` row (X16).
   */
  startsInLastDay(rootSessionId: string, now: Date): number {
    return this.countSince(rootSessionId, now, "('child', 'move')");
  }

  /**
   * The oldest start or continuation of the tree of `rootSessionId` in the 24
   * hours before `now`, or null: when the daily window frees its first place.
   */
  oldestStartInLastDay(rootSessionId: string, now: Date): string | null {
    const since = new Date(now.getTime() - DAY_MS).toISOString();
    const row = this.db
      .prepare(
        `SELECT MIN(oldest) AS oldest FROM (
          SELECT MIN(created_at) AS oldest FROM peer_links
          WHERE root_session_id = ? AND created_at > ? AND kind IN ('child', 'move')
          UNION ALL SELECT MIN(created_at) AS oldest FROM peer_moves
          WHERE root_session_id = ? AND created_at > ? AND ${COUNTED_CONTINUE})`,
      )
      .get(rootSessionId, since, rootSessionId, since) as { oldest: string | null };
    return row.oldest;
  }

  /**
   * The children `callerSessionId` started after `since`, and the oldest of
   * them: what `maxStartsPer10Min` counts (peer agents X12). Read from the
   * stored rows, so it needs no timer and survives a restart.
   */
  startsByCallerSince(
    callerSessionId: string,
    since: Date,
  ): { count: number; oldest: string | null } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM peer_links
        WHERE caller_session_id = ? AND kind = 'child' AND created_at > ?`,
      )
      .get(callerSessionId, since.toISOString()) as { n: number; oldest: string | null };
    return { count: row.n, oldest: row.oldest };
  }

  /**
   * Live chats of `profileId` with write access in the folder of `sessionId`,
   * any row kind: at most one is allowed (roadmap 3.17, `worktree_writer_busy`).
   * The folder is the canonical worktree path, so a link to a folder counts as
   * the folder. Another profile's chats are never counted (3.3, profile scope).
   */
  liveWritersBeside(sessionId: string, profileId: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM peer_links l JOIN sessions s ON s.id = l.session_id
          WHERE l.access = 'write' AND l.profile_id = ? AND s.status IN ${LIVE}
            AND s.canonical_worktree_path =
              (SELECT canonical_worktree_path FROM sessions WHERE id = ?)`,
        )
        .get(profileId, sessionId) as { n: number }
    ).n;
  }

  /** Continuations in the tree of `rootSessionId` in the 24 hours before `now`. */
  movesInLastDay(rootSessionId: string, now: Date): number {
    return this.countSince(rootSessionId, now, "('move')");
  }

  /**
   * The live chats `callerSessionId` started, continued or adopted in
   * `profileId`: what `maxChildren` counts (roadmap 3.6). Live is starting,
   * running or waiting for input.
   */
  liveChildren(callerSessionId: string, profileId: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM peer_links l JOIN sessions s ON s.id = l.session_id
          WHERE l.caller_session_id = ? AND l.profile_id = ? AND s.status IN ${LIVE}`,
        )
        .get(callerSessionId, profileId) as { n: number }
    ).n;
  }

  /** The live peer chats of `profileId`, any row kind: what `maxLive` counts (roadmap 3.6). */
  liveInProfile(profileId: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM peer_links l JOIN sessions s ON s.id = l.session_id
          WHERE l.profile_id = ? AND s.status IN ${LIVE}`,
        )
        .get(profileId) as { n: number }
    ).n;
  }

  /**
   * The chats `callerSessionId` started, continued or adopted in `profileId`,
   * newest first: those not archived, and archived ones changed after `since`.
   * At most `limit`, with `more` when another one exists (peer agents X11).
   */
  children(
    callerSessionId: string,
    profileId: string,
    since: Date,
    limit: number,
  ): { rows: PeerLink[]; more: boolean } {
    const rows = this.db
      .prepare(
        `SELECT l.* FROM peer_links l JOIN sessions s ON s.id = l.session_id
        WHERE l.caller_session_id = ? AND l.profile_id = ?
          AND (s.status != 'archived' OR s.updated_at > ?)
        ORDER BY l.created_at DESC, l.session_id DESC LIMIT ?`,
      )
      .all(callerSessionId, profileId, since.toISOString(), limit + 1) as Row[];
    return {
      rows: rows
        .slice(0, limit)
        .map((row) => ({ ...row, stop_attempted: row.stop_attempted === 1 })),
      more: rows.length > limit,
    };
  }

  /**
   * Every row of the tree of `rootSessionId` in `profileId`, oldest first, at
   * most `limit` (peer agents X14). `peers/subtree.ts` walks it from a chat
   * down through `caller_session_id`.
   */
  inTree(rootSessionId: string, profileId: string, limit: number): PeerLink[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM peer_links WHERE root_session_id = ? AND profile_id = ?
        ORDER BY depth, created_at, session_id LIMIT ?`,
      )
      .all(rootSessionId, profileId, limit) as Row[];
    return rows.map((row) => ({ ...row, stop_attempted: row.stop_attempted === 1 }));
  }

  /**
   * Records a peer stop of `sessionId` before it is sent (peer agents X14):
   * the first request time stays, and the attempt is marked. The position
   * columns are not touched. No row (a root): nothing to record.
   */
  markStop(sessionId: string, at: Date): void {
    this.db
      .prepare(
        `UPDATE peer_links SET stop_requested_at = COALESCE(stop_requested_at, ?),
        stop_attempted = 1 WHERE session_id = ?`,
      )
      .run(at.toISOString(), sessionId);
  }

  /**
   * Records that the owner took `sessionId` over (peer agents X17). Only a row
   * with a caller and no takeover yet changes, so the first time stays.
   * Returns whether this call set it.
   */
  markTakenOver(sessionId: string, at: Date): boolean {
    return (
      this.db
        .prepare(
          `UPDATE peer_links SET owner_took_over_at = ?
          WHERE session_id = ? AND caller_session_id IS NOT NULL AND owner_took_over_at IS NULL`,
        )
        .run(at.toISOString(), sessionId).changes === 1
    );
  }

  /** The owner handed `sessionId` back (X17). Returns whether a takeover was cleared. */
  clearTakenOver(sessionId: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE peer_links SET owner_took_over_at = NULL
          WHERE session_id = ? AND owner_took_over_at IS NOT NULL`,
        )
        .run(sessionId).changes === 1
    );
  }

  /**
   * Keeps a chat's last report for its caller (peer agents X15), replacing the
   * one before. The position columns are not touched. Returns whether a row
   * was there to take it.
   */
  setReport(sessionId: string, report: string, at: Date): boolean {
    return (
      this.db
        .prepare('UPDATE peer_links SET report = ?, report_at = ? WHERE session_id = ?')
        .run(report, at.toISOString(), sessionId).changes === 1
    );
  }

  /**
   * Writes one row. Call it inside the session insert transaction for a child
   * or a move, and in the adopt route's transaction for an adopted chat. Throws,
   * writing nothing, when the chat, its caller or its source is unknown or in
   * another profile, or the caller already used `request_id`.
   */
  insert(input: NewPeerLink): PeerLink {
    if (this.profileOf(input.session_id) !== input.profile_id)
      throw new Error('Peer chat is not in the profile of its provenance');
    let caller: string | null;
    let position: PeerPosition;
    let pattern: PeerPattern;
    let requestId: string | null = null;
    if (input.kind === 'move') {
      if (input.source_session_id === input.session_id)
        throw new Error('A continuation cannot continue itself');
      if (this.profileOf(input.source_session_id) !== input.profile_id)
        throw new Error('Peer continuation source is unknown or in another profile');
      const source = this.get(input.source_session_id);
      caller = source?.caller_session_id ?? null;
      position = source
        ? { root_session_id: source.root_session_id, depth: source.depth }
        : { root_session_id: input.source_session_id, depth: 0 };
      pattern = 'move';
    } else {
      if (input.caller_session_id === input.session_id)
        throw new Error('A chat cannot be its own caller');
      if (this.profileOf(input.caller_session_id) !== input.profile_id)
        throw new Error('Peer caller is unknown or in another profile');
      const above = this.position(input.caller_session_id)!;
      caller = input.caller_session_id;
      position = { root_session_id: above.root_session_id, depth: above.depth + 1 };
      pattern = input.kind === 'adopted' ? 'adopted' : input.pattern;
      requestId = input.request_id;
    }
    if (
      caller !== null &&
      requestId !== null &&
      this.db
        .prepare('SELECT 1 FROM peer_links WHERE caller_session_id = ? AND request_id = ?')
        .get(caller, requestId)
    )
      throw new Error('Peer request id already used by this caller');
    this.db
      .prepare(
        `INSERT INTO peer_links (session_id, profile_id, caller_session_id, root_session_id,
        depth, kind, pattern, access, lifetime, request_id, intent_digest, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.session_id,
        input.profile_id,
        caller,
        position.root_session_id,
        position.depth,
        input.kind,
        pattern,
        input.access,
        input.lifetime,
        requestId,
        input.intent_digest,
        input.created_at.toISOString(),
      );
    return this.get(input.session_id)!;
  }

  private countSince(rootSessionId: string, now: Date, kinds: string): number {
    const since = new Date(now.getTime() - DAY_MS).toISOString();
    return (
      this.db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM peer_links
            WHERE root_session_id = ? AND created_at > ? AND kind IN ${kinds})
          + (SELECT COUNT(*) FROM peer_moves
            WHERE root_session_id = ? AND created_at > ? AND ${COUNTED_CONTINUE}) AS n`,
        )
        .get(rootSessionId, since, rootSessionId, since) as { n: number }
    ).n;
  }

  /** The profile of a chat, through its project, or null for an unknown chat. */
  profileOf(sessionId: string): string | null {
    const row = this.db
      .prepare(
        'SELECT p.profile_id FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?',
      )
      .get(sessionId) as { profile_id: string } | undefined;
    return row?.profile_id ?? null;
  }
}

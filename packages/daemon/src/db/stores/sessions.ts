import type Database from 'better-sqlite3';
import { realpathSync } from 'node:fs';
import {
  agentEffortSchema,
  agentModelSchema,
  type AgentEffort,
  type AgentModel,
  type RuntimeLimitSource,
  type Session,
  type SessionPeer,
  type SessionStatus,
} from '@puddle/shared';
import { ApiError } from '../../http/errors.js';
import type { Db } from '../db.js';
import { limitOwnerCounts, stopHidesLimit } from './limit-stops.js';
import { conversationRunsPage, type ConversationRunPage } from './conversation-runs.js';
import { ProgrammeSpawnStore } from './programme-spawns.js';
import type { ProgrammeOperation } from '../../puddlang/runtime-turn-store.js';
import type { SessionCreationCaller } from '../../sessions/creation/caller.js';

interface Row {
  id: string;
  project_id: string;
  account_id: number | null;
  conversation_id: number | null;
  placement_alias_of: string | null;
  worktree_path: string;
  canonical_worktree_path: string;
  base_branch: string;
  branch: string;
  separate_branch: number;
  kind: Session['kind'];
  huddle_id: string | null;
  agent_type: string | null;
  agent_mode: NonNullable<Session['agent_mode']>;
  title: string | null;
  osc_title: string | null;
  status: SessionStatus;
  skip_permissions: number;
  created_at: string;
  updated_at: string;
  last_activity_at: string | null;
  last_prompt_at: string | null;
  session_env: string;
  cwd: string | null;
  branch_owned: number;
  native_sync: Session['native_sync'] | null;
  history_pending: number;
  /** A failed switch's kept continue message (migration 057). Never on the wire. */
  continue_pending: string | null;
  continue_switch: string | null;
  /** 1 while nobody has taken over a chat a huddle spawned (migration 059). Never on the wire. */
  unattended: number;
  agent_model: string | null;
  agent_effort: string | null;
  /** The chat's own peer switch (migration 062): null follows the profile, else 0 or 1. */
  peer_control: number | null;
  joined_conversation_id: number | null;
  joined_agent_session_ref: string | null;
  joined_agent_title: string | null;
  joined_native_last_prompt_at: string | null;
  joined_parent_conversation_id: number | null;
  joined_conversation_missing: number | null;
  joined_limit_reached_at: string | null;
  /** The chat's `peer_links` row (peer agents X12): every field null when it has none. */
  joined_peer_root: string | null;
  joined_peer_caller: string | null;
  joined_peer_depth: number | null;
  joined_peer_pattern: SessionPeer['pattern'] | null;
  joined_peer_access: SessionPeer['access'] | null;
  joined_peer_lifetime: SessionPeer['lifetime'] | null;
  joined_peer_took_over: string | null;
}

export interface NewSessionRow {
  huddle_id?: string;
  agent_mode?: Session['agent_mode'];
  id: string;
  project_id: string;
  /** Null for terminal sessions (SPEC §4). */
  account_id: number | null;
  worktree_path: string;
  base_branch: string;
  branch: string;
  separate_branch: boolean;
  kind: Session['kind'];
  /** Null for terminal sessions (SPEC §4). */
  agent_type: string | null;
  title: string | null;
  skip_permissions: boolean;
  /** Worktree-relative start directory for a terminal's shell; null = the root. */
  cwd?: string | null;
  /** Catalogue-created placements start exited rather than spawning. */
  status?: SessionStatus;
  conversation_id?: number | null;
  branch_owned?: boolean;
  native_sync?: NonNullable<Session['native_sync']> | null;
  /** Validated by the caller against the shared schemas (chat mode C28). */
  agent_model?: AgentModel | null;
  agent_effort?: AgentEffort | null;
  /** A chat a huddle spawned, with nobody present (artifacts and schedules A7). */
  unattended?: boolean;
}

function toSession(r: Row): Session {
  // session_env may hold secrets — it must never reach the sessions API (SPEC §4).
  const {
    session_env,
    canonical_worktree_path: _canonicalWorktreePath,
    placement_alias_of: _placementAliasOf,
    conversation_id: _directConversationId,
    branch_owned,
    native_sync,
    history_pending: _historyPending,
    continue_pending: _continuePending,
    continue_switch: _continueSwitch,
    unattended: _unattended,
    joined_conversation_id,
    joined_agent_session_ref,
    joined_agent_title,
    joined_native_last_prompt_at,
    last_prompt_at,
    joined_parent_conversation_id,
    joined_conversation_missing,
    joined_limit_reached_at,
    joined_peer_root,
    joined_peer_caller,
    joined_peer_depth,
    joined_peer_pattern,
    joined_peer_access,
    joined_peer_lifetime,
    joined_peer_took_over,
    huddle_id,
    agent_mode,
    agent_model,
    agent_effort,
    peer_control,
    ...rest
  } = r;
  // A stored value this build cannot read is left out, so it is never passed on.
  const model = agent_model === null ? null : agentModelSchema.safeParse(agent_model).data;
  const effort = agent_effort === null ? null : agentEffortSchema.safeParse(agent_effort).data;
  return {
    ...rest,
    ...(model ? { agent_model: model } : {}),
    ...(effort ? { agent_effort: effort } : {}),
    // Absent while it follows the profile (peer agents X7).
    ...(peer_control === null ? {} : { peer_control: peer_control === 1 }),
    // Absent for a chat no peer started, continued or adopted (peer agents X12).
    ...(joined_peer_root === null
      ? {}
      : {
          peer: {
            caller_session_id: joined_peer_caller,
            root_session_id: joined_peer_root,
            depth: joined_peer_depth ?? 0,
            pattern: joined_peer_pattern ?? 'adopted',
            access: joined_peer_access ?? 'read',
            lifetime: joined_peer_lifetime ?? 'caller',
            owner_took_over: joined_peer_took_over !== null,
          },
        }),
    ...(huddle_id === null ? {} : { huddle_id }),
    ...(r.kind === 'huddle' ? {} : { agent_mode }),
    agent_session_ref: joined_agent_session_ref,
    agent_title: joined_agent_title,
    last_prompt_at: last_prompt_at ?? joined_native_last_prompt_at,
    conversation_id: joined_conversation_id,
    parent_conversation_id: joined_parent_conversation_id,
    ...(joined_conversation_missing === 1 ? { conversation_missing: true } : {}),
    ...(joined_limit_reached_at !== null ? { limit_reached_at: joined_limit_reached_at } : {}),
    branch_owner: branch_owned === 1,
    ...(native_sync !== null ? { native_sync } : {}),
    skip_permissions: r.skip_permissions === 1,
    separate_branch: r.separate_branch === 1,
  };
}

/**
 * The usage limit a session shows (SPEC §5, "Limit detection"): the open
 * `runtime_limits` row of the owner currently selected for the placement, for
 * its active segment and the session's own account. A row stays open when its
 * owner was lost or never persisted a final state, even after a deliberate stop,
 * so interrupted and failed owners and owners with a stop request never count.
 */
const openLimit = (column: string) => `
  (SELECT ${column} FROM terminal_placements tp
    JOIN runtime_bindings rb ON rb.runtime_id = tp.runtime_id
    JOIN runtime_limits l ON l.runtime_id = rb.runtime_id AND l.cleared_at IS NULL
    WHERE tp.session_id = s.id AND s.kind = 'agent' AND s.status != 'archived'
      AND l.session_id = s.id AND rb.active_session_id = s.id
      AND rb.active_segment_id = l.segment_id AND rb.account_id = s.account_id
      AND ${limitOwnerCounts('rb')}
      AND NOT ${stopHidesLimit('rb.runtime_id')}
    LIMIT 1)`;
const LIMIT_REACHED_AT = openLimit('l.observed_at');

const SESSION_SELECT = `
  SELECT s.*,
    c.id AS joined_conversation_id,
    c.agent_session_ref AS joined_agent_session_ref,
    c.native_title AS joined_agent_title,
    c.native_last_prompt_at AS joined_native_last_prompt_at,
    c.parent_conversation_id AS joined_parent_conversation_id,
    c.missing AS joined_conversation_missing,
    ${LIMIT_REACHED_AT} AS joined_limit_reached_at,
    pl.root_session_id AS joined_peer_root,
    pl.caller_session_id AS joined_peer_caller,
    pl.depth AS joined_peer_depth,
    pl.pattern AS joined_peer_pattern,
    pl.access AS joined_peer_access,
    pl.lifetime AS joined_peer_lifetime,
    pl.owner_took_over_at AS joined_peer_took_over
  FROM sessions s
  LEFT JOIN sessions canonical ON canonical.id = s.placement_alias_of
  LEFT JOIN agent_conversations c ON c.id = COALESCE(s.conversation_id, canonical.conversation_id)
  LEFT JOIN peer_links pl ON pl.session_id = s.id
`;

const ACTIVE = `('starting', 'running', 'waiting_input', 'exited', 'interrupted')`;

export class SessionStore {
  /** A chat's own peer switch changed (peer agents X10): its peer grant rotates at once. */
  onPeerControlChanged?: (sessionId: string) => void;
  constructor(private readonly db: Db) {}

  create(
    row: NewSessionRow,
    programme?: ProgrammeOperation,
    creation?: SessionCreationCaller,
  ): Session {
    if (programme && creation) throw new Error('Choose one session creation caller');
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO sessions (id, project_id, account_id, conversation_id,
           worktree_path, canonical_worktree_path, base_branch, branch,
           separate_branch, branch_owned, kind, agent_type, title, status,
           native_sync, skip_permissions, created_at, updated_at, cwd, agent_mode, huddle_id,
           agent_model, agent_effort, unattended)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          row.project_id,
          row.account_id,
          row.conversation_id ?? null,
          row.worktree_path,
          this.canonicalPath(row.worktree_path),
          row.base_branch,
          row.branch,
          row.separate_branch ? 1 : 0,
          row.branch_owned ? 1 : 0,
          row.kind,
          row.agent_type,
          row.title,
          row.status ?? 'starting',
          row.native_sync ?? (row.kind === 'agent' ? 'pending' : null),
          row.skip_permissions ? 1 : 0,
          now,
          now,
          row.cwd ?? null,
          row.agent_mode ?? 'interactive',
          row.huddle_id ?? null,
          row.agent_model ?? null,
          row.agent_effort ?? null,
          row.unattended ? 1 : 0,
        );
      if (programme) new ProgrammeSpawnStore(this.db).record(programme, row.id);
      creation?.record(row.id);
      return this.get(row.id);
    })();
  }

  get(id: string): Session {
    const row = this.db.prepare(`${SESSION_SELECT} WHERE s.id = ?`).get(id) as Row | undefined;
    if (!row) throw ApiError.notFound('session', id);
    return toSession(row);
  }

  /**
   * Where the limit `limit_reached_at` shows came from, or null when the
   * session shows none. The same row as the projection, so `screen` here is
   * the plain screen match automatic continue never acts on.
   */
  limitSource(id: string): RuntimeLimitSource | null {
    const row = this.db
      .prepare(`SELECT ${openLimit('l.source')} AS source FROM sessions s WHERE s.id = ?`)
      .get(id) as { source: RuntimeLimitSource | null } | undefined;
    return row?.source ?? null;
  }

  /** Private launch bookkeeping, never a change to runtime or worktree ownership. */
  deferHistory(id: string): void {
    this.db.prepare('UPDATE sessions SET history_pending = 1 WHERE id = ?').run(id);
  }

  pendingHistoryIds(id?: string): ReadonlySet<string> {
    return new Set(
      (
        this.db
          .prepare(
            `SELECT s.id FROM sessions s
        LEFT JOIN sessions canonical ON canonical.id = s.placement_alias_of
        LEFT JOIN agent_conversations c ON c.id = COALESCE(s.conversation_id, canonical.conversation_id)
        WHERE s.history_pending = 1 AND COALESCE(c.history_registered, 0) = 0
        ${id === undefined ? '' : 'AND s.id = ?'}`,
          )
          .all(...(id === undefined ? [] : [id])) as { id: string }[]
      ).map((row) => row.id),
    );
  }

  /** Native storage, rather than an allocated startup id, establishes saved history. */
  registerConversationHistory(conversationId: number): string[] {
    return (
      this.db
        .prepare(
          `UPDATE sessions SET history_pending = 0
        WHERE history_pending = 1 AND conversation_id = ? RETURNING project_id`,
        )
        .all(conversationId) as { project_id: string }[]
    ).map((row) => row.project_id);
  }

  /**
   * Catalogue ids of the conversations of the profile's placements most
   * recently active since `since`, newest first (memory and history M8b, D5).
   * A runtime placement records its activity in `updated_at`, a legacy one in
   * `last_activity_at`: the later of the two counts. Ids only.
   */
  recentConversations(profileId: string, since: string, limit: number): number[] {
    return (
      this.db
        .prepare(
          `SELECT c.id AS id,
                  max(max(coalesce(s.last_activity_at, ''), coalesce(s.updated_at, ''))) AS at
             FROM sessions s
             LEFT JOIN sessions canonical ON canonical.id = s.placement_alias_of
             JOIN agent_conversations c
               ON c.id = COALESCE(s.conversation_id, canonical.conversation_id)
            WHERE c.profile_id = ? AND c.missing = 0
            GROUP BY c.id
           HAVING at >= ?
            ORDER BY at DESC, c.id DESC
            LIMIT ?`,
        )
        .all(profileId, since, Math.max(0, Math.floor(limit))) as { id: number }[]
    ).map((row) => row.id);
  }

  /**
   * The placement a past-chat search links for each of these catalogue
   * conversations of the profile (memory and history M9a; M9b's resolver uses
   * it too): the newest one that is not archived, else the newest archived
   * one, else none. With `project`, a placement in that project comes first.
   * Newest is the later of `updated_at` and `last_activity_at`, then the id.
   * Only agent placements count: a terminal or huddle placement holds no
   * conversation of its own.
   *
   * One statement for the whole reply. There is no index on
   * `placement_alias_of`, so the alias branch scans `sessions` once: bounded by
   * the placements table, for at most the reply's 20 conversations, as
   * `recentConversations` already reads it.
   */
  linkedPlacements(
    profileId: string,
    conversationIds: readonly number[],
    project: string | null = null,
  ): Map<number, { project: string; session: string }> {
    const ids = conversationIds.filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 20);
    const out = new Map<number, { project: string; session: string }>();
    if (ids.length === 0) return out;
    const rows = this.db
      .prepare(
        `SELECT conversation, project, session FROM (
           SELECT c.id AS conversation, s.project_id AS project, s.id AS session,
                  row_number() OVER (
                    PARTITION BY c.id
                    ORDER BY (s.project_id = ?) DESC,
                             (s.status = 'archived') ASC,
                             max(coalesce(s.last_activity_at, ''), coalesce(s.updated_at, '')) DESC,
                             s.id DESC
                  ) AS n
             FROM sessions s
             JOIN projects p ON p.id = s.project_id
             LEFT JOIN sessions canonical ON canonical.id = s.placement_alias_of
             JOIN agent_conversations c
               ON c.id = COALESCE(s.conversation_id, canonical.conversation_id)
            WHERE s.kind = 'agent' AND p.profile_id = ? AND c.profile_id = ?
              AND c.id IN (SELECT value FROM json_each(?))
         ) WHERE n = 1`,
      )
      .all(project ?? '', profileId, profileId, JSON.stringify(ids)) as Array<{
      conversation: number;
      project: string;
      session: string;
    }>;
    for (const row of rows)
      out.set(row.conversation, { project: row.project, session: row.session });
    return out;
  }

  /**
   * The catalogue ids of the conversations a project's placements hold,
   * archived placements included, newest first by the same rule as
   * `linkedPlacements`, at most `limit` (memory and history M9a). Only
   * conversations of the profile that are not missing count.
   */
  projectConversations(profileId: string, projectId: string, limit: number): number[] {
    return (
      this.db
        .prepare(
          `SELECT c.id AS id,
                  max(max(coalesce(s.last_activity_at, ''), coalesce(s.updated_at, ''))) AS at
             FROM sessions s
             LEFT JOIN sessions canonical ON canonical.id = s.placement_alias_of
             JOIN agent_conversations c
               ON c.id = COALESCE(s.conversation_id, canonical.conversation_id)
            WHERE s.project_id = ? AND c.profile_id = ? AND c.missing = 0
            GROUP BY c.id
            ORDER BY at DESC, c.id DESC
            LIMIT ?`,
        )
        .all(projectId, profileId, Math.max(0, Math.floor(limit))) as { id: number }[]
    ).map((row) => row.id);
  }

  /** Session counts and last activity for an account (SPEC §6 usage). */
  usageForAccount(accountId: number): {
    session_count: number;
    active_session_count: number;
    last_activity_at: string | null;
  } {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS session_count,
           SUM(CASE WHEN status IN ('starting','running','waiting_input') THEN 1 ELSE 0 END) AS active_session_count,
           MAX(last_activity_at) AS last_activity_at
         FROM sessions WHERE account_id = ?`,
      )
      .get(accountId) as {
      session_count: number;
      active_session_count: number | null;
      last_activity_at: string | null;
    };
    return {
      session_count: row.session_count,
      active_session_count: row.active_session_count ?? 0,
      last_activity_at: row.last_activity_at,
    };
  }

  /** Which account's runtime owners held each conversation, one page at a time (K18). */
  conversationRunsPage(
    profileId: string,
    agentType: string,
    after: number,
    limit: number,
  ): ConversationRunPage {
    return conversationRunsPage(this.db, profileId, agentType, after, limit);
  }

  /**
   * Branch → session title for every session on the repo's projects (any
   * status). Shared-worktree sessions are excluded: their branch (e.g. main)
   * is not puddle-owned and must not be badged as a session branch in pickers.
   */
  branchesForRepo(repoId: number): Array<{ branch: string; title: string | null }> {
    return this.db
      .prepare(
        `SELECT s.branch, s.title FROM sessions s
         JOIN projects p ON p.id = s.project_id WHERE p.repo_id = ? AND s.separate_branch = 1`,
      )
      .all(repoId) as Array<{ branch: string; title: string | null }>;
  }

  /** Non-archived sessions other than `excludeId` attached to this worktree. */
  countOtherActiveOnWorktree(worktreePath: string, excludeId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM sessions
         WHERE worktree_path = ? AND id != ? AND status != 'archived'`,
      )
      .get(worktreePath, excludeId) as { n: number };
    return row.n;
  }

  list(
    filter: { project_id?: string; profile_id?: string; status?: SessionStatus } = {},
  ): Session[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.project_id !== undefined) {
      clauses.push('project_id = ?');
      params.push(filter.project_id);
    }
    if (filter.profile_id !== undefined) {
      // All of a profile's sessions across its projects — the cross-project sidebar.
      clauses.push('project_id IN (SELECT id FROM projects WHERE profile_id = ?)');
      params.push(filter.profile_id);
    }
    if (filter.status !== undefined) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const qualifiedWhere = where.replace(/\b(project_id|status)\b/g, 's.$1');
    const rows = this.db
      .prepare(`${SESSION_SELECT} ${qualifiedWhere} ORDER BY s.created_at`)
      .all(...params) as Row[];
    return rows.map(toSession);
  }

  listByStatus(statuses: SessionStatus[]): Session[] {
    const marks = statuses.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`${SESSION_SELECT} WHERE s.status IN (${marks}) ORDER BY s.created_at`)
      .all(...statuses) as Row[];
    return rows.map(toSession);
  }

  /** Stream only the columns needed for counts; never materialise session metadata or secrets. */
  *statusRows(
    profileId?: string,
  ): Iterable<{ id: string; project_id: string; status: SessionStatus }> {
    const statement = this.db.prepare(`SELECT s.id, s.project_id, s.status FROM sessions s
      ${profileId === undefined ? '' : 'JOIN projects p ON p.id = s.project_id WHERE p.profile_id = ?'}`);
    for (const row of statement.iterate(...(profileId === undefined ? [] : [profileId])))
      yield row as { id: string; project_id: string; status: SessionStatus };
  }

  listActiveByRepo(repoId: number): Session[] {
    const rows = this.db
      .prepare(
        `${SESSION_SELECT} JOIN projects p ON p.id = s.project_id
         WHERE p.repo_id = ? AND s.status IN ${ACTIVE}`,
      )
      .all(repoId) as Row[];
    return rows.map(toSession);
  }

  allWorktreePaths(): string[] {
    return (
      this.db.prepare(`SELECT DISTINCT worktree_path FROM sessions`).all() as Array<{
        worktree_path: string;
      }>
    ).map((r) => r.worktree_path);
  }

  setStatus(id: string, status: SessionStatus): Session {
    // An archived session keeps no continue message (migration 057) and no
    // switch in flight (fork migration F16, account switching K26.4).
    this.db
      .prepare(
        `UPDATE sessions SET status = ?, updated_at = ?,
        continue_pending = CASE WHEN ? = 'archived' THEN NULL ELSE continue_pending END,
        continue_switch = CASE WHEN ? = 'archived' THEN NULL ELSE continue_switch END
        WHERE id = ?`,
      )
      .run(status, new Date().toISOString(), status, status, id);
    return this.get(id);
  }

  setAgentSessionRef(id: string, ref: string | null): void {
    if (ref === null) {
      this.db
        .prepare(
          `UPDATE sessions SET conversation_id = NULL, placement_alias_of = NULL WHERE id = ?`,
        )
        .run(id);
      return;
    }
    const owner = this.db
      .prepare(
        `SELECT p.profile_id, s.agent_type, s.account_id, s.worktree_path
         FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?`,
      )
      .get(id) as
      | {
          profile_id: string;
          agent_type: string | null;
          account_id: number | null;
          worktree_path: string;
        }
      | undefined;
    if (!owner?.agent_type) throw ApiError.notFound('session', id);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO agent_conversations (
           profile_id, agent_type, agent_session_ref, native_cwd,
           preferred_account_id, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(profile_id, agent_type, agent_session_ref) DO UPDATE SET
           native_cwd = excluded.native_cwd,
           preferred_account_id = COALESCE(agent_conversations.preferred_account_id, excluded.preferred_account_id),
           last_seen_at = excluded.last_seen_at,
           missing_scan_count = 0,
           missing = 0`,
      )
      .run(owner.profile_id, owner.agent_type, ref, owner.worktree_path, owner.account_id, now);
    const conversation = this.db
      .prepare(
        `SELECT id FROM agent_conversations
         WHERE profile_id = ? AND agent_type = ? AND agent_session_ref = ?`,
      )
      .get(owner.profile_id, owner.agent_type, ref) as { id: number };
    this.db
      .prepare(
        `UPDATE sessions SET conversation_id = ?, placement_alias_of = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(conversation.id, now, id);
  }

  /** Repoint a session at another account (tier-1 migration, SPEC §5). */
  setAccountId(id: string, accountId: number): void {
    this.db
      .prepare(`UPDATE sessions SET account_id = ?, updated_at = ? WHERE id = ?`)
      .run(accountId, new Date().toISOString(), id);
    this.db
      .prepare(
        `UPDATE agent_conversations SET preferred_account_id = ?
         WHERE id = (SELECT conversation_id FROM sessions WHERE id = ?)`,
      )
      .run(accountId, id);
  }

  setConversation(id: string, conversationId: number): void {
    this.db
      .prepare(
        `UPDATE sessions SET conversation_id = ?, placement_alias_of = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(conversationId, new Date().toISOString(), id);
  }

  setNativeSync(id: string, mode: NonNullable<Session['native_sync']>): void {
    this.db
      .prepare(`UPDATE sessions SET native_sync = ?, updated_at = ? WHERE id = ?`)
      .run(mode, new Date().toISOString(), id);
  }

  /**
   * Runtime state follows an exact native switch; the target's title remains
   * untouched. The chat's own peer switch goes with it (peer agents X7 review):
   * it belongs to the live chat, so a /clear, resume or fork never hands a
   * caller back a grant the owner switched off.
   */
  adoptRuntimeState(sourceId: string, targetId: string): void {
    this.db
      .prepare(
        `UPDATE sessions SET
           account_id = (SELECT account_id FROM sessions WHERE id = ?),
           skip_permissions = (SELECT skip_permissions FROM sessions WHERE id = ?),
           session_env = (SELECT session_env FROM sessions WHERE id = ?),
           native_sync = (SELECT native_sync FROM sessions WHERE id = ?),
           agent_mode = (SELECT agent_mode FROM sessions WHERE id = ?),
           unattended = (SELECT unattended FROM sessions WHERE id = ?),
           peer_control = (SELECT peer_control FROM sessions WHERE id = ?),
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        sourceId,
        sourceId,
        sourceId,
        sourceId,
        sourceId,
        sourceId,
        sourceId,
        new Date().toISOString(),
        targetId,
      );
  }

  /** Exactly one placement owns worktree/branch-dependent destructive actions. */
  transferBranchOwnership(sourceId: string, targetId: string): void {
    this.db.transaction(() => {
      const owned = this.db
        .prepare(`SELECT branch_owned FROM sessions WHERE id = ?`)
        .get(sourceId) as { branch_owned: number } | undefined;
      if (owned?.branch_owned !== 1) return;
      this.db.prepare(`UPDATE sessions SET branch_owned = 0 WHERE id = ?`).run(sourceId);
      this.db.prepare(`UPDATE sessions SET branch_owned = 1 WHERE id = ?`).run(targetId);
    })();
  }

  livePlacementForConversation(conversationId: number): Session | null {
    const row = this.db
      .prepare(
        `${SESSION_SELECT}
         WHERE s.conversation_id = ? AND s.status IN ('starting', 'running', 'waiting_input')
         ORDER BY s.updated_at DESC LIMIT 1`,
      )
      .get(conversationId) as Row | undefined;
    return row ? toSession(row) : null;
  }

  aliasTarget(id: string): string | null {
    const row = this.db.prepare(`SELECT placement_alias_of FROM sessions WHERE id = ?`).get(id) as
      { placement_alias_of: string | null } | undefined;
    return row?.placement_alias_of ?? null;
  }

  canonicalWorktreePath(id: string): string {
    const row = this.db
      .prepare(`SELECT canonical_worktree_path FROM sessions WHERE id = ?`)
      .get(id) as { canonical_worktree_path: string } | undefined;
    if (!row) throw ApiError.notFound('session', id);
    return row.canonical_worktree_path;
  }

  /** User override; null clears it (display reverts to agent_title, then the id). */
  setTitle(id: string, title: string | null): void {
    this.db
      .prepare(`UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?`)
      .run(title, new Date().toISOString(), id);
  }

  /** The agent's own session name, maintained by the daemon; null when unknown. */
  setAgentTitle(id: string, title: string | null): void {
    this.db
      .prepare(
        `UPDATE agent_conversations SET native_title = ?, native_updated_at = ?, last_seen_at = ?,
           missing_scan_count = 0, missing = 0
         WHERE id = (
           SELECT COALESCE(s.conversation_id, canonical.conversation_id)
           FROM sessions s LEFT JOIN sessions canonical ON canonical.id = s.placement_alias_of
           WHERE s.id = ?
         )`,
      )
      .run(title, new Date().toISOString(), new Date().toISOString(), id);
  }

  /** The terminal-title "sequence" name from the PTY's OSC escapes (SPEC §4). */
  setOscTitle(id: string, title: string | null): void {
    this.db
      .prepare(`UPDATE sessions SET osc_title = ?, updated_at = ? WHERE id = ?`)
      .run(title, new Date().toISOString(), id);
  }

  /** Last prompt-reported directory, worktree-relative; null means worktree root. */
  setCwd(id: string, cwd: string | null): void {
    this.db
      .prepare(`UPDATE sessions SET cwd = ?, updated_at = ? WHERE id = ?`)
      .run(cwd, new Date().toISOString(), id);
  }

  setSkipPermissions(id: string, on: boolean): void {
    this.db.prepare(`UPDATE sessions SET skip_permissions = ? WHERE id = ?`).run(on ? 1 : 0, id);
  }

  /** The stored model and effort (chat mode C28). Null clears either to the agent's default. */
  setLaunchOptions(
    id: string,
    options: { model: AgentModel | null; effort: AgentEffort | null },
  ): void {
    this.db
      .prepare(`UPDATE sessions SET agent_model = ?, agent_effort = ? WHERE id = ?`)
      .run(options.model, options.effort, id);
  }

  /**
   * An agent chat's own peer switch (peer agents X7, fork 105): null follows the
   * profile's `peerControl`. `onPeerControlChanged` is told synchronously
   * after the write, so the chat's peer grant is revoked before any await
   * (X10).
   */
  setPeerControl(id: string, value: boolean | null): void {
    this.db
      .prepare(`UPDATE sessions SET peer_control = ? WHERE id = ?`)
      .run(value === null ? null : value ? 1 : 0, id);
    this.onPeerControlChanged?.(id);
  }

  /**
   * The continue message a failed switch kept for the next Resume (migration
   * 057, SPEC §5). Kept only on a session that is not archived, and only one:
   * a later failed switch replaces it.
   */
  keepContinue(id: string, message: string): void {
    this.db
      .prepare(`UPDATE sessions SET continue_pending = ? WHERE id = ? AND status != 'archived'`)
      .run(message, id);
  }

  /** The kept continue message, or null. */
  pendingContinue(id: string): string | null {
    const row = this.db.prepare(`SELECT continue_pending FROM sessions WHERE id = ?`).get(id) as
      { continue_pending: string | null } | undefined;
    return row?.continue_pending ?? null;
  }

  /**
   * Consumes exactly `message`, once. False when it is no longer the kept one
   * (cleared or replaced meanwhile), so a launch never sends a stale message.
   * The switch record goes in the same statement (account switching K26.4).
   */
  takeContinue(id: string, message: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE sessions SET continue_pending = NULL, continue_switch = NULL
          WHERE id = ? AND continue_pending = ?`,
        )
        .run(id, message).changes === 1
    );
  }

  /** Drops any kept continue message and any switch record, in one statement. */
  clearContinue(id: string): void {
    this.db
      .prepare(
        `UPDATE sessions SET continue_pending = NULL, continue_switch = NULL
        WHERE id = ? AND (continue_pending IS NOT NULL OR continue_switch IS NOT NULL)`,
      )
      .run(id);
  }

  /**
   * A switch in flight (fork migration F16, account switching K26.4): its
   * record and its continue message, or none, written together. Called inside
   * the stop request's transaction, or where a switch without an owner
   * commits. An archived session takes neither.
   */
  recordSwitch(id: string, record: string, message: string | null): boolean {
    return (
      this.db
        .prepare(
          `UPDATE sessions SET continue_switch = ?, continue_pending = ?
          WHERE id = ? AND status != 'archived'`,
        )
        .run(record, message, id).changes === 1
    );
  }

  /**
   * Runs `write` as one SQLite transaction, so a switch's account, move
   * choice and skip are stored together or not at all (account switching
   * K26.12, second check finding 6).
   */
  atomically<T>(write: () => T): T {
    return this.db.transaction(write)();
  }

  /** The session's newest event id, the mark a switch record carries. */
  eventMark(id: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM events WHERE session_id = ?`)
      .get(id) as { id: number };
    return row.id;
  }

  /** The stored switch record's text, or null. */
  switchRecord(id: string): string | null {
    const row = this.db.prepare(`SELECT continue_switch FROM sessions WHERE id = ?`).get(id) as
      { continue_switch: string | null } | undefined;
    return row?.continue_switch ?? null;
  }

  /** Every session with a switch record, for the boot pass (K26.6). */
  switchRecords(): Array<{ id: string; record: string }> {
    return this.db
      .prepare(
        `SELECT id, continue_switch AS record FROM sessions
        WHERE continue_switch IS NOT NULL ORDER BY id`,
      )
      .all() as Array<{ id: string; record: string }>;
  }

  /**
   * Whether the session was used after a switch record was written: an event
   * after `mark` whose type `ignore` does not name, or a prompt after `at`
   * (account switching K26.6).
   */
  usedSince(id: string, mark: number, at: string, ignore: readonly string[]): boolean {
    const skipped = ignore.length ? ignore.map(() => '?').join(', ') : "''";
    return !!this.db
      .prepare(
        `SELECT 1 FROM sessions s WHERE s.id = ? AND (
          (s.last_prompt_at IS NOT NULL AND julianday(s.last_prompt_at) > julianday(?))
          OR EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id AND e.id > ?
            AND e.type NOT IN (${skipped})))`,
      )
      .get(id, at, mark, ...ignore);
  }

  /** Whether a `migrated` marker after `mark` stands, with no withdrawal after it. */
  migratedAfter(id: string, mark: number): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM events m WHERE m.session_id = ? AND m.id > ? AND m.type = 'migrated'
          AND NOT EXISTS (SELECT 1 FROM events w WHERE w.session_id = m.session_id
            AND w.id > m.id AND w.type = 'migration_withdrawn')`,
      )
      .get(id, mark);
  }

  /**
   * Shut down (account switching K26.11): every switch record ends and its
   * message stays for the owner's Resume, so no boot continues a session Shut
   * down stopped. Returns how many it ended.
   */
  keepSwitchMessages(): number {
    return this.db
      .prepare(`UPDATE sessions SET continue_switch = NULL WHERE continue_switch IS NOT NULL`)
      .run().changes;
  }

  /**
   * Ends exactly `record`: it and, unless `keepMessage`, the continue message.
   * False when another record replaced it meanwhile, which stays.
   */
  clearSwitch(id: string, record: string, keepMessage: boolean): boolean {
    return (
      this.db
        .prepare(
          `UPDATE sessions SET continue_switch = NULL,
          continue_pending = CASE WHEN ? THEN continue_pending ELSE NULL END
          WHERE id = ? AND continue_switch = ?`,
        )
        .run(keepMessage ? 1 : 0, id, record).changes === 1
    );
  }

  /**
   * Whether nobody has taken over this chat a huddle spawned (migration 059,
   * artifacts and schedules A7). False for every other session.
   */
  unattended(id: string): boolean {
    this.unattendedStmt ??= this.db.prepare(`SELECT unattended FROM sessions WHERE id = ?`);
    const row = this.unattendedStmt.get(id) as { unattended: number } | undefined;
    return row?.unattended === 1;
  }

  /**
   * Clears the unattended mark for good, and says whether it was set. Called
   * on the owner's input, so it reads first and writes only on a hit.
   */
  clearUnattended(id: string): boolean {
    if (!this.unattended(id)) return false;
    this.db.prepare(`UPDATE sessions SET unattended = 0 WHERE id = ?`).run(id);
    return true;
  }

  // Cached: read on every message the owner types into a session.
  private unattendedStmt: Database.Statement<[string]> | undefined;

  // Cached: unlike its siblings this runs up to once a second per stream with
  // live output, so the per-call prepare() is worth avoiding here.
  private touchStmt: Database.Statement<[string, string]> | undefined;
  touchActivity(id: string, iso: string): void {
    this.touchStmt ??= this.db.prepare(`UPDATE sessions SET last_activity_at = ? WHERE id = ?`);
    this.touchStmt.run(iso, id);
  }

  recordPrompt(id: string, at: string): string | undefined {
    const row = this.db
      .prepare(
        `UPDATE sessions SET last_prompt_at = ?
        WHERE id = ? AND kind != 'huddle' AND (last_prompt_at IS NULL OR last_prompt_at < ?)
        RETURNING project_id`,
      )
      .get(at, id, at) as { project_id: string } | undefined;
    return row?.project_id;
  }

  /** Captured `export`s for re-injection at PTY spawn (SPEC §4); {} when none. */
  getEnv(id: string): Record<string, string> {
    const row = this.db.prepare(`SELECT session_env FROM sessions WHERE id = ?`).get(id) as
      { session_env: string } | undefined;
    if (!row) throw ApiError.notFound('session', id);
    try {
      const parsed: unknown = JSON.parse(row.session_env);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return Object.fromEntries(
        Object.entries(parsed).filter(([, v]) => typeof v === 'string'),
      ) as Record<string, string>;
    } catch {
      return {}; // A corrupt cell degrades to "nothing captured".
    }
  }

  /**
   * Per-variable merge, arrival order = last write wins across a session's
   * terminals; unsetting a name the map doesn't own is a no-op (no tombstones
   * over daemon-baseline env). Returns the merged map.
   */
  mergeEnv(id: string, set: Record<string, string>, unset: string[]): Record<string, string> {
    const merged = { ...this.getEnv(id), ...set };
    for (const name of unset) delete merged[name];
    this.db
      .prepare(`UPDATE sessions SET session_env = ? WHERE id = ?`)
      .run(JSON.stringify(merged), id);
    return merged;
  }

  /** Drop every captured var (the manual purge, SPEC §4). Returns how many were dropped. */
  clearEnv(id: string): number {
    const count = Object.keys(this.getEnv(id)).length;
    this.db.prepare(`UPDATE sessions SET session_env = '{}' WHERE id = ?`).run(id);
    return count;
  }

  private canonicalPath(path: string): string {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  }
}

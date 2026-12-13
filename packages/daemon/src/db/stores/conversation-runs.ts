import type { Db } from '../db.js';

/** One runtime owner that held one conversation (K18): the evidence for usage attribution. */
export interface ConversationRunRow {
  ref: string;
  account_id: number;
  created_at: string;
  ended_at: string | null;
}

export interface ConversationRunPage {
  rows: ConversationRunRow[];
  /** Where the next page starts, or null after the last. */
  next: number | null;
}

/**
 * One page of a profile's runtime owners of one agent, by insertion order after
 * `after`, with every conversation each held: its launch placement and the
 * placements its native switches moved it to (`runtime_segments`), through a
 * placement alias's canonical row, and the conversation the binding names
 * while a new placement waits for its ref. Terminal and huddle owners have no
 * account and are left out. At most `limit` owners are read, over
 * `idx_runtime_profile` and the segments' primary key.
 */
export function conversationRunsPage(
  db: Db,
  profileId: string,
  agentType: string,
  after: number,
  limit: number,
): ConversationRunPage {
  const owners = db
    .prepare(
      `SELECT rowid AS position, runtime_id, account_id, created_at, ended_at, conversation_id
       FROM runtime_bindings
       WHERE profile_id = ? AND agent_type = ? AND account_id IS NOT NULL AND rowid > ?
       ORDER BY rowid LIMIT ?`,
    )
    .all(profileId, agentType, after, limit) as Array<{
    position: number;
    runtime_id: string;
    account_id: number;
    created_at: string;
    ended_at: string | null;
    conversation_id: number | null;
  }>;
  if (!owners.length) return { rows: [], next: null };
  const ids = owners.map((owner) => owner.runtime_id);
  const marks = ids.map(() => '?').join(', ');
  const held = db
    .prepare(
      `SELECT seg.runtime_id AS runtime_id, c.agent_session_ref AS ref
       FROM runtime_segments seg
       JOIN sessions s ON s.id = seg.session_id
       LEFT JOIN sessions canonical ON canonical.id = s.placement_alias_of
       JOIN agent_conversations c ON c.id = COALESCE(s.conversation_id, canonical.conversation_id)
       WHERE seg.runtime_id IN (${marks}) AND c.profile_id = ? AND c.agent_type = ?
       UNION
       SELECT rb.runtime_id, c.agent_session_ref
       FROM runtime_bindings rb
       JOIN agent_conversations c ON c.id = rb.conversation_id
       WHERE rb.runtime_id IN (${marks}) AND c.profile_id = ? AND c.agent_type = ?`,
    )
    .all(...ids, profileId, agentType, ...ids, profileId, agentType) as Array<{
    runtime_id: string;
    ref: string;
  }>;
  const byId = new Map(owners.map((owner) => [owner.runtime_id, owner]));
  return {
    rows: held.map(({ runtime_id, ref }) => {
      const owner = byId.get(runtime_id)!;
      return {
        ref,
        account_id: owner.account_id,
        created_at: owner.created_at,
        ended_at: owner.ended_at,
      };
    }),
    next: owners.length < limit ? null : owners.at(-1)!.position,
  };
}

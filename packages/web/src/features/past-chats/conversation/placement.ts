import type { Session } from '@puddle/shared';

export type ConversationPlacement =
  { kind: 'unknown' } | { kind: 'none' } | { kind: 'chat'; session: Session };

/** The later of a session's activity and update, as the daemon orders linked placements. */
function newestAt(session: Session): string {
  const activity = session.last_activity_at ?? '';
  const updated = session.updated_at ?? '';
  return activity > updated ? activity : updated;
}

/** Newest first, comparing code units as SQLite compares text. */
function descending(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

/**
 * The chat a past conversation has in this profile (memory and history M10b),
 * ordered as the daemon's `linkedPlacements`: not archived first, then the
 * newest, then the highest id. `none` only when no session anywhere holds that
 * agent and ref. A match only in another profile's project says nothing.
 */
export function conversationPlacement({
  agent,
  ref,
  sessions,
  projectIds,
}: {
  agent: string;
  ref: string;
  sessions: readonly Session[] | null;
  projectIds: readonly string[] | null;
}): ConversationPlacement {
  if (!sessions || !projectIds) return { kind: 'unknown' };
  const holding = sessions.filter(
    (session) =>
      session.kind === 'agent' && session.agent_type === agent && session.agent_session_ref === ref,
  );
  if (holding.length === 0) return { kind: 'none' };
  const projects = new Set(projectIds);
  const candidates = holding.filter((session) => projects.has(session.project_id));
  if (candidates.length === 0) return { kind: 'unknown' };
  const [first] = [...candidates].sort((a, b) => {
    const archived = Number(a.status === 'archived') - Number(b.status === 'archived');
    if (archived !== 0) return archived;
    return descending(newestAt(a), newestAt(b)) || descending(a.id, b.id);
  });
  return { kind: 'chat', session: first! };
}

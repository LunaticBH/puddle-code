/**
 * Disposal of peer ask results (peer agents X26, roadmap 3.12). A reply waits
 * in the bounded runtime results, protected from reclaim, until it is marked
 * consumed. Only two things mark it:
 *
 * - `ack`: the caller printed the reply. A lost ack leaves it unread and
 *   protected, and the caller may ack again.
 * - The caller's kill or archive: nobody will read its replies, so every
 *   unread result of its asks is marked, running ones included. The result
 *   upsert never clears the mark, so a turn that ends later stays consumed and
 *   the child's result window can reclaim it once it settles.
 *
 * Reclaim itself takes only consumed rows that have settled
 * (`runtime-results/capacity.ts`). Writes ids only.
 */
import type { Db } from '../db/db.js';

/** Marks one settled result read. False when there was none, or it was still running. */
export function acknowledgePeerResult(db: Db, runtimeId: string, turn: number): boolean {
  return (
    db
      .prepare(
        `UPDATE runtime_turns SET consumed = 1 WHERE runtime_id = ? AND turn = ?
        AND json_extract(result, '$.status') != 'running'`,
      )
      .run(runtimeId, turn).changes === 1
  );
}

/**
 * Marks consumed every unread result of a caller's asks, by its placement,
 * through the `peer_turns_caller` index. Returns how many it marked.
 */
export function disposeCallerResults(db: Db, callerSessionId: string): number {
  return db
    .prepare(
      `UPDATE runtime_turns SET consumed = 1 WHERE consumed = 0 AND (runtime_id, turn) IN (
      SELECT runtime_id, turn FROM peer_turns WHERE caller_session_id = ? AND turn IS NOT NULL)`,
    )
    .run(callerSessionId).changes;
}

/** Marks one result consumed whatever its status, for an ask whose caller ended. */
export function disposeResult(db: Db, runtimeId: string, turn: number): boolean {
  return (
    db
      .prepare('UPDATE runtime_turns SET consumed = 1 WHERE runtime_id = ? AND turn = ?')
      .run(runtimeId, turn).changes === 1
  );
}

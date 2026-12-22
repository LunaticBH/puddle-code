import type { Db } from '../../db.js';

/**
 * Whether a runtime holds a turn that has not settled (peer agents X14 review):
 * a reserved turn with no retained result yet, or a retained result that does
 * not read settled. Reservations keep their result charge until a result
 * arrives (migration 041), so this needs no table of its own.
 *
 * A peer `set --apply now` reads it before restarting a chat, because an ask
 * that ended in Puddle only (a deadline, the off switch or a stop) leaves its
 * turn running in the child, and the chat can read idle meanwhile.
 */
export function runtimeHasUnsettledTurn(db: Db, runtimeId: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM runtime_result_charges c WHERE c.runtime_id = ?
      AND NOT EXISTS (SELECT 1 FROM runtime_turns t WHERE t.runtime_id = c.runtime_id AND t.turn = c.turn)
      UNION ALL
      SELECT 1 FROM runtime_turns WHERE runtime_id = ?
      AND json_extract(result, '$.status') NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
      LIMIT 1`,
      )
      .get(runtimeId, runtimeId) !== undefined
  );
}

import { huddleOperationRecordSchema, type HuddleOperationRecord } from '@puddle/shared';
import { HUDDLE_STATE_LIMITS } from '../state/database.js';
import type { HuddleLedger } from '../state/ledger.js';

/** An operation with no stored outcome yet. Its row keeps its ordinal when settled. */
const OPEN = ['prepared', 'dispatched', 'unknown'] as const;

/**
 * Unsettled operations after a cursor, in ordinal order (A9, `quietPaging: 1`):
 * no outcome stored yet, or with `cleanup` a spawn whose cleanup is pending.
 * Both reads go through the state index, so the cost follows the unsettled
 * set and never the retained history. A pending cleanup sits on a row the
 * cursor may already have passed in an earlier sweep, which is why a quiet
 * sweep starts again from 0 and stays cheap.
 */
export function unsettledOperations(
  ledger: HuddleLedger,
  after: number,
  cleanup: boolean,
): Array<{ ordinal: number; id: string }> {
  const limit = HUDDLE_STATE_LIMITS.page;
  const open = ledger.ordinals('operations', OPEN, after, limit);
  // A full read may stop short of later open rows, so a pending cleanup past
  // its last row waits for the next page instead of being served ahead of them.
  const cap = open.length === limit ? open.at(-1)!.ordinal : Number.MAX_SAFE_INTEGER;
  const rows = new Map(open.map((row) => [row.id, row.ordinal]));
  if (cleanup)
    for (let cursor = 0; ;) {
      const pending = ledger.ordinals('spawn-cleanup', ['pending'], cursor, limit);
      if (!pending.length) break;
      for (const row of pending) {
        cursor = row.ordinal;
        const ordinal = ledger.ordinal('operations', row.id);
        if (ordinal !== undefined && ordinal > after && ordinal <= cap) rows.set(row.id, ordinal);
      }
    }
  return [...rows]
    .map(([id, ordinal]) => ({ ordinal, id }))
    .sort((left, right) => left.ordinal - right.ordinal);
}

/** Every retained operation after a cursor, or with `quiet` only the unsettled ones. */
export function* operationRows(
  ledger: HuddleLedger,
  after: number,
  quiet?: { cleanup: boolean },
): Generator<{ ordinal: number; record: HuddleOperationRecord }> {
  if (!quiet) {
    for (const row of ledger.page('operations', { after }))
      yield {
        ordinal: row.ordinal,
        record: huddleOperationRecordSchema.parse(JSON.parse(row.body)),
      };
    return;
  }
  // Each body is read as the page reaches it, so a short page reads few.
  for (const row of unsettledOperations(ledger, after, quiet.cleanup))
    yield { ordinal: row.ordinal, record: ledger.operations.get(row.id) };
}

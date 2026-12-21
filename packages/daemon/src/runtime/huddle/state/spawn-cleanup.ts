import {
  canonicalHuddleJson,
  huddleOperationRecordSchema,
  huddleExecutionRecordSchema,
  huddleSpawnCleanupSchema,
  type HuddleSpawnCleanup as Cleanup,
  type HuddleSpawnCleanupOutcome,
} from '@puddle/shared';
import type { HuddleStateDatabase } from './database.js';

/** Separate from readiness: a completed spawn can still require later lifecycle cleanup. */
export class HuddleSpawnCleanup {
  constructor(private readonly db: HuddleStateDatabase) {}

  prepare(id: string, executionId: string) {
    this.save(id, executionId, { state: 'retained' });
  }
  get(id: string): Cleanup {
    const row = this.db.get('spawn-cleanup', id);
    if (!row) throw new Error('Spawn has no retained cleanup reservation');
    return huddleSpawnCleanupSchema.parse(JSON.parse(row.body));
  }
  get pending() {
    return this.db.count('spawn-cleanup', { state: 'pending' });
  }

  request(executionId?: string) {
    this.db.atomic(() => {
      let after = 0;
      for (;;) {
        const rows = this.db.list('spawn-cleanup', {
          parent: executionId,
          state: 'retained',
          after,
        });
        if (!rows.length) break;
        for (const row of rows) {
          after = row.ordinal;
          const operation = huddleOperationRecordSchema.parse(
            JSON.parse(this.db.get('operations', row.id)!.body),
          );
          const execution = huddleExecutionRecordSchema.parse(
            JSON.parse(this.db.get('executions', row.parent)!.body),
          );
          const unsent =
            !operation.consumed ||
            (operation.state === 'failed' &&
              !!operation.result &&
              typeof operation.result === 'object' &&
              'rejected' in operation.result);
          const policy = execution.limits.cleanup;
          this.save(
            row.id,
            row.parent,
            unsent
              ? { state: 'confirmed', outcome: 'unadmitted' }
              : policy === 'retain-owned' ||
                  // A8: only a finished run stops its agents. A failed,
                  // timed out, interrupted or stopped run leaves them live.
                  (policy === 'stop-completed' && execution.state !== 'completed')
                ? { state: 'released' }
                : { state: 'pending' },
          );
        }
      }
    });
  }
  settle(id: string, outcome: HuddleSpawnCleanupOutcome) {
    return this.update(id, { state: 'confirmed', outcome });
  }
  unavailable(id: string, error: string) {
    return this.update(id, { state: 'pending', error });
  }
  /**
   * The host leaves a finished run's agent live (A8): a limit waits to be
   * continued, or the owner took the chat over. Only `stop-completed` cleanup
   * of a completed execution can be released this way.
   */
  release(id: string) {
    return this.db.atomic(() => {
      const row = this.db.get('spawn-cleanup', id);
      if (!row) throw new Error('Spawn has no retained cleanup reservation');
      const execution = huddleExecutionRecordSchema.parse(
        JSON.parse(this.db.get('executions', row.parent)!.body),
      );
      if (execution.limits.cleanup !== 'stop-completed' || execution.state !== 'completed')
        throw new Error('Only a completed run under stop-completed can release its agent');
      return this.update(id, { state: 'released' });
    });
  }
  private update(id: string, next: Cleanup) {
    return this.db.atomic(() => {
      const before = this.get(id);
      if (canonicalHuddleJson(before) === canonicalHuddleJson(next)) return false;
      if (before.state !== 'pending') throw new Error('Spawn cleanup is not pending');
      const row = this.db.get('spawn-cleanup', id)!;
      this.save(id, row.parent, next);
      return true;
    });
  }
  private save(id: string, executionId: string, raw: Cleanup) {
    const value = huddleSpawnCleanupSchema.parse(raw);
    this.db.put('spawn-cleanup', id, executionId, value.state, value, {
      bytes:
        value.state === 'confirmed' || value.state === 'released'
          ? 0
          : Math.max(0, 32 * 1024 - Buffer.byteLength(JSON.stringify(value))),
    });
  }
}

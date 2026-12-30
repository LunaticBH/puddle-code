import type Database from 'better-sqlite3';
import type { Migration } from '../migrations/index.js';
import { FORK_MIGRATIONS } from './migrations/index.js';
import { forkApplicationId, forkVersionOf, readCounters } from './counters.js';
import type { OpenStepHooks } from './steps.js';
import { DatabaseRefused } from './tracks.js';

/**
 * The fork track, run after upstream's on every open (SPEC §3, "Two migration
 * tracks"). Each entry runs in its own transaction with the same foreign key
 * handling as upstream's `migrate()`, and sets `application_id` instead of
 * `user_version`. A fork entry may rely on every upstream migration of the
 * same build, because upstream's track always runs first.
 */
export function migrateForkTrack(
  db: Database.Database,
  hooks: OpenStepHooks = {},
  entries: readonly Migration[] = FORK_MIGRATIONS,
): void {
  const current = forkVersionOf(readCounters(db).application_id);
  if (current === null)
    throw new DatabaseRefused('Database application_id changed while it was being opened');
  for (const m of entries) {
    if (m.version <= current) continue;
    const step = { track: 'fork', version: m.version, name: m.name } as const;
    // As upstream's migrate(): table rebuilds need foreign keys off, and a full
    // foreign_key_check before commit keeps the guarantee.
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(m.sql);
        const violations = db.pragma('foreign_key_check') as unknown[];
        if (violations.length > 0)
          throw new Error(`fork migration ${m.version} (${m.name}) breaks foreign keys`);
        db.pragma(`application_id = ${forkApplicationId(m.version)}`);
        hooks.inside?.(step);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    hooks.after?.(step);
  }
}

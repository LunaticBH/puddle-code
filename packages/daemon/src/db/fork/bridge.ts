import type Database from 'better-sqlite3';
import { LEGACY_BASE, forkApplicationId, readCounters } from './counters.js';
import type { OpenStepHooks } from './steps.js';
import { DatabaseRefused } from './tracks.js';

/**
 * The bridge from one legacy fork database (SPEC §3, "Two migration tracks";
 * docs/roadmap/upstream-merge.md 1.2). In one transaction it sets
 * `user_version = 52` and `application_id` to fork version `old - 52`. It
 * writes nothing else: every table already has the shape those counters mean.
 * The counters are read again inside the transaction, so a file another
 * process changed since it was classified is refused, not bridged.
 */
export function bridgeLegacyDatabase(
  db: Database.Database,
  version: number,
  hooks: OpenStepHooks = {},
): void {
  const step = { track: 'bridge', version } as const;
  db.transaction(() => {
    const now = readCounters(db);
    if (now.user_version !== version || now.application_id !== 0)
      throw new DatabaseRefused(
        `Database schema changed while it was being opened (expected legacy schema ${version}); nothing was written.`,
      );
    db.pragma(`user_version = ${LEGACY_BASE}`);
    db.pragma(`application_id = ${forkApplicationId(version - LEGACY_BASE)}`);
    hooks.inside?.(step);
  }).immediate();
  hooks.after?.(step);
}

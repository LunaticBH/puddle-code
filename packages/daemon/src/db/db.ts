import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { DATABASE_SCHEMA_VERSION, MIGRATIONS } from './migrations/index.js';
import {
  bridgeForkTrack,
  inspectForkTrack,
  legacyVersion,
  requireUnchangedForkTrack,
} from './fork/open.js';
import { migrateForkTrack } from './fork/migrate.js';
import type { OpenStepHooks } from './fork/steps.js';

export type Db = Database.Database;
export type { OpenStep, OpenStepHooks } from './fork/steps.js';

export function openDatabase(
  file: string,
  options: { migrate?: boolean; steps?: OpenStepHooks } = {},
): Db {
  if (options.migrate !== false) mkdirSync(dirname(file), { recursive: true });
  // Fork seam (db/fork/open.ts): both counters, read-only, before any write.
  const fork = inspectForkTrack(file, options);
  const db = new Database(file, { fileMustExist: options.migrate === false });
  try {
    requireUnchangedForkTrack(db, fork);
    const current = db.pragma('user_version', { simple: true }) as number;
    // Check before changing journal mode or running any application/migration write.
    // Selecting an older binary cannot undo database changes made by a newer one.
    if (
      !Number.isSafeInteger(current) ||
      current < 0 ||
      (current > DATABASE_SCHEMA_VERSION && legacyVersion(fork) !== current)
    )
      throw new Error(
        `Database schema ${current} is not supported by this daemon (maximum ${DATABASE_SCHEMA_VERSION}); use a compatible daemon without restoring older application data.`,
      );
    if (options.migrate === false && current !== DATABASE_SCHEMA_VERSION)
      throw new Error(
        'Host maintenance requires the current database schema; no migration was applied',
      );
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    if (options.migrate !== false) {
      bridgeForkTrack(db, fork, options.steps);
      migrate(db, options.steps);
      migrateForkTrack(db, options.steps);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db: Db, steps?: OpenStepHooks): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    const step = { track: 'upstream', version: m.version, name: m.name } as const;
    // Table rebuilds need FKs off for the duration (sqlite.org/lang_altertable,
    // "making other kinds of table schema changes"); a full foreign_key_check
    // before commit keeps the guarantee. The pragma cannot change inside a
    // transaction, hence the wrapping.
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(m.sql);
        const violations = db.pragma('foreign_key_check') as unknown[];
        if (violations.length > 0) {
          throw new Error(`migration ${m.version} (${m.name}) breaks foreign keys`);
        }
        db.pragma(`user_version = ${m.version}`);
        steps?.inside?.(step);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    steps?.after?.(step);
  }
}

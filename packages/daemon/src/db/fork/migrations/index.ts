import type { Migration } from '../../migrations/index.js';
import { forkMigration001 } from './001-runtime-limits.js';
import { forkMigration002 } from './002-auto-continue.js';
import { forkMigration003 } from './003-session-launch-options.js';
import { forkMigration004 } from './004-project-kind.js';
import { forkMigration005 } from './005-continue-pending.js';
import { forkMigration006 } from './006-auto-continue-redecisions.js';
import { forkMigration007 } from './007-session-unattended.js';
import { forkMigration008 } from './008-huddle-completed-stop.js';
import { forkMigration009 } from './009-peer-links.js';
import { forkMigration010 } from './010-peer-settings.js';
import { forkMigration011 } from './011-runtime-launch-origins.js';
import { forkMigration012 } from './012-peer-turns.js';
import { forkMigration013 } from './013-peer-cancel-requests.js';
import { forkMigration014 } from './014-peer-turn-reasons.js';
import { forkMigration015 } from './015-peer-moves.js';
import { forkMigration016 } from './016-continue-switch.js';

/**
 * The fork's own migration track (SPEC §3, "Two migration tracks"). It runs
 * after upstream's `MIGRATIONS` on every open and counts in SQLite's
 * `application_id` header word, never in `user_version`. Ordered and
 * append-only. Entries 1 to 15 were the single-counter migrations 52 + n, with
 * the same name and byte-identical SQL. Later entries have no single-counter
 * number. Upstream's list in `../../migrations/` stays the
 * official repository's.
 */
export const FORK_MIGRATIONS: Migration[] = [
  forkMigration001,
  forkMigration002,
  forkMigration003,
  forkMigration004,
  forkMigration005,
  forkMigration006,
  forkMigration007,
  forkMigration008,
  forkMigration009,
  forkMigration010,
  forkMigration011,
  forkMigration012,
  forkMigration013,
  forkMigration014,
  forkMigration015,
  forkMigration016,
];

/** Highest fork migration understood by this daemon build. Upstream's ceiling is `DATABASE_SCHEMA_VERSION`. */
export const FORK_SCHEMA_VERSION = FORK_MIGRATIONS.at(-1)!.version;

import type Database from 'better-sqlite3';
import { DATABASE_SCHEMA_VERSION } from '../migrations/index.js';
import { FORK_SCHEMA_VERSION } from './migrations/index.js';
import { LEGACY_BASE, LEGACY_CEILING, forkVersionOf, readCounters } from './counters.js';

/**
 * Which kind of database a file is (SPEC §3, "Two migration tracks";
 * docs/roadmap/upstream-merge.md 1.3). Pure and read-only: it reads the two
 * header words and the schema, and writes nothing.
 *
 * - `current`: counted by both tracks. An official database is (n, 0).
 * - `legacy`: made by a pre-merge fork build, whose single `user_version`
 *   counted upstream's base up to 52 and the fork's migrations as 53 to 67.
 *   It is recognised only by positive evidence: `application_id` 0, a counter
 *   in 53 to 67, no `accounts.command_flags` (upstream's 053), and each old
 *   fork migration's marker present exactly when its number is at most the
 *   counter.
 *
 * Anything else this build cannot handle throws `DatabaseRefused` with a
 * message that says why, never a guess.
 */
export type ForkTrackState =
  | { kind: 'current'; upstream: number; fork: number }
  | { kind: 'legacy'; version: number; upstream: typeof LEGACY_BASE; fork: number };

export class DatabaseRefused extends Error {
  override name = 'DatabaseRefused';
}

type Marker =
  | { migration: number; table: string; column?: undefined }
  | { migration: number; table: string; column: string };

/** One schema object each old fork migration 053 to 067 created, in order. */
export const LEGACY_MARKERS: readonly Marker[] = [
  { migration: 53, table: 'runtime_limits' },
  { migration: 54, table: 'auto_continue_attempts' },
  { migration: 55, table: 'sessions', column: 'agent_model' },
  { migration: 56, table: 'projects', column: 'kind' },
  { migration: 57, table: 'sessions', column: 'continue_pending' },
  { migration: 58, table: 'auto_continue_redecisions' },
  { migration: 59, table: 'sessions', column: 'unattended' },
  { migration: 60, table: 'huddle_runtime_spawns', column: 'completed_stop' },
  { migration: 61, table: 'peer_links' },
  { migration: 62, table: 'accounts', column: 'peer_access' },
  { migration: 63, table: 'runtime_launch_origins' },
  { migration: 64, table: 'peer_turns' },
  { migration: 65, table: 'peer_cancel_requests' },
  { migration: 66, table: 'peer_turns', column: 'reason' },
  { migration: 67, table: 'peer_moves' },
];

const NOT_WRITTEN = 'it was not opened and nothing was written';

function hasTable(db: Database.Database, table: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  return (
    db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column) !== undefined
  );
}

const markerName = (marker: Marker) =>
  marker.column === undefined ? marker.table : `${marker.table}.${marker.column}`;

function newer(current: number, ceiling: number): DatabaseRefused {
  // Upstream's own wording (db.ts), so a refusal reads the same on both tracks.
  return new DatabaseRefused(
    `Database schema ${current} is not supported by this daemon (maximum ${ceiling}); use a compatible daemon without restoring older application data.`,
  );
}

export function classifyDatabase(
  db: Database.Database,
  ceiling: { upstream: number; fork: number } = {
    upstream: DATABASE_SCHEMA_VERSION,
    fork: FORK_SCHEMA_VERSION,
  },
): ForkTrackState {
  const { user_version: upstream, application_id: applicationId } = readCounters(db);
  if (!Number.isSafeInteger(upstream) || upstream < 0) throw newer(upstream, ceiling.upstream);
  const fork = forkVersionOf(applicationId);
  if (fork === null)
    throw new DatabaseRefused(
      `Database application_id ${applicationId} belongs to another application; ${NOT_WRITTEN}.`,
    );
  if (applicationId !== 0) {
    if (upstream > ceiling.upstream) throw newer(upstream, ceiling.upstream);
    if (fork > ceiling.fork)
      throw new DatabaseRefused(
        `Database fork schema ${fork} is not supported by this daemon (maximum ${ceiling.fork}); use a compatible daemon without restoring older application data.`,
      );
    // The fork track runs on top of upstream's base, so its counter needs that base.
    if (fork > 0 && upstream < LEGACY_BASE)
      throw new DatabaseRefused(
        `Database schema ${upstream} does not match its fork tables (fork schema ${fork} needs schema ${LEGACY_BASE} or later); ${NOT_WRITTEN}.`,
      );
    return { kind: 'current', upstream, fork };
  }

  const present = LEGACY_MARKERS.map((marker) =>
    marker.column === undefined
      ? hasTable(db, marker.table)
      : hasTable(db, marker.table) && hasColumn(db, marker.table, marker.column),
  );
  const anyFork = present.some(Boolean);
  if (anyFork && hasTable(db, 'accounts') && hasColumn(db, 'accounts', 'command_flags'))
    throw new DatabaseRefused(
      `Database schema ${upstream} is mixed: a fork build ran on an official database, so it holds upstream's accounts.command_flags together with fork tables; ${NOT_WRITTEN}, and it needs a repair by hand.`,
    );
  if (!anyFork) {
    if (upstream > ceiling.upstream) throw newer(upstream, ceiling.upstream);
    return { kind: 'current', upstream, fork: 0 };
  }
  const mismatched = LEGACY_MARKERS.flatMap((marker, i) => {
    const expected = marker.migration <= upstream;
    if (present[i] === expected) return [];
    return [`${markerName(marker)} ${present[i] ? 'present' : 'missing'}`];
  });
  if (upstream <= LEGACY_BASE || upstream > LEGACY_CEILING || mismatched.length)
    throw new DatabaseRefused(
      `Database schema ${upstream} does not match its fork tables (${
        mismatched.length ? mismatched.join(', ') : `fork tables under schema ${upstream}`
      }); ${NOT_WRITTEN}.`,
    );
  return { kind: 'legacy', version: upstream, upstream: LEGACY_BASE, fork: upstream - LEGACY_BASE };
}

import type Database from 'better-sqlite3';
import { LEGACY_SCHEMA_BASE, LEGACY_SCHEMA_CEILING } from '@puddle/shared';

/**
 * The fork's migration counter lives in SQLite's `application_id` header word
 * (SPEC §3, "Two migration tracks"; docs/roadmap/upstream-merge.md 1.1). Its
 * high half reads "PF", its low half is the fork track's version. Zero means
 * fork track 0. Any other value belongs to something else and is refused.
 * The word sits at offset 68 of page 1, beside `user_version` at offset 60, so
 * a reader without SQLite (the Windows CLI) reads both from the same page.
 */
export const FORK_APPLICATION_BASE = 0x50460000;
const FORK_APPLICATION_SPAN = 0x10000;

/** The last migration the old single counter shared with upstream (52). */
export const LEGACY_BASE = LEGACY_SCHEMA_BASE;
/** The old single counter is frozen here (67): its 53 to 67 were fork migrations 1 to 15. */
export const LEGACY_CEILING = LEGACY_SCHEMA_CEILING;

export function forkApplicationId(version: number): number {
  if (!Number.isSafeInteger(version) || version < 0 || version >= FORK_APPLICATION_SPAN)
    throw new Error(`Fork schema ${version} cannot be written`);
  return FORK_APPLICATION_BASE + version;
}

/** The fork version an `application_id` holds, or null when another application owns the word. */
export function forkVersionOf(applicationId: number): number | null {
  if (applicationId === 0) return 0;
  const version = applicationId - FORK_APPLICATION_BASE;
  return Number.isSafeInteger(version) && version >= 0 && version < FORK_APPLICATION_SPAN
    ? version
    : null;
}

export interface RawCounters {
  /** SQLite `user_version`: upstream's counter, or the old single counter of a legacy file. */
  user_version: number;
  /** SQLite `application_id`: the fork counter's header word. */
  application_id: number;
}

/** Both header words, read without writing. */
export function readCounters(db: Database.Database): RawCounters {
  return {
    user_version: db.pragma('user_version', { simple: true }) as number,
    application_id: db.pragma('application_id', { simple: true }) as number,
  };
}

import { statSync } from 'node:fs';
import Database from 'better-sqlite3';
import { FORK_SCHEMA_VERSION } from './migrations/index.js';
import { bridgeLegacyDatabase } from './bridge.js';
import { keepLegacyCopy } from './copy.js';
import { readCounters, type RawCounters } from './counters.js';
import type { OpenStepHooks } from './steps.js';
import { DatabaseRefused, classifyDatabase, type ForkTrackState } from './tracks.js';

/**
 * The fork's seams in `openDatabase` (SPEC §3, "Two migration tracks";
 * docs/roadmap/upstream-merge.md 1.2). Upstream's own lines in db.ts stay as
 * upstream wrote them around these calls.
 */
export interface ForkOpen {
  /** Null for a missing or empty file, which a fresh open creates. */
  state: ForkTrackState | null;
  /** The header words the classification read. */
  counters: RawCounters;
}

const MAINTENANCE =
  'Host maintenance requires the current database schema; no migration was applied';

/**
 * Step 1: read both counters and classify the file on its own read-only
 * connection, closed before the read-write one opens. A read-write connection
 * that closed after a refusal would checkpoint committed log frames into the
 * main file, so the refusals of this step leave the main file's bytes as they
 * were. A legacy file is copied here, from the same read-only connection,
 * before anything writes to it.
 *
 * What stays unchanged is narrower than the files (review finding F3). The
 * read-only connection may create `-shm`, and `-wal` when none exists, and
 * cannot remove them. A refusal raised later, on the read-write connection
 * (the recheck below, or upstream's own checks in db.ts such as host
 * maintenance on another upstream counter), closes that connection, and the
 * close may checkpoint committed frames into the main file. In every case the
 * logical content and both header words stay unchanged.
 */
export function inspectForkTrack(
  file: string,
  options: { migrate?: boolean; steps?: OpenStepHooks },
): ForkOpen {
  let size: number;
  try {
    size = statSync(file).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { state: null, counters: { user_version: 0, application_id: 0 } };
    throw error;
  }
  if (size === 0) return { state: null, counters: { user_version: 0, application_id: 0 } };
  const readonly = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const counters = readCounters(readonly);
    const state = classifyDatabase(readonly);
    if (options.migrate === false) {
      // Host maintenance never bridges, copies or migrates.
      if (state.kind === 'legacy' || state.fork !== FORK_SCHEMA_VERSION)
        throw new DatabaseRefused(MAINTENANCE);
    } else if (state.kind === 'legacy')
      keepLegacyCopy(readonly, file, state.version, options.steps);
    return { state, counters };
  } finally {
    readonly.close();
  }
}

/** The old single counter of a legacy file, which upstream's ceiling check lets through. */
export function legacyVersion(open: ForkOpen): number | null {
  return open.state?.kind === 'legacy' ? open.state.version : null;
}

/**
 * Before upstream's own check on the read-write connection: the counters are
 * still the ones classified. Another process may have opened the file between
 * the two connections.
 */
export function requireUnchangedForkTrack(db: Database.Database, open: ForkOpen): void {
  const now = readCounters(db);
  if (
    now.user_version !== open.counters.user_version ||
    now.application_id !== open.counters.application_id
  )
    throw new DatabaseRefused(
      'Database schema changed while it was being opened; nothing was written.',
    );
}

/** Step 3: a legacy file is bridged in one transaction, after its copy. */
export function bridgeForkTrack(
  db: Database.Database,
  open: ForkOpen,
  hooks?: OpenStepHooks,
): void {
  const version = legacyVersion(open);
  if (version !== null) bridgeLegacyDatabase(db, version, hooks);
}

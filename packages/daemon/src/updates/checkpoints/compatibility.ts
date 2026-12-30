import {
  canAdoptHuddle,
  type DaemonRuntimeCapabilities,
  type HostReleaseCapabilities,
  type HostUpdateCheckpoint,
} from '@puddle/shared';
import { join } from 'node:path';
import {
  ceilingAdmits,
  checkpointSchema,
  describeSchema,
  schemaFits,
  type ReleaseCeiling,
} from '../../db/fork/compare.js';
import { readDatabaseFileSchema } from '../../db/fork/inspect.js';

/** Shared activation/recovery check against the exact outgoing daemon's drained state. */
export function requireCheckpointCompatibility(
  candidate: HostReleaseCapabilities,
  checkpoint: HostUpdateCheckpoint,
  roles: DaemonRuntimeCapabilities | null | undefined,
  /** The candidate's database ceiling from its fork metadata (db/fork/release.ts). */
  ceiling: ReleaseCeiling | null,
): void {
  if (
    roles &&
    (roles.version !== candidate.version ||
      roles.application.major !== candidate.application.major ||
      roles.application.minor !== candidate.application.minor)
  )
    throw new Error('Daemon runtime capabilities do not match the candidate');
  // Both counters (docs/roadmap/upstream-merge.md 1.6). A checkpoint without a
  // fork field was written by a pre-merge daemon: its number is the old single counter.
  if (!ceilingAdmits(ceiling, checkpointSchema(checkpoint.daemon)))
    throw new Error('Candidate cannot open the checkpointed application database');
  if (
    checkpoint.owners.some(
      (owner) => !candidate.supported_runtime_majors.includes(owner.protocol.major),
    )
  )
    throw new Error('Candidate cannot adopt a checkpointed runtime');
  if (
    checkpoint.owners.some(
      (owner) => owner.huddle && !canAdoptHuddle(roles, owner.huddle.capabilities),
    )
  )
    throw new Error('Candidate cannot adopt a checkpointed huddle');
}

/**
 * A checkpoint without a fork field holds an old single counter. Its number is
 * never trusted alone: the database file is classified read-only
 * (docs/roadmap/upstream-merge.md 1.5). A file with a single reading must hold
 * that same number. A file already bridged by a replacement must hold at least
 * the pair the bridge maps it to. An official file never fits a fork number.
 */
export function requireCheckpointDatabase(home: string, checkpoint: HostUpdateCheckpoint): void {
  if (checkpoint.daemon.fork_schema_version !== undefined) return;
  const expected = checkpointSchema(checkpoint.daemon);
  const actual = readDatabaseFileSchema(join(home, 'puddle.db'));
  if (
    actual.single !== undefined ? actual.single !== expected.single : !schemaFits(expected, actual)
  )
    throw new Error(
      `Checkpointed database schema ${checkpoint.daemon.schema_version} does not match the database file ${describeSchema(actual)}`,
    );
}

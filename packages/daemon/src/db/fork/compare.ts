import type Database from 'better-sqlite3';
import {
  FORK_PROTOCOL_VERSION,
  forkReleaseCapabilitiesSchema,
  hostReleaseCapabilities,
  type DatabaseSchema,
  type ForkReleaseCapabilities,
  type HostReleaseCapabilities,
} from '@puddle/shared';
import { DATABASE_SCHEMA_VERSION } from '../migrations/index.js';
import { FORK_SCHEMA_VERSION } from './migrations/index.js';
import { LEGACY_BASE, LEGACY_CEILING } from './counters.js';
import { classifyDatabase, type ForkTrackState } from './tracks.js';

/**
 * The daemon's side of the schema pair (docs/roadmap/upstream-merge.md 1.5 and
 * 1.6). The comparison rules themselves live in `@puddle/shared`
 * (installation/fork-schema.ts), shared with the Windows CLI. They are
 * re-exported here so every daemon reader takes them from one place.
 */
export {
  ceilingAdmits,
  checkpointFields,
  checkpointSchema,
  describeSchema,
  legacySchema,
  maxSchema,
  releaseCeiling,
  sameSchema,
  schemaFits,
  type DatabaseSchema,
  type ReleaseCeiling,
} from '@puddle/shared';

/** The pair this build migrates a database to. */
export const BUILD_DATABASE_SCHEMA: DatabaseSchema = {
  upstream: DATABASE_SCHEMA_VERSION,
  fork: FORK_SCHEMA_VERSION,
};

/** The pair of a classified file. A missing or empty file is schema (0, 0). */
export function schemaOfState(state: ForkTrackState | null): DatabaseSchema {
  if (state === null) return { upstream: 0, fork: 0, single: 0 };
  if (state.kind === 'legacy')
    return { upstream: LEGACY_BASE, fork: state.version - LEGACY_BASE, single: state.version };
  // An official file above 52 has no single reading: a pre-merge fork build
  // would count its 53 onwards as fork migrations and mix the two.
  return state.fork === 0 && state.upstream <= LEGACY_BASE
    ? { upstream: state.upstream, fork: 0, single: state.upstream }
    : { upstream: state.upstream, fork: state.fork };
}

/**
 * The pair of an open connection, classified without writing. A file another
 * application owns, or one whose shape does not match its counters, throws.
 */
export function readDatabaseSchema(db: Database.Database): DatabaseSchema {
  return schemaOfState(classifyDatabase(db, { upstream: Infinity, fork: Infinity }));
}

/**
 * HOST_CAPABILITIES.json keeps its strict single field for pre-merge readers.
 * It is never below 67, so a pre-merge daemon or CLI comparing it with its own
 * single counter of 53 to 67 can still move forward.
 */
export function buildHostCapabilities(version: string): HostReleaseCapabilities {
  return hostReleaseCapabilities(version, Math.max(DATABASE_SCHEMA_VERSION, LEGACY_CEILING));
}

/**
 * FORK_CAPABILITIES.json: the pair this release migrates to, and its fork protocol counter, so
 * an offline gate reads the release as two counters (docs/roadmap/fork-protocol-counter.md D4).
 */
export function buildForkCapabilities(version: string): ForkReleaseCapabilities {
  return forkReleaseCapabilitiesSchema.parse({
    format: 1,
    version,
    database: { upstream: DATABASE_SCHEMA_VERSION, fork: FORK_SCHEMA_VERSION },
    protocol: { fork: FORK_PROTOCOL_VERSION },
  });
}

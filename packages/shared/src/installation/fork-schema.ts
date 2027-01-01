import type { HostReleaseCapabilities } from './capabilities.js';
import type { ForkReleaseCapabilities } from './fork-capabilities.js';

/**
 * Database schemas as a pair of counters (docs/roadmap/upstream-merge.md 1.5
 * and 1.6). `upstream` is SQLite `user_version`, counted by upstream's
 * migrations. `fork` is the fork track's counter, kept in `application_id`.
 * Shared by the daemon and the Windows CLI so both read a schema the same way.
 *
 * `single` is set only for a state a pre-merge or official build could also
 * read by one number: an unbridged legacy fork file, or an official file at
 * 52 or below. Such a build compares that number and nothing else.
 */
export interface DatabaseSchema {
  upstream: number;
  fork: number;
  single?: number;
}

/** The last migration the old single counter shared with upstream. */
export const LEGACY_SCHEMA_BASE = 52;
/** The old single counter is frozen here: its 53 to 67 were fork migrations 1 to 15. */
export const LEGACY_SCHEMA_CEILING = 67;
/**
 * The newest upstream migration this release carries (review finding F1). A
 * single counter from 53 up to here, with `application_id` 0, may be an
 * official database as well as a legacy fork file, and a reader without SQLite
 * cannot tell them apart. The daemon's test/db/fork/compare.test.ts keeps it
 * equal to `DATABASE_SCHEMA_VERSION`, so a merge that brings upstream
 * migrations moves it.
 */
export const UPSTREAM_SCHEMA_CEILING = 56;

/** An old single counter read as its pair: n up to 52 is (n, 0), 53 to 67 is (52, n - 52). */
export function legacySchema(version: number): DatabaseSchema {
  if (!Number.isSafeInteger(version) || version < 0 || version > LEGACY_SCHEMA_CEILING)
    throw new Error(`Database schema ${version} is not a single-counter schema`);
  return version <= LEGACY_SCHEMA_BASE
    ? { upstream: version, fork: 0, single: version }
    : { upstream: LEGACY_SCHEMA_BASE, fork: version - LEGACY_SCHEMA_BASE, single: version };
}

export function schemaFits(schema: DatabaseSchema, ceiling: DatabaseSchema): boolean {
  return schema.upstream <= ceiling.upstream && schema.fork <= ceiling.fork;
}

export function maxSchema(a: DatabaseSchema, b: DatabaseSchema): DatabaseSchema {
  return { upstream: Math.max(a.upstream, b.upstream), fork: Math.max(a.fork, b.fork) };
}

export function sameSchema(a: DatabaseSchema, b: DatabaseSchema): boolean {
  return a.upstream === b.upstream && a.fork === b.fork;
}

/** A single-counter state prints as its number, any other as its pair. */
export function describeSchema(schema: DatabaseSchema): string {
  return schema.single !== undefined && schema.fork > 0
    ? String(schema.single)
    : schema.fork === 0
      ? String(schema.upstream)
      : `(${schema.upstream}, ${schema.fork})`;
}

/**
 * What a release can open. A release with `FORK_CAPABILITIES.json` states its
 * pair. One without is a pre-merge or official build, which states one number.
 */
export type ReleaseCeiling =
  { kind: 'pair'; upstream: number; fork: number } | { kind: 'single'; version: number };

export function releaseCeiling(
  host: HostReleaseCapabilities,
  fork: ForkReleaseCapabilities | null,
): ReleaseCeiling | null {
  if (fork !== null) {
    if (fork.version !== host.version)
      throw new Error('Fork capabilities do not match the release');
    return { kind: 'pair', upstream: fork.database.upstream, fork: fork.database.fork };
  }
  return host.database_schema_version === undefined
    ? null
    : { kind: 'single', version: host.database_schema_version };
}

export function describeCeiling(ceiling: ReleaseCeiling): string {
  return ceiling.kind === 'single'
    ? String(ceiling.version)
    : describeSchema({ upstream: ceiling.upstream, fork: ceiling.fork });
}

/**
 * A pair ceiling compares both counters. A single ceiling admits only a state
 * that build could read itself, by its single number. An unknown ceiling
 * admits nothing.
 */
export function ceilingAdmits(ceiling: ReleaseCeiling | null, schema: DatabaseSchema): boolean {
  if (ceiling === null) return false;
  if (ceiling.kind === 'pair') return schemaFits(schema, ceiling);
  return schema.single !== undefined && schema.single <= ceiling.version;
}

/**
 * A checkpoint's schema. One with a fork field was written by a merged build.
 * One without was written by a pre-merge build: its number is the old single
 * counter.
 */
export function checkpointSchema(record: {
  schema_version: number;
  fork_schema_version?: number | undefined;
}): DatabaseSchema {
  return record.fork_schema_version === undefined
    ? legacySchema(record.schema_version)
    : { upstream: record.schema_version, fork: record.fork_schema_version };
}

/** The checkpoint fields for a schema: a legacy state keeps the old single-counter shape. */
export function checkpointFields(schema: DatabaseSchema): {
  schema_version: number;
  fork_schema_version?: number;
} {
  return schema.single !== undefined && schema.fork > 0
    ? { schema_version: schema.single }
    : { schema_version: schema.upstream, fork_schema_version: schema.fork };
}

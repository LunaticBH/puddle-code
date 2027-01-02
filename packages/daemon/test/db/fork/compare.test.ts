import { describe, expect, it } from 'vitest';
import {
  FORK_PROTOCOL_VERSION,
  UPSTREAM_SCHEMA_CEILING,
  forkReleaseCapabilitiesSchema,
  hostReleaseCapabilities,
  type HostReleaseCapabilities,
} from '@puddle/shared';
import { DATABASE_SCHEMA_VERSION } from '../../../src/db/migrations/index.js';
import { FORK_SCHEMA_VERSION } from '../../../src/db/fork/migrations/index.js';
import { LEGACY_BASE, LEGACY_CEILING } from '../../../src/db/fork/counters.js';
import {
  BUILD_DATABASE_SCHEMA,
  buildForkCapabilities,
  buildHostCapabilities,
  ceilingAdmits,
  checkpointSchema,
  legacySchema,
  maxSchema,
  releaseCeiling,
  schemaFits,
} from '../../../src/db/fork/compare.js';

/**
 * Plan 1.5 and 1.6: every reader compares the pair (upstream, fork). A legacy
 * single counter n reads as (n, 0) up to 52 and as (52, n - 52) above it. A
 * release without fork metadata is a pre-merge or official build, and only a
 * single-counter state can fit it.
 */
const host = (database?: number): HostReleaseCapabilities =>
  hostReleaseCapabilities('9.9.9', database);

describe('database pairs', () => {
  // Review finding F1: the Windows CLI reads a single counter up to this
  // number as possibly official, so it moves with every merge of upstream migrations.
  it('names the newest upstream migration for readers without SQLite', () => {
    expect(UPSTREAM_SCHEMA_CEILING).toBe(DATABASE_SCHEMA_VERSION);
  });

  it('reads a legacy single counter as its pair', () => {
    expect(legacySchema(LEGACY_BASE - 10)).toEqual({
      upstream: LEGACY_BASE - 10,
      fork: 0,
      single: LEGACY_BASE - 10,
    });
    for (let n = LEGACY_BASE + 1; n <= LEGACY_CEILING; n++)
      expect(legacySchema(n)).toEqual({ upstream: LEGACY_BASE, fork: n - LEGACY_BASE, single: n });
    expect(() => legacySchema(LEGACY_CEILING + 1)).toThrow();
    expect(() => legacySchema(-1)).toThrow();
  });

  it('compares both counters', () => {
    const ceiling = { upstream: 56, fork: 15 };
    expect(schemaFits({ upstream: 56, fork: 15 }, ceiling)).toBe(true);
    expect(schemaFits({ upstream: 52, fork: 15 }, ceiling)).toBe(true);
    expect(schemaFits({ upstream: 57, fork: 1 }, ceiling)).toBe(false);
    expect(schemaFits({ upstream: 52, fork: 16 }, ceiling)).toBe(false);
    expect(maxSchema({ upstream: 56, fork: 3 }, { upstream: 52, fork: 15 })).toEqual({
      upstream: 56,
      fork: 15,
    });
  });

  it('reads a release ceiling from fork metadata, else from the single field', () => {
    const fork = forkReleaseCapabilitiesSchema.parse({
      format: 1,
      version: '9.9.9',
      database: { upstream: 56, fork: 15 },
    });
    expect(releaseCeiling(host(67), fork)).toEqual({ kind: 'pair', upstream: 56, fork: 15 });
    expect(releaseCeiling(host(60), null)).toEqual({ kind: 'single', version: 60 });
    expect(releaseCeiling(host(), null)).toBeNull();
    expect(() => releaseCeiling(host(67), { ...fork, version: '1.0.0' })).toThrow(
      'Fork capabilities do not match the release',
    );
  });

  it('admits a merged state only through fork metadata', () => {
    const pair = { kind: 'pair', upstream: 56, fork: 15 } as const;
    const single = { kind: 'single', version: LEGACY_CEILING } as const;
    expect(ceilingAdmits(pair, { upstream: 56, fork: 15 })).toBe(true);
    expect(ceilingAdmits(pair, legacySchema(LEGACY_CEILING))).toBe(true);
    expect(ceilingAdmits(single, { upstream: 52, fork: 15 })).toBe(false);
    expect(ceilingAdmits(single, legacySchema(LEGACY_CEILING))).toBe(true);
    expect(ceilingAdmits({ kind: 'single', version: 60 }, legacySchema(61))).toBe(false);
    expect(ceilingAdmits(null, legacySchema(LEGACY_BASE))).toBe(false);
  });

  it('reads a checkpoint with a fork field as its pair, and one without as legacy', () => {
    expect(checkpointSchema({ schema_version: 56, fork_schema_version: 15 })).toEqual({
      upstream: 56,
      fork: 15,
    });
    expect(checkpointSchema({ schema_version: LEGACY_CEILING })).toEqual(
      legacySchema(LEGACY_CEILING),
    );
    expect(() => checkpointSchema({ schema_version: LEGACY_CEILING + 1 })).toThrow();
  });
});

describe('release metadata', () => {
  it('states the pair and the fork protocol counter in fork capabilities', () => {
    expect(buildForkCapabilities('9.9.9')).toEqual({
      format: 1,
      version: '9.9.9',
      database: { upstream: DATABASE_SCHEMA_VERSION, fork: FORK_SCHEMA_VERSION },
      protocol: { fork: FORK_PROTOCOL_VERSION },
    });
    expect(FORK_PROTOCOL_VERSION).toBe(121);
    expect(BUILD_DATABASE_SCHEMA).toEqual({
      upstream: DATABASE_SCHEMA_VERSION,
      fork: FORK_SCHEMA_VERSION,
    });
  });

  it('keeps the strict single field at 67 or above for pre-merge readers', () => {
    expect(buildHostCapabilities('9.9.9').database_schema_version).toBe(
      Math.max(DATABASE_SCHEMA_VERSION, LEGACY_CEILING),
    );
  });
});

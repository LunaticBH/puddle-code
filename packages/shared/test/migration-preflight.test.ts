import { describe, expect, it } from 'vitest';
import {
  MIGRATION_PREFLIGHT_LIMITS,
  migrateSessionRequestSchema,
  migrationPreflightQuerySchema,
  migrationPreflightSchema,
} from '../src/index.js';

const fingerprint = 'a'.repeat(64);

/**
 * Migration preflight (fork protocol 52): what stopping the session's owner would
 * interrupt, with a fingerprint the migration rechecks inside its stop review.
 */
describe('migration preflight schemas', () => {
  it('accepts a listed process inventory', () => {
    const preflight = {
      busy: true,
      processes: [
        { pid: 42, term: 'agent', command: 'sleep 600', kind: 'process', elapsed_seconds: 12 },
        { pid: 43, term: 'agent', command: 'node server.js', kind: 'mcp', elapsed_seconds: null },
      ],
      omitted: 0,
      reason: null,
      fingerprint,
    };
    expect(migrationPreflightSchema.parse(preflight)).toEqual(preflight);
  });

  it('carries a reason exactly when the processes are unknown', () => {
    expect(
      migrationPreflightSchema.parse({
        busy: false,
        processes: null,
        omitted: 0,
        reason: 'unsupported_platform',
        fingerprint,
      }).reason,
    ).toBe('unsupported_platform');
    expect(() =>
      migrationPreflightSchema.parse({
        busy: false,
        processes: null,
        omitted: 0,
        reason: null,
        fingerprint,
      }),
    ).toThrow();
    expect(() =>
      migrationPreflightSchema.parse({
        busy: false,
        processes: [],
        omitted: 0,
        reason: 'inspection_failed',
        fingerprint,
      }),
    ).toThrow();
  });

  it('bounds commands and the list, and refuses unknown fields', () => {
    const entry = { pid: 1, term: 'agent', kind: 'process', elapsed_seconds: 0 };
    const base = { busy: false, omitted: 0, reason: null, fingerprint };
    expect(() =>
      migrationPreflightSchema.parse({
        ...base,
        processes: [{ ...entry, command: 'x'.repeat(MIGRATION_PREFLIGHT_LIMITS.command + 1) }],
      }),
    ).toThrow();
    expect(() =>
      migrationPreflightSchema.parse({
        ...base,
        processes: Array.from({ length: MIGRATION_PREFLIGHT_LIMITS.processes + 1 }, () => ({
          ...entry,
          command: 'x',
        })),
      }),
    ).toThrow();
    expect(() =>
      migrationPreflightSchema.parse({ ...base, processes: [], environment: {} }),
    ).toThrow();
    expect(() =>
      migrationPreflightSchema.parse({ ...base, processes: [], fingerprint: 'nothex' }),
    ).toThrow();
  });

  it('carries the optional folder trust outlook of fork 80, and only its three values', () => {
    const base = { busy: false, processes: [], omitted: 0, reason: null, fingerprint };
    for (const folder_trust of ['trusted', 'carried', 'asks'] as const)
      expect(migrationPreflightSchema.parse({ ...base, folder_trust })).toEqual({
        ...base,
        folder_trust,
      });
    // An older host sends none.
    expect(migrationPreflightSchema.parse(base)).toEqual(base);
    expect(() => migrationPreflightSchema.parse({ ...base, folder_trust: 'maybe' })).toThrow();
  });

  it('takes the target account of the folder trust outlook as an optional query', () => {
    expect(migrationPreflightQuerySchema.parse({})).toEqual({});
    expect(migrationPreflightQuerySchema.parse({ account_id: '7' })).toEqual({ account_id: 7 });
    expect(() => migrationPreflightQuerySchema.parse({ account_id: '0' })).toThrow();
    expect(() => migrationPreflightQuerySchema.parse({ account_id: 'b' })).toThrow();
    expect(() => migrationPreflightQuerySchema.parse({ account_id: '1.5' })).toThrow();
  });

  it('carries the optional refused downgrade of fork 86, asked for with permissions=1', () => {
    const base = { busy: false, processes: [], omitted: 0, reason: null, fingerprint };
    for (const skip_downgrade_refused of [true, false])
      expect(migrationPreflightSchema.parse({ ...base, skip_downgrade_refused })).toEqual({
        ...base,
        skip_downgrade_refused,
      });
    expect(migrationPreflightSchema.parse(base)).toEqual(base);
    expect(() =>
      migrationPreflightSchema.parse({ ...base, skip_downgrade_refused: 'yes' }),
    ).toThrow();
    expect(migrationPreflightQuerySchema.parse({ account_id: '7', permissions: '1' })).toEqual({
      account_id: 7,
      permissions: '1',
    });
    expect(() => migrationPreflightQuerySchema.parse({ permissions: 'true' })).toThrow();
  });

  it('takes an optional reviewed fingerprint on migrate', () => {
    expect(migrateSessionRequestSchema.parse({ account_id: 2 })).toEqual({ account_id: 2 });
    expect(
      migrateSessionRequestSchema.parse({ account_id: 2, expected_preflight: fingerprint }),
    ).toEqual({ account_id: 2, expected_preflight: fingerprint });
    expect(() =>
      migrateSessionRequestSchema.parse({ account_id: 2, expected_preflight: 'short' }),
    ).toThrow();
  });
});

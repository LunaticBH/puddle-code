import { z } from 'zod';
import { runtimeTerminalSchema } from '../../runtime/protocol.js';

export const MIGRATION_PREFLIGHT_LIMITS = { processes: 64, command: 200 } as const;

/** A sha256 the migration recomputes inside its stop review (lower-case hex). */
export const migrationPreflightFingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * One process that stopping the session's runtime owner would end: a descendant
 * of one of its live terminals. `mcp` marks a configured MCP server, which the
 * agent starts again on the other account. Puddle's own helpers are never listed.
 * `command` never holds a command line as it ran: an `mcp` entry names only its
 * executable, and a `process` entry has credential-like values redacted.
 */
export const migrationPreflightProcessSchema = z
  .object({
    pid: z.number().int().positive(),
    term: runtimeTerminalSchema.shape.term,
    command: z.string().max(MIGRATION_PREFLIGHT_LIMITS.command),
    kind: z.enum(['mcp', 'process']),
    elapsed_seconds: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type MigrationPreflightProcess = z.infer<typeof migrationPreflightProcessSchema>;

/**
 * `GET /api/sessions/:id/migrate/preflight` (protocol 28.42, SPEC §5, §6).
 * `busy` means a turn is in progress. `processes` is null exactly when `reason`
 * says why the processes could not be listed. `omitted` counts entries left out
 * past the list bound. Send `fingerprint` back as `expected_preflight` on migrate.
 */
export const migrationPreflightSchema = z
  .object({
    busy: z.boolean(),
    processes: z
      .array(migrationPreflightProcessSchema)
      .max(MIGRATION_PREFLIGHT_LIMITS.processes)
      .nullable(),
    omitted: z.number().int().nonnegative(),
    reason: z.enum(['unsupported_platform', 'runtime_unavailable', 'inspection_failed']).nullable(),
    fingerprint: migrationPreflightFingerprintSchema,
  })
  .strict()
  .refine((value) => (value.processes === null) === (value.reason !== null), {
    message: 'processes is null exactly when a reason is given',
  });
export type MigrationPreflight = z.infer<typeof migrationPreflightSchema>;

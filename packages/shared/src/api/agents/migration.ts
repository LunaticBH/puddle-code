import { z } from 'zod';
import { runtimeTerminalSchema } from '../../runtime/protocol.js';
import { limitModelSchema, type TranscriptEntry } from './transcript.js';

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
 * Whether the agent on the target account will ask whether to trust the
 * session's folder (fork protocol 80, SPEC §5, "Folder trust"): `trusted` when
 * that account already accepted it, `carried` when the switch will record the
 * source account's acceptance there, `asks` when the agent will ask and the
 * chat waits in the terminal until someone answers.
 */
export const migrationFolderTrustSchema = z.enum(['trusted', 'carried', 'asks']);
export type MigrationFolderTrust = z.infer<typeof migrationFolderTrustSchema>;

/**
 * The preflight's optional query (fork 80): `account_id` names the switch's
 * target, and the reply then carries `folder_trust` for it when the agent has
 * the question. With a target, `permissions=1` (fork 86) also asks for
 * `skip_downgrade_refused`. An older host ignores both.
 */
export const migrationPreflightQuerySchema = z.object({
  account_id: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
    .optional(),
  permissions: z.literal('1').optional(),
});

/**
 * `GET /api/sessions/:id/migrate/preflight` (fork protocol 52, SPEC §5, §6).
 * `busy` means a turn is in progress. `processes` is null exactly when `reason`
 * says why the processes could not be listed. `omitted` counts entries left out
 * past the list bound. Send `fingerprint` back as `expected_preflight` on migrate.
 * `folder_trust` (fork 80) is sent only when the request named a target account,
 * so a client that names none never receives it, and it is not part of the
 * fingerprint. `skip_downgrade_refused` (fork 86, K25 review) is sent only when
 * the request named a switch target and asked with `permissions=1`, since this
 * schema is strict and a fork 80 browser names a target without asking: true
 * when the switch would turn the session's skip-permissions off for an agent
 * that cannot put the prompts back, so migrate answers 409
 * `skip_downgrade_unsupported` before stopping anything. It is not part of the
 * fingerprint either, and migrate checks again.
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
    folder_trust: migrationFolderTrustSchema.optional(),
    skip_downgrade_refused: z.boolean().optional(),
  })
  .strict()
  .refine((value) => (value.processes === null) === (value.reason !== null), {
    message: 'processes is null exactly when a reason is given',
  });
export type MigrationPreflight = z.infer<typeof migrationPreflightSchema>;

export const CONTINUE_CAPACITY_LIMITS = { accounts: 64 } as const;

/**
 * The query of `GET /api/sessions/:id/continue-capacity` (fork 81): the model of
 * the limit the chat shows (`limit_model` of its tail's error), when it has one.
 * Any other key is refused.
 */
export const continueCapacityQuerySchema = z.strictObject({
  limit_model: limitModelSchema.optional(),
});

/**
 * `GET /api/sessions/:id/continue-capacity` (fork 81, SPEC §5, K19): how much
 * capacity each other account of the session's profile and agent has left for
 * the session's model, from what the host already holds. `model` names the
 * model whose windows counted, null when every window did (an unknown model,
 * or one the limit contradicts). `remaining_percentage` is null when the
 * capacity is not known: an account that is not signed in, or whose windows
 * are stale or unreadable. Local and SSH only.
 */
export const continueCapacitySchema = z.strictObject({
  model: limitModelSchema.nullable(),
  accounts: z
    .array(
      z.strictObject({
        account_id: z.number().int().positive(),
        remaining_percentage: z.number().min(0).max(100).nullable(),
      }),
    )
    .max(CONTINUE_CAPACITY_LIMITS.accounts),
});
export type ContinueCapacity = z.infer<typeof continueCapacitySchema>;

/**
 * What the newest entries of a conversation say about its last turn (SPEC §5,
 * "Continue prompt"): `unanswered` when the last record on the active chain is
 * the user's (a message or a tool result the agent has not answered) or an API
 * error row, `in_flight` when it is a tool call with no result after it (the
 * call still runs or waits at its permission prompt, K15) or the agent's reply
 * whose response stopped to call a tool (`TOOL_CALL_STOP_REASON`: the call's
 * record is still to come, or was too large to read), `settled` when it is any
 * other reply of the agent, a command or a marker such as the user's
 * deliberate stop, and `unknown` when nothing on the page says. The daemon and
 * the Continue on dialog decide by this one rule.
 */
export type LastTurnState = 'unanswered' | 'in_flight' | 'settled' | 'unknown';

/** Entries of the newest transcript page `lastTurnState` reads. */
export const LAST_TURN_ENTRIES = 16;

/**
 * The `stop_reason` of a reply whose response goes on to a tool call. The
 * transcript entry carries the model's own stop reason, which an agent writes
 * on every record of a response (K15 review). A missing one settles, as before.
 */
export const TOOL_CALL_STOP_REASON = 'tool_use';

export function lastTurnState(entries: readonly TranscriptEntry[]): LastTurnState {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    // A rewound branch's records are not the conversation's last turn.
    if (entry.branch === true) continue;
    switch (entry.kind) {
      case 'message':
        if (entry.role === 'user') return 'unanswered';
        return entry.stop_reason === TOOL_CALL_STOP_REASON ? 'in_flight' : 'settled';
      case 'tool_result':
      case 'error':
        return 'unanswered';
      case 'tool_call':
        return 'in_flight';
      case 'marker':
      case 'command':
        return 'settled';
      default:
        // A notice, an unknown record or one too large to read says nothing.
        continue;
    }
  }
  return 'unknown';
}

import { z } from 'zod';
import { isoTimestamp, profileId, rowId } from '../common.js';
import { fsSafeName } from '../profiles.js';

export const accountSchema = z.object({
  id: rowId,
  profile_id: profileId,
  agent_type: z.string(),
  label: z.string(),
  config_dir: z.string(),
  skip_permissions_default: z.boolean(),
  logged_in: z.boolean(),
  created_at: isoTimestamp,
});
export type Account = z.infer<typeof accountSchema>;

export const createAccountRequestSchema = z.object({
  profile_id: profileId,
  agent_type: z.string().min(1),
  label: fsSafeName,
  skip_permissions_default: z.boolean().optional(),
  /** Host path of a pre-existing agent config dir to COPY into the new
      account's puddle-owned dir (~ expands on the host). The source is
      never touched again. */
  import_dir: z.string().min(1).optional(),
});

/**
 * Account edits: the display `label` and the permissions-gate opt-in (SPEC
 * §11). Renaming changes only the label — the account's `config_dir` keeps its
 * original path so macOS keychain OAuth (bound to that path) is not broken.
 */
export const patchAccountRequestSchema = z.object({
  label: fsSafeName.optional(),
  skip_permissions_default: z.boolean().optional(),
});

/** Returned by POST /api/accounts/:id/login — attach to this PTY over the WS. */
export const loginResponseSchema = z.object({
  stream: z.string(),
  term: z.string(),
  /** Adapter guidance the login dialogue shows verbatim — e.g. how to leave a
      TUI that keeps running after sign-in (13.1, additive). */
  hint: z.string().optional(),
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

/** Token totals summed from an agent's own history. */
const agentUsageTotals = z.object({
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  cache_read_input_tokens: z.number().int().nonnegative(),
  cache_creation_input_tokens: z.number().int().nonnegative(),
  message_count: z.number().int().nonnegative(),
});

/**
 * GET /api/accounts/:id/usage. Puddle-side counts are always present; the
 * agent-derived token totals are optional (only adapters that can read their
 * own history report them — token usage is not billing data). Loose so
 * adapters can add fields without a protocol break.
 */
export const accountUsageSchema = z.looseObject({
  account_id: rowId,
  logged_in: z.boolean(),
  session_count: z.number().int().nonnegative(),
  active_session_count: z.number().int().nonnegative(),
  last_activity_at: isoTimestamp.nullable(),
  /**
   * Since 28.72 only the turns this account answered, where the agent's
   * conversations are shared between a profile's accounts (K18). Before, every
   * conversation the account could read counted as its own.
   */
  agent_usage: agentUsageTotals.nullable(),
  /**
   * Turns this account may have answered, or another account of its profile:
   * Puddle cannot tell which (28.72). Counted here for each of those accounts
   * and in no account's `agent_usage`. Absent from older daemons and for
   * agents whose history is not shared.
   */
  agent_usage_shared: agentUsageTotals.optional(),
  /**
   * When `agent_usage` was summed from the agent's history (28.56). The daemon
   * answers from its last scan and rescans behind the reply. Null before the
   * first scan has ended. Absent from older daemons and for agents that keep
   * no history.
   */
  agent_usage_at: isoTimestamp.nullable().optional(),
  /** Live per-session signal (credential-free): context-window fill and cost. */
  live_usage: z
    .object({
      captured_at: isoTimestamp,
      context_used_percentage: z.number().nullable(),
      total_cost_usd: z.number().nullable(),
      model: z.string().nullable(),
    })
    .nullable(),
  /**
   * Subscription rate-limit windows, read from the agent's own CLI (e.g.
   * `claude -p /usage`) — credential-free, fetched for logged-in accounts. A
   * window carries a 0..100 percentage and the agent's own reset phrasing
   * ("Jul 20 at 4am"), shown verbatim; the whole field is null when the data
   * could not be fetched.
   *
   * Since 28.56 the reply never waits for the agent: it carries the windows the
   * daemon last read, with `captured_at`, and a stale reading starts one
   * background read per account. The account change event follows when it
   * ends, and the next read carries the result.
   */
  subscription: z
    .object({
      windows: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          used_percentage: z.number(),
          resets: z.string().nullable(),
        }),
      ),
      /** When the agent was asked for these windows (28.56). */
      captured_at: isoTimestamp.nullable().optional(),
    })
    .nullable(),
  /**
   * Where the windows stand (28.56): `refreshing` while the agent is being
   * asked, `current` while the windows are within their time to live,
   * `unavailable` otherwise: the last ask failed (kept five minutes), or the
   * windows are older and no ask could start. Kept windows stay in
   * `subscription` with their `captured_at`. Present only for a logged-in
   * account of an agent that reports windows. Absent from older daemons.
   */
  subscription_state: z.enum(['current', 'refreshing', 'unavailable']).optional(),
});
export type AccountUsage = z.infer<typeof accountUsageSchema>;

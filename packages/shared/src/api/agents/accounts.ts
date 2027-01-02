import { z } from 'zod';
import { isoTimestamp, profileId, rowId } from '../common.js';
import { fsSafeName } from '../profiles.js';

/**
 * What peer agents may do with an account (fork 105, roadmap peer agents X7):
 * `full` may call other accounts and be started by them, `call_only` only
 * call, `start_only` only be started, `off` neither. New and existing accounts
 * take `full`, except Gemini CLI and Antigravity accounts, which take `off`
 * until the owner answers open question 4 (D11).
 */
export const PEER_ACCESS = ['full', 'call_only', 'start_only', 'off'] as const;
export const peerAccessSchema = z.enum(PEER_ACCESS);
export type PeerAccess = z.infer<typeof peerAccessSchema>;

/** The owner's note on what an account is good for, shown to peers (fork 105). */
export const PEER_NOTE_MAX_CHARS = 280;

/**
 * At most 280 characters, counted as code points, on one line: no control
 * character, so a note never breaks the lines of the peer list it is shown in.
 */
export const peerNoteSchema = z
  .string()
  .refine((text) => [...text].length <= PEER_NOTE_MAX_CHARS, {
    message: `A note can hold at most ${PEER_NOTE_MAX_CHARS} characters.`,
  })
  .refine((text) => !/\p{Cc}/u.test(text), {
    message: 'A note cannot hold a line break or another control character.',
  });

export const accountSchema = z.object({
  id: rowId,
  profile_id: profileId,
  agent_type: z.string(),
  label: z.string(),
  config_dir: z.string(),
  skip_permissions_default: z.boolean(),
  logged_in: z.boolean(),
  created_at: isoTimestamp,
  /**
   * fork 105. Absent from older daemons. Read tolerantly, so one account never
   * makes a reply unreadable: a value this build does not know allows nothing,
   * as the daemon reads its own column.
   */
  peer_access: peerAccessSchema.optional().catch('off'),
  /**
   * fork 105. Null when the owner wrote none. Absent from older daemons. Only the
   * PATCH checks its length and characters: a reply takes any string.
   */
  peer_note: z.string().nullable().optional(),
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
  /** fork 105, local/SSH. An older daemon drops it, so a client checks `PEER_SETTINGS_FEATURE`. */
  peer_access: peerAccessSchema.optional(),
  /** fork 105, local/SSH. Null or an empty note clears it. */
  peer_note: peerNoteSchema.nullable().optional(),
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

/**
 * How a login ended, as Puddle verified it (fork 83): `signed_in` once the
 * agent's own check confirms a new sign-in, `refused` when the agent's login
 * screen shows a known refusal. Carried by the `account` message and the close
 * reply, never stored.
 */
export const loginStateSchema = z.enum(['signed_in', 'refused']);
export type LoginState = z.infer<typeof loginStateSchema>;

/**
 * How long a login agent keeps running after its last viewer left without a
 * verified sign-in (fork 83). The browser step may finish after the window was
 * closed, so the daemon keeps watching for this long, then stops the agent.
 */
export const LOGIN_KEEP_OPEN_MS = 5 * 60_000;

/**
 * POST /api/accounts/:id/login/close (fork 83, local/SSH): the login dialog was
 * closed by its X, Escape or a click outside. The daemon checks the sign-in at
 * once. `login_state` is `signed_in` for a new sign-in it verified, which also
 * stops the login agent. `running` says the agent keeps running for
 * `LOGIN_KEEP_OPEN_MS` with the watch on, so opening Login again returns to it.
 */
export const loginCloseResponseSchema = z.object({
  logged_in: z.boolean(),
  login_state: loginStateSchema.nullable(),
  running: z.boolean(),
});
export type LoginCloseResponse = z.infer<typeof loginCloseResponseSchema>;

/**
 * POST /api/accounts/verify (fork 83, local/SSH): Settings, Accounts opened, so
 * the daemon checks the profile's accounts again in the background. It replies
 * at once (202) with how many checks it started. Each account is checked at
 * most once a minute, and an account whose login is running is left to its
 * login watch. Changed flags arrive as `account` messages.
 */
export const accountsVerifyRequestSchema = z.object({ profile_id: z.string().min(1) });
export const accountsVerifyResponseSchema = z.object({ checking: z.number().int().nonnegative() });
export type AccountsVerifyResponse = z.infer<typeof accountsVerifyResponseSchema>;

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
   * Since fork 82 only the turns this account answered, where the agent's
   * conversations are shared between a profile's accounts (K18). Before, every
   * conversation the account could read counted as its own.
   */
  agent_usage: agentUsageTotals.nullable(),
  /**
   * Turns this account may have answered, or another account of its profile:
   * Puddle cannot tell which (fork 82). Counted here for each of those accounts
   * and in no account's `agent_usage`. Absent from older daemons and for
   * agents whose history is not shared.
   */
  agent_usage_shared: agentUsageTotals.optional(),
  /**
   * When `agent_usage` was summed from the agent's history (fork 66). The daemon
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
   * Since fork 66 the reply never waits for the agent: it carries the windows the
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
      /** When the agent was asked for these windows (fork 66). */
      captured_at: isoTimestamp.nullable().optional(),
    })
    .nullable(),
  /**
   * Where the windows stand (fork 66): `refreshing` while the agent is being
   * asked, `current` while the windows are within their time to live,
   * `unavailable` otherwise: the last ask failed (kept five minutes), or the
   * windows are older and no ask could start. Kept windows stay in
   * `subscription` with their `captured_at`. Present only for a logged-in
   * account of an agent that reports windows. Absent from older daemons.
   */
  subscription_state: z.enum(['current', 'refreshing', 'unavailable']).optional(),
});
export type AccountUsage = z.infer<typeof accountUsageSchema>;

import { z } from 'zod';
import { agentNotificationSchema } from '../notifications.js';
import { sessionPromptSchema, sessionStatusSchema } from '../api/agents/sessions.js';
import { loginStateSchema } from '../api/agents/accounts.js';
import { historyImportSchema } from '../api/history/imports.js';
import { historyIndexCoverageSchema } from '../api/history/search.js';
import {
  HISTORY_CONTINUE_STATES,
  HISTORY_CONTINUE_STEPS,
  historyContinueProgressSchema,
} from '../api/history/continue.js';

/** Terminal ids within a stream: the agent PTY or numbered shells. */
export const termId = z.string().regex(/^(agent|shell-[0-9]+)$/);

/**
 * The homescreen's project-less PTY stream: one shell in the daemon host's
 * home directory, for cloning repositories before they become projects
 * (SPEC §11). `spawn-shell` on this stream reuses the live shell when one
 * exists rather than spawning a second.
 */
export const HOME_STREAM = 'home';

const dims = {
  cols: z.number().int().min(2).max(1000),
  rows: z.number().int().min(2).max(500),
};

/** A terminal grid as the WS messages bound it. */
export const wsTerminalSizeSchema = z.object(dims);
export type WsTerminalSize = z.infer<typeof wsTerminalSizeSchema>;

/**
 * An attach either claims the PTY's size with `cols` and `rows`, or, since
 * fork 56, observes with `observe: true` and no size. An observer gets the replay
 * and live output but never resizes the PTY, so a hidden viewer that was never
 * fitted cannot shrink it for every other viewer.
 */
const attachMessageSchema = z
  .object({
    t: z.literal('attach'),
    session: z.string(),
    term: termId,
    cols: dims.cols.optional(),
    rows: dims.rows.optional(),
    observe: z.literal(true).optional(),
    paged: z.literal(true).optional(),
    redraw: z.literal(true).optional(),
    pace: z.literal(true).optional(),
    resume: z
      .object({
        id: z.string().uuid().optional(),
        offset: z.number().int().nonnegative().optional(),
        before: z.string().uuid().optional(),
      })
      .optional(),
  })
  .refine(
    (message) =>
      message.observe
        ? message.cols === undefined && message.rows === undefined
        : message.cols !== undefined && message.rows !== undefined,
    'An attach either observes with no size or carries both cols and rows',
  );

/**
 * Live transcript subscriptions one connection may hold (fork 57). The daemon
 * refuses more, and the web client never sends more.
 */
export const TRANSCRIPT_SUBSCRIPTION_LIMIT = 16;

/** Why a followed transcript must be read again from its newest page (fork 57). */
export const transcriptResetReasonSchema = z.enum(['truncated', 'replaced', 'missing']);
export type TranscriptResetReason = z.infer<typeof transcriptResetReasonSchema>;

/**
 * Why a transcript subscription was refused (fork 57): `busy` for a limit that
 * frees up (the host's followers, or the connection's 16), `refused` for the
 * rest (an unknown session, a remote lease, a host without followers).
 */
export const transcriptUnavailableReasonSchema = z.enum(['busy', 'refused']);
export type TranscriptUnavailableReason = z.infer<typeof transcriptUnavailableReasonSchema>;

const transcriptSession = z.string().min(1).max(128);

/**
 * `session` addresses a PTY stream: a puddle session uuid, `login-<accountId>`
 * for account-login PTYs (which attach "like a session", SPEC §6), or `home`
 * (HOME_STREAM) for the homescreen shell.
 */
export const wsClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('auth'),
    token: z.string().max(128),
    resource: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  }),
  attachMessageSchema,
  z.object({
    t: z.literal('history'),
    session: z.string(),
    term: termId,
    before: z.string().uuid(),
    pages: z.number().int().min(1).max(4).optional(),
  }),
  z.object({ t: z.literal('watch-worktrees'), sessions: z.array(z.string().uuid()).max(8) }),
  z.object({ t: z.literal('received'), frame: z.number().int().positive() }),
  z.object({ t: z.literal('stdin'), session: z.string(), term: termId, data: z.string() }),
  z.object({ t: z.literal('resize'), session: z.string(), term: termId, ...dims }),
  z.object({ t: z.literal('detach'), session: z.string(), term: termId }),
  z.object({ t: z.literal('spawn-shell'), session: z.string() }),
  /** Terminate a shell PTY (never the agent term); viewers learn via `exit`. */
  z.object({ t: z.literal('kill-shell'), session: z.string(), term: termId }),
  z.object({ t: z.literal('subscribe-status') }),
  /**
   * Follow a session's transcript (fork 57): the daemon sends `transcript-changed`
   * when complete lines are appended and `transcript-reset` when what was read
   * no longer holds. Hints only: the client pulls pages from the transcript
   * route. Local and SSH connections only, at most 16 per connection.
   */
  z.object({ t: z.literal('subscribe-transcript'), session: transcriptSession }),
  z.object({ t: z.literal('unsubscribe-transcript'), session: transcriptSession }),
  /**
   * The client's resolved terminal colours (14.1): the DAEMON answers agents'
   * OSC 10/11 dynamic-colour queries from the last pair any client reported —
   * an auto-theming agent (e.g. Claude Code) queries at spawn, usually before
   * a viewer has attached, so a viewer-side answer misses it and the agent
   * falls back to dark whatever the app's theme. Sent after auth on every
   * connect and again on theme switches.
   */
  z.object({
    t: z.literal('theme'),
    fg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    bg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  }),
]);
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;

/** Server messages are validated before crossing the encrypted remote boundary. */
export const wsServerMessageSchema = z.discriminatedUnion('t', [
  /** Host-wide invalidation only; profile-scoped remote leases never receive it. */
  z.object({ t: z.literal('host-updates-changed') }),
  /** Host-wide (fork 67): this host's Shut down is stopping the services. Never sent to profile leases. */
  z.object({ t: z.literal('host-stopping'), attempt_id: z.uuid() }),
  /** Host-wide (fork 67): the announced Shut down was abandoned. Never sent to profile leases. */
  z.object({ t: z.literal('host-stopping-cancelled'), attempt_id: z.uuid() }),
  agentNotificationSchema,
  z.object({ t: z.literal('authenticated') }),
  z.object({ t: z.literal('worktrees-watched'), sessions: z.array(z.string().uuid()).max(8) }),
  z.object({ t: z.literal('worktree-changed'), session: z.string().uuid() }),
  z.object({ t: z.literal('shell-spawned'), session: z.string(), term: z.string() }),
  /**
   * `cols` and `rows` (fork 56) are the PTY's size when the daemon knows it, so a
   * viewer that has not fitted yet can show the screen at the size it was drawn.
   */
  z
    .object({
      t: z.literal('replay'),
      checkpoint: z.string().uuid().optional(),
      continued: z.literal(true).optional(),
      session: z.string(),
      term: z.string(),
      data: z.string(),
      cols: dims.cols.optional(),
      rows: dims.rows.optional(),
      before: z.string().uuid().optional(),
    })
    .refine(
      (message) => (message.cols === undefined) === (message.rows === undefined),
      'A replay carries both cols and rows or neither',
    ),
  z.object({
    t: z.literal('history'),
    session: z.string(),
    term: termId,
    id: z.string().uuid(),
    data: z.string(),
    before: z.string().uuid().optional(),
  }),
  z.object({
    t: z.literal('redraw'),
    session: z.string(),
    term: termId,
    delta: z.boolean(),
    frame: z.number().int().positive().optional(),
    splice: z
      .tuple([z.number().int().min(0).max(65536), z.number().int().min(0).max(65536)])
      .optional(),
    data: z.string().max(65536),
  }),
  z.object({
    t: z.literal('output'),
    session: z.string(),
    term: z.string(),
    data: z.string(),
    frame: z.number().int().positive().optional(),
  }),
  z.object({
    t: z.literal('status'),
    session: z.string(),
    status: sessionStatusSchema,
    last_activity_at: z.string().nullable(),
    /**
     * The session's `account_switching` (fork 77), present only while a switch is
     * in progress. A message without it says no switch is in progress.
     */
    account_switching: sessionStatusSchema.optional(),
  }),
  z.object({
    t: z.literal('renamed'),
    session: z.string(),
    title: z.string().nullable(),
    agent_title: z.string().nullable().optional(),
    osc_title: z.string().nullable().optional(),
  }),
  /**
   * The session's `pending_prompt` changed (fork 60), to status subscribers. The
   * field reads as on the session row: absent is unknown, null is none open.
   * Remote leases never receive it before roadmap chat-mode C33.
   */
  z.object({
    t: z.literal('agent-prompt'),
    session: z.string(),
    pending_prompt: sessionPromptSchema.nullable().optional(),
  }),
  z.object({ t: z.literal('exit'), session: z.string(), term: z.string(), code: z.number() }),
  // Visible errors are broadcast to status subscribers, even if their terminal is elsewhere.
  z.object({
    t: z.literal('notice'),
    level: z.enum(['error', 'warning']),
    title: z.string(),
    detail: z.string().optional(),
    session: z.string().optional(),
    term: z.string().optional(),
    /**
     * Why automatic continue did not move `session` at its usage limit (fork 77):
     * the refusal or failure on its own, without the notice's advice, so the
     * chat's limit banner can say it. Absent on every other notice and from
     * older daemons.
     */
    auto_continue_reason: z.string().max(500).optional(),
  }),
  z.object({
    t: z.literal('account'),
    account_id: z.number(),
    profile_id: z.string(),
    logged_in: z.boolean(),
    /**
     * Set when the message reports how a login ended (fork 83), so the login
     * dialog can say "Signed in" and close by itself. Absent on every other
     * account change and from older daemons. Local/SSH only.
     */
    login_state: loginStateSchema.optional(),
  }),
  z.object({
    t: z.literal('session-switched'),
    source_session: z.string(),
    target_session: z.string(),
    target_project: z.string(),
    cause: z.enum(['clear', 'resume', 'fork']),
    outcome: z.enum(['rebound', 'focused-existing']),
  }),
  z.object({ t: z.literal('sessions-changed'), project_ids: z.array(z.string()) }),
  /**
   * An import's progress (fork 87): at most four a second per import while it
   * runs, and always one with its final state. Profile-scoped, with no
   * session: local/SSH connections only, never a remote lease.
   */
  z.object({
    t: z.literal('history-import'),
    profile_id: z.string(),
    import: historyImportSchema,
  }),
  /** Once when an import that changed the profile's archive ends (fork 87). Local/SSH only. */
  z.object({ t: z.literal('history-changed'), profile_id: z.string() }),
  /**
   * The profile's history index coverage (fork 89). Local/SSH only. At most once a
   * second while the index builds, and once when its window ends.
   */
  z.object({
    t: z.literal('history-index'),
    profile_id: z.string(),
    coverage: historyIndexCoverageSchema,
  }),
  /**
   * A continue operation's state changed (fork 96). Local/SSH only. At most four
   * a second while it runs, and the final state at once. No name, chat or
   * path: the web reads the state again when the state or the step differs.
   */
  z.object({
    t: z.literal('history-continue'),
    profile_id: z.string(),
    id: z.string(),
    state: z.enum(HISTORY_CONTINUE_STATES),
    step: z.enum(HISTORY_CONTINUE_STEPS),
    progress: historyContinueProgressSchema.nullable(),
  }),
  /**
   * A followed transcript grew (fork 57): pull `after=<newer>`. At most one per
   * session per 100 ms per connection.
   */
  z.object({ t: z.literal('transcript-changed'), session: z.string() }),
  /** What was read before no longer holds (fork 57): reload the newest page. */
  z.object({
    t: z.literal('transcript-reset'),
    session: z.string(),
    reason: transcriptResetReasonSchema,
  }),
  /**
   * The one reply to each `subscribe-transcript` (fork 57), in the order they
   * were sent: the session is followed now (a repeat is kept as it is).
   */
  z.object({ t: z.literal('transcript-subscribed'), session: z.string() }),
  /** The one reply to a refused `subscribe-transcript` (fork 57): nothing is followed. */
  z.object({
    t: z.literal('transcript-unavailable'),
    session: z.string(),
    reason: transcriptUnavailableReasonSchema,
  }),
  z.object({ t: z.literal('error'), message: z.string() }),
]);
export type WsServerMessage = z.infer<typeof wsServerMessageSchema>;

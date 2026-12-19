import { z } from 'zod';
import { projectId, sessionId } from '../common.js';
import { createChatProjectRequestSchema } from '../workspace/projects.js';
import { HISTORY_ARCHIVE_LIMITS, historyArchiveUuidSchema } from './archive.js';

/**
 * Continuing an archived Claude app chat (memory and history M16b to M16d,
 * SPEC §6 "History archive"). Local and SSH only: a remote lease is refused
 * every route, the connector has no row, and the event is dropped for it.
 *
 * - `GET /api/profiles/:id/history/archive/:uuid/continue/preflight?account_id=`
 *   (28.85): what a continue of this chat with this account would meet,
 *   changing nothing. Every field is either read, or `{ state: 'unknown',
 *   reason }`. A check that failed, timed out or was stopped is never `ok`,
 *   never `trusted` and never zero.
 * - The operation (28.86): `POST .../archive/:uuid/continue` answers 202 with
 *   `historyContinueSchema`, `GET /api/profiles/:id/history/continues` the
 *   running and last ended state, `DELETE .../history/continues/:continue`
 *   cancels before the commit point, and `GET /api/projects/:id/continued`
 *   names the chat a project continues. Refusals are `HISTORY_CONTINUE_REFUSALS`.
 */

/** The minor the continue preflight arrived in. */
export const HISTORY_CONTINUE_PREFLIGHT_FEATURE = { major: 28, minor: 85 } as const;

export const HISTORY_CONTINUE_LIMITS = {
  /** Edit paths the seed pre-approves, at most this many. */
  editPaths: 16,
  /** Each edit path, in UTF-16 units. */
  editPathChars: 256,
  /** Continued projects listed, as the archive list does. */
  continued: HISTORY_ARCHIVE_LIMITS.continued,
  /** A refusal code. */
  codeChars: 64,
} as const;

/**
 * Why a field could not be read. Each is said as "Puddle could not check"
 * plus its reason.
 */
export const HISTORY_CONTINUE_UNKNOWN = [
  // An import of this profile is staged or running.
  'import_running',
  // The history worker did not start the count within 2 s.
  'history_busy',
  // The count was stopped: profile deletion or host maintenance.
  'stopped',
  // The chat file or the manifest changed while it was read.
  'archive_changed',
  // The manifest has no record of this chat, or there is no manifest.
  'not_recorded',
  // The manifest or its record did not parse, or is newer.
  'manifest_unreadable',
  // The manifest lookup passed its 500 ms deadline.
  'manifest_slow',
  // The chat projects root setting is refused, or the root lies inside the
  // Puddle home, an account folder or a .claude folder, where the start
  // refuses every chat folder.
  'root_invalid',
  // Free space could not be read, or there is no storage monitor.
  'storage_unavailable',
  // The chat's artifact folder holds more than 16,384 names.
  'too_many_artifacts',
  // Listing the artifact folder passed its 1,000 ms deadline, or the count
  // stopped before every artifact row was read.
  'artifacts_slow',
  // The artifact folder could not be listed or measured.
  'artifacts_unreadable',
  // The agent has no folder trust hooks.
  'no_trust_check',
  // The account's trust record could not be read.
  'trust_unreadable',
  // The account's trust record is over the 4 MiB read cap.
  'trust_too_large',
  // Any other history fault.
  'unavailable',
] as const;
export type HistoryContinueUnknownReason = (typeof HISTORY_CONTINUE_UNKNOWN)[number];

/**
 * `details.login` of a 409 `account_logged_out` (memory and history M16a,
 * recorded as unversioned on 28.84): the check did not answer, or answered
 * logged out.
 */
export const ACCOUNT_LOGIN_DETAILS = ['logged_out', 'unanswered'] as const;
export const accountLoginDetailSchema = z.enum(ACCOUNT_LOGIN_DETAILS);
export type AccountLoginDetail = z.infer<typeof accountLoginDetailSchema>;

const count = z.number().int().nonnegative();
const accountId = z.number().int().positive();
const unknown = z
  .object({ state: z.literal('unknown'), reason: z.enum(HISTORY_CONTINUE_UNKNOWN) })
  .strict();

/** Artifact rows by what a continue can do with them (C14). Only link rows have a kind. */
export const historyContinueArtifactsSchema = z
  .object({
    /** Link rows, by archive kind: the session pulls them. */
    to_pull: z.object({ app_artifact: count, claude_code_artifact: count, other: count }).strict(),
    /** Contents recovered from the chat, copied into the project. */
    recovered: count,
    /** Recovered contents held from another version of the chat. */
    held: count,
    /** Recovered contents over 16 MiB, left in the transcript. */
    too_large: count,
    /** Recovered contents the import did not write ("not copied"). */
    missing: count,
  })
  .strict();
export type HistoryContinueArtifacts = z.infer<typeof historyContinueArtifactsSchema>;

export const historyContinuePreflightQuerySchema = z
  .object({
    account_id: z
      .string()
      .regex(/^[1-9][0-9]{0,9}$/)
      .transform(Number)
      .refine((n) => n <= 2_147_483_647),
  })
  .strict();

export const historyContinuePreflightSchema = z
  .object({
    uuid: historyArchiveUuidSchema,
    /** The account the preflight was asked about. */
    account_id: accountId,
    /**
     * The Puddle account picked at the import that wrote this version of the
     * chat. `id: null` when the record has no id (a rebuilt manifest), the
     * account no longer exists in this profile, or its label is no longer
     * the recorded label: ids can be reused after a delete.
     */
    import_account_id: z.discriminatedUnion('state', [
      z.object({ state: z.literal('known'), id: accountId.nullable() }).strict(),
      unknown,
    ]),
    artifacts: z.discriminatedUnion('state', [
      z.object({ state: z.literal('known'), counts: historyContinueArtifactsSchema }).strict(),
      unknown,
    ]),
    /** Parts and estimated tokens to read. `complete: false` means the counts are a floor. */
    cost: z.discriminatedUnion('state', [
      z
        .object({
          state: z.literal('known'),
          parts: count,
          tokens: count,
          complete: z.boolean(),
        })
        .strict(),
      unknown,
    ]),
    /** The chosen account's own outlook for the chat projects root. */
    folder_trust: z.discriminatedUnion('state', [
      z.object({ state: z.literal('trusted') }).strict(),
      z.object({ state: z.literal('asks') }).strict(),
      unknown,
    ]),
    /** The paths the adapter's seed pre-approves, as given. A trailing `/` means a folder. */
    edit_paths: z
      .array(z.string().min(1).max(HISTORY_CONTINUE_LIMITS.editPathChars))
      .max(HISTORY_CONTINUE_LIMITS.editPaths),
    /** The launch check: `ok`, or the refusal's code and status, with `login` for `account_logged_out`. */
    launch: z.discriminatedUnion('state', [
      z.object({ state: z.literal('ok') }).strict(),
      z
        .object({
          state: z.literal('refused'),
          code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
          status: z.number().int().min(400).max(599),
          login: accountLoginDetailSchema.optional(),
        })
        .strict(),
    ]),
    /**
     * The chat projects root's volume against twice the chat file, the
     * recovered artifact files and 64 MiB. `full` with `room_bytes: null`:
     * the monitor refused without a figure.
     */
    room: z.discriminatedUnion('state', [
      z.object({ state: z.literal('ok'), required_bytes: count, room_bytes: count }).strict(),
      z
        .object({ state: z.literal('full'), required_bytes: count, room_bytes: count.nullable() })
        .strict(),
      unknown,
    ]),
    /**
     * Chat projects of this profile, still existing, recorded as continued
     * from this chat, at most `continued`, `cut` when more may exist. The
     * record is a cache: an empty list never means the chat was not continued.
     */
    continued: z.discriminatedUnion('state', [
      z
        .object({
          state: z.literal('known'),
          projects: z
            .array(
              z
                .object({
                  project_id: z.string().regex(/^[0-9a-f]{10}$/),
                  created: z.string().max(64),
                })
                .strict(),
            )
            .max(HISTORY_CONTINUE_LIMITS.continued),
          cut: z.boolean(),
        })
        .strict(),
      unknown,
    ]),
    /** True while a continue of this profile is reserved or running (28.86). */
    running: z.boolean(),
    /** An import of this profile is staged or running. */
    import_running: z.boolean(),
  })
  .strict();
export type HistoryContinuePreflight = z.infer<typeof historyContinuePreflightSchema>;

// M16c: plain constants. M16d builds the schemas below over them.

/** A continue operation's states (memory and history M16c). */
export const HISTORY_CONTINUE_STATES = ['running', 'done', 'failed', 'cancelled'] as const;

/**
 * A continue operation's steps, in order. `removing` is the last step of
 * every end other than `done` (contract V21).
 */
export const HISTORY_CONTINUE_STEPS = [
  'checking',
  'building',
  'registering',
  'recording',
  'starting',
  'removing',
] as const;

/**
 * Every `error.code` of a failed continue, met after the start answered and
 * before the commit point. `continue_failed` stands for anything unlisted.
 * `storage_full` can mean that free space was not proven.
 */
export const HISTORY_CONTINUE_END_CODES = [
  'chat_folder_exists',
  'project_exists',
  'repo_exists',
  'invalid_parent',
  'parent_missing',
  'chat_folder_forbidden',
  'history_continue_exists',
  'storage_full',
  'storage_unavailable',
  'history_path_unsafe',
  'history_archive_changed',
  'history_archive_newer',
  'not_found',
  'history_busy',
  'history_unavailable',
  'host_maintenance',
  'continue_failed',
] as const;

/**
 * Every `launch.code` of a continue whose session did not start, after the
 * commit point. A code outside the list is sent as `launch_failed`, which
 * M16d's schema adds beside it.
 */
export const HISTORY_CONTINUE_LAUNCH_CODES = [
  'agent_mode',
  'launch_options_unsupported',
  'account_env_unsupported',
  'agent_runtime_unsupported',
  'agent_not_installed',
  'account_logged_out',
  'agent_launch_failed',
  'skip_permissions_denied',
  'prompt_too_long',
  'not_found',
  'storage_full',
  'storage_unavailable',
  'foreign_account',
  'unknown_agent_type',
  'chat_project_shared',
  'account_required',
  'retention_unconfirmed',
  'host_maintenance',
  'host_shutting_down',
  'runtime_busy',
  'runtime_owned',
  'runtime_supervisor_unavailable',
  'runtime_boot_unknown',
  'runtime_memory_unavailable',
  'runtime_launch_failed',
  'runtime_launch_unconfirmed',
] as const;

// The continue operation on the wire (memory and history M16d).

/** The minor the continue operation arrived in. */
export const HISTORY_CONTINUE_FEATURE = { major: 28, minor: 86 } as const;

/** `POST /api/profiles/:id/history/archive/:uuid/continue`'s body, and nothing else. */
export const historyContinueStartRequestSchema = z.strictObject({
  name: createChatProjectRequestSchema.shape.name,
  account_id: accountId,
});
export type HistoryContinueStartRequest = z.infer<typeof historyContinueStartRequestSchema>;

const continueId = z.string().regex(/^[0-9a-f]{16}$/);
const status = z.number().int().min(400).max(599);

/** The build's newest numbers, while the step is `building` (V8). Numbers only. */
export const historyContinueProgressSchema = z.strictObject({
  bytes_read: count,
  bytes_total: count,
  /** Part files written whole so far, 0 until the first (V17). */
  parts: count,
});
export type HistoryContinueProgress = z.infer<typeof historyContinueProgressSchema>;

/**
 * A continue operation's state. Strict, like `HistoryImport`: a later field
 * is a parse failure in an older client, so one is sent only to a client
 * that asked for it. `launch.state: 'started'` means a session row exists
 * and its launch returned, never that the first message reached the agent.
 */
export const historyContinueSchema = z
  .strictObject({
    id: continueId,
    uuid: historyArchiveUuidSchema,
    name: createChatProjectRequestSchema.shape.name,
    account_id: accountId,
    state: z.enum(HISTORY_CONTINUE_STATES),
    step: z.enum(HISTORY_CONTINUE_STEPS),
    /** The build's figures, once it ended. */
    built: z.strictObject({ parts: count, tokens: count }).nullable(),
    progress: historyContinueProgressSchema.nullable(),
    /** Set only once the project is registered, the commit point. */
    project_id: projectId.nullable(),
    session_id: sessionId.nullable(),
    launch: z
      .discriminatedUnion('state', [
        z.strictObject({ state: z.literal('started') }),
        z.strictObject({
          state: z.literal('not_started'),
          code: z.enum([...HISTORY_CONTINUE_LAUNCH_CODES, 'launch_failed']),
          status,
          login: accountLoginDetailSchema.optional(),
        }),
      ])
      .nullable(),
    error: z.strictObject({ code: z.enum(HISTORY_CONTINUE_END_CODES), status }).nullable(),
    /** A folder this continue made could not be removed and stays (C10). */
    folder_left: z.boolean(),
    started_at: z.string().datetime(),
    ended_at: z.string().datetime().nullable(),
  })
  .superRefine((state, ctx) => {
    const broken = (message: string) => ctx.addIssue({ code: 'custom', message });
    const running = state.state === 'running';
    if (running !== (state.ended_at === null)) broken('only a running continue has no end');
    if (running && state.error !== null) broken('a running continue has no error');
    if (state.state === 'done') {
      if (state.project_id === null) broken('a done continue has its project');
      if (state.built === null) broken('a done continue has its build');
      if (state.error !== null) broken('a done continue has no error');
      if (state.launch === null) broken('a done continue has its launch');
    } else if (state.launch !== null) broken('only a done continue has a launch');
    if (state.state === 'failed') {
      if (state.error === null) broken('a failed continue has its error');
      if (state.project_id !== null) broken('a failed continue has no project');
    }
    if (state.state === 'cancelled') {
      if (state.error !== null) broken('a cancelled continue has no error');
      if (state.project_id !== null) broken('a cancelled continue has no project');
    }
    if (state.session_id !== null && state.launch === null)
      broken('a session comes only with a launch');
    if (state.launch?.state === 'started' && state.session_id === null)
      broken('a started launch has its session');
    if (state.folder_left && state.state !== 'failed' && state.state !== 'cancelled')
      broken('only a failed or cancelled continue leaves a folder');
    if (state.progress !== null && !(running && state.step === 'building'))
      broken('progress only while it builds');
  });
export type HistoryContinue = z.infer<typeof historyContinueSchema>;

/** `GET /api/profiles/:id/history/continues`: the profile's running and last ended continue. */
export const historyContinueListSchema = z.strictObject({
  running: historyContinueSchema.nullable(),
  last: historyContinueSchema.nullable(),
});
export type HistoryContinueList = z.infer<typeof historyContinueListSchema>;

/**
 * `GET /api/projects/:id/continued`: the chat a project continues, from its
 * whole `history/source.json`, or null. Never its title.
 */
export const historyContinuedSchema = z.strictObject({
  continued: z
    .strictObject({ uuid: historyArchiveUuidSchema, built_at: z.string().datetime() })
    .nullable(),
});
export type HistoryContinued = z.infer<typeof historyContinuedSchema>;

const refusal = (status: number) => Object.freeze({ status });

/**
 * Every code an HTTP refusal of the preflight, the start, the state, the
 * cancel or the continued read can carry, with its status. Each comes before
 * the first write. Codes any API route can answer (the bearer and origin
 * guards, 500 `internal`) are not listed. A code met only after the start
 * answered is an end or launch code, never a refusal.
 */
export const HISTORY_CONTINUE_REFUSALS: Readonly<Record<string, Readonly<{ status: number }>>> =
  Object.freeze({
    profile_scope: refusal(403),
    not_found: refusal(404),
    invalid_id: refusal(400),
    invalid_chat: refusal(400),
    invalid_query: refusal(400),
    invalid_request: refusal(400),
    request_too_large: refusal(413),
    invalid_continue: refusal(400),
    foreign_account: refusal(400),
    unknown_agent_type: refusal(400),
    continue_unsupported: refusal(409),
    history_continue_running: refusal(409),
    history_import_running: refusal(409),
    history_continue_committed: refusal(409),
    history_continue_unrecorded: refusal(409),
    continue_too_many_artifacts: refusal(409),
    project_exists: refusal(409),
    repo_exists: refusal(409),
    /** With `details.leftover: true` for a folder an earlier continue left. */
    chat_folder_exists: refusal(409),
    invalid_parent: refusal(400),
    chat_folder_forbidden: refusal(400),
    chat_folder_too_long: refusal(400),
    storage_full: refusal(507),
    storage_unavailable: refusal(503),
    continue_room_unknown: refusal(503),
    history_archive_changed: refusal(503),
    history_path_unsafe: refusal(409),
    history_unavailable: refusal(503),
    host_maintenance: refusal(503),
    account_env_unsupported: refusal(409),
    agent_runtime_unsupported: refusal(409),
    agent_not_installed: refusal(424),
    /** With `details.login`. */
    account_logged_out: refusal(409),
    agent_launch_failed: refusal(409),
  });

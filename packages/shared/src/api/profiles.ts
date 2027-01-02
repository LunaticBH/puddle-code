import { z } from 'zod';
import { isoTimestamp, profileId } from './common.js';

/** Filesystem-safe: profile names become directory names under ~/.puddle/profiles/. */
export const fsSafeName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'letters, digits, dot, underscore and hyphen only');

/** Default branch prefix for a new profile; editable per profile in settings. */
export const DEFAULT_BRANCH_PREFIX = 'puddle/';

/** Where the repo's standing rules are spliced into the onboarding template. */
export const RULES_TOKEN = '{{rules}}';

/**
 * Built-in launch text for a freshly created worktree (SPEC §4), used when the
 * profile has not set `onboardingTemplate`. `{{rules}}` is replaced with the
 * repo's user-authored standing rules. Editable per profile in Settings →
 * Sessions, where it may also be cleared to an empty preamble.
 */
export const DEFAULT_ONBOARDING_TEMPLATE = `This is a freshly created git worktree for this task. Before starting, set up the environment as appropriate by reading any setup rules (see below) and inspecting the codebase. If the user states a rule for all future worktrees, write the complete updated rules to \`.puddle/onboarding-notes.md\` in this worktree. Setup rules:${RULES_TOKEN}`;

/** Built-in launch text for joining an existing/shared worktree (SPEC §4). */
export const DEFAULT_CONCURRENT_TEMPLATE = `You are joining an existing branch and worktree that other agents may be working in; files and git status may change concurrently.`;

/**
 * Built-in launch text sent when a session is resumed after an INTERRUPTION —
 * a daemon restart or a machine reboot (SPEC §4). Any processes the agent had
 * started are gone, so the default asks it to re-verify its environment.
 * Editable per profile in Settings → Sessions; an empty string sends nothing.
 */
export const DEFAULT_RESTART_TEMPLATE = `This session has been resumed. Your work and processes may or may not have been survived, and you may or may not have unfinished tasks. Please continue working or waiting as appropriate.`;

/**
 * The variables a `tabTitleTemplate` may interpolate (`${name}` style), in the
 * order the settings UI lists them. Each maps a token to a one-line description
 * of what it resolves to for a session (SPEC §4). The renderer lives in the web
 * package; this list is the shared source the settings editor documents.
 */
export const TAB_TITLE_VARIABLES = [
  ['name', 'the resolved display name: user rename, else agent name, else sequence, else id'],
  ['title', 'the user rename override only (empty when unset)'],
  ['agentName', "the agent's own session name (empty when the agent has not named it)"],
  ['sequence', 'the terminal-title name the process set (empty when it set none)'],
  ['branch', 'the git branch'],
  ['cwd', "the worktree directory's name"],
  ['id', 'the first 8 characters of the session id'],
  ['status', 'the session status (running, waiting_input, …)'],
  ['agent', 'the agent type (empty for terminal sessions)'],
  ['separator', 'an em dash that appears only between two non-empty neighbours'],
] as const;

/**
 * Default tab-title template (SPEC §4). `${name}` is the smart fallback chain,
 * so the default reproduces the historical display name; users override this per
 * profile to add decoration (e.g. `${branch}${separator}${name}`).
 */
export const DEFAULT_TAB_TITLE_TEMPLATE = '${name}';

/**
 * The colour keys a profile icon may use (SPEC §11): theme-aware tokens the web
 * maps to `text-*` classes, so the glyph recolours with the theme and adds no
 * raw colours. `null`/absent → the default heading colour.
 */
export const PROFILE_ICON_COLOURS = [
  'navy',
  'gold',
  'blue',
  'green',
  'red',
  'violet',
  'cyan',
] as const;

/**
 * Retention floor for agent transcripts, in days (SPEC §5). Every account of a
 * profile reads one shared conversation store, so the agent's own cleanup in
 * any account deletes the shared copy. Puddle raises each account's setting to
 * at least this many days. 36500 is Puddle's own cap, not the agent's.
 */
export const DEFAULT_TRANSCRIPT_RETENTION_DAYS = 3650;
export const MAX_TRANSCRIPT_RETENTION_DAYS = 36500;

/**
 * The continue message a switch sends when `autoContinueTemplate` is absent
 * (SPEC §5). Neutral, what a person types after a limit: the agent is not told
 * about accounts or limits.
 */
export const DEFAULT_AUTO_CONTINUE_TEMPLATE = 'Continue.';

/**
 * Earlier defaults, byte for byte. "Reset to default" saves the default's text,
 * so a profile may hold one literally. It reads as the current default, so
 * only a message the owner wrote himself is kept.
 */
const RETIRED_AUTO_CONTINUE_TEMPLATES: readonly string[] = [
  'This session moved to another account because the previous one reached its usage limit. Continue from where you stopped.',
];

/** The continue message in effect for a stored `autoContinueTemplate`. */
export function continueTemplate(stored: string | undefined): string {
  return stored === undefined || RETIRED_AUTO_CONTINUE_TEMPLATES.includes(stored)
    ? DEFAULT_AUTO_CONTINUE_TEMPLATE
    : stored;
}

/**
 * Why a continue message cannot be sent, or null when it can. The message is
 * the agent's final command-line argument, so text whose first non-blank
 * character is `-` could be read as an option. The daemon refuses it when the
 * setting is saved and again before a migration stops anything.
 */
export function continuePromptRefusal(text: string): string | null {
  return text.trimStart().startsWith('-')
    ? 'A continue prompt cannot start with "-". Reword it so the agent does not read it as an option.'
    : null;
}

/** Where new chat projects go when the profile names no `chatProjectsRoot` (SPEC §11). */
export const DEFAULT_CHAT_PROJECTS_ROOT = '~/puddle-chats';

/**
 * Why a chat projects root cannot be used, or null when it can. The daemon
 * expands `~` against its own home, so the browser accepts only `~`, `~/…`,
 * an absolute POSIX path or an absolute Windows path, and refuses control
 * characters. Checked when the setting is saved and again on creation.
 */
export function chatProjectsRootRefusal(text: string): string | null {
  if (text.length === 0 || text.length > 4096)
    return 'The chat folder must be a path of at most 4,096 characters.';
  if (/\p{Cc}/u.test(text)) return 'The chat folder cannot hold control characters.';
  const absolute =
    text === '~' ||
    /^~[/\\]/.test(text) ||
    text.startsWith('/') ||
    /^[A-Za-z]:[/\\]/.test(text) ||
    text.startsWith('\\\\');
  return absolute
    ? null
    : 'The chat folder must be an absolute path or start with ~/ for the host home.';
}

/** The owner settings of peer agents (fork 105, roadmap peer agents X7). */
export const PEER_SETTINGS_FEATURE = { fork: 105 } as const;

/**
 * The optional limits of peer agents (roadmap 3.6). Puddle sets none by
 * default (D25): an unset limit is absent and means no limit. A set limit is a
 * whole number of 1 or more, with no upper bound of Puddle's own.
 * `maxAskDeadline` is in minutes.
 */
export const PEER_LIMIT_KEYS = [
  'maxDepth',
  'maxChildren',
  'maxLive',
  'maxStartsPerDay',
  'maxMovesPerDay',
  'maxAsksPerDay',
  'maxStartsPer10Min',
  'maxOpenAsks',
  'maxAskDeadline',
] as const;
export type PeerLimitKey = (typeof PEER_LIMIT_KEYS)[number];

const peerLimit = z.number().int().min(1);

/**
 * A valid set of `peerLimits`: what a settings PATCH can produce. `neverSkip`
 * ("never skip permission questions in chats a peer started") is not a limit.
 * Stored settings are read with the tolerant `storedPeerLimitsSchema` instead.
 */
export const peerLimitsSchema = z.object({
  maxDepth: peerLimit.optional(),
  maxChildren: peerLimit.optional(),
  maxLive: peerLimit.optional(),
  maxStartsPerDay: peerLimit.optional(),
  maxMovesPerDay: peerLimit.optional(),
  maxAsksPerDay: peerLimit.optional(),
  maxStartsPer10Min: peerLimit.optional(),
  maxOpenAsks: peerLimit.optional(),
  maxAskDeadline: peerLimit.optional(),
  neverSkip: z.boolean().default(false),
});
export type PeerLimits = z.infer<typeof peerLimitsSchema>;

const storedPeerLimit = peerLimit.optional().catch(undefined);

/**
 * The stored `peerLimits`, read tolerantly. Only a settings PATCH validates a
 * value strictly. A key or a value this build cannot take, such as one a newer
 * host stored before a rollback, is dropped rather than refused, so it never
 * makes the profile unreadable: a limit reads as unset (no limit), `neverSkip`
 * as false, and a `peerLimits` that is not an object as the defaults.
 */
const storedPeerLimitsSchema = z
  .object({
    maxDepth: storedPeerLimit,
    maxChildren: storedPeerLimit,
    maxLive: storedPeerLimit,
    maxStartsPerDay: storedPeerLimit,
    maxMovesPerDay: storedPeerLimit,
    maxAsksPerDay: storedPeerLimit,
    maxStartsPer10Min: storedPeerLimit,
    maxOpenAsks: storedPeerLimit,
    maxAskDeadline: storedPeerLimit,
    neverSkip: z.boolean().default(false).catch(false),
  })
  .default({ neverSkip: false })
  .catch({ neverSkip: false });

/**
 * `peerLimits` in a settings PATCH: only the fields it names change. `null`
 * clears a limit and an absent field keeps it. Strict, so a misspelt limit is
 * refused rather than dropped.
 */
export const peerLimitsUpdateSchema = z.strictObject({
  maxDepth: peerLimit.nullable().optional(),
  maxChildren: peerLimit.nullable().optional(),
  maxLive: peerLimit.nullable().optional(),
  maxStartsPerDay: peerLimit.nullable().optional(),
  maxMovesPerDay: peerLimit.nullable().optional(),
  maxAsksPerDay: peerLimit.nullable().optional(),
  maxStartsPer10Min: peerLimit.nullable().optional(),
  maxOpenAsks: peerLimit.nullable().optional(),
  maxAskDeadline: peerLimit.nullable().optional(),
  neverSkip: z.boolean().optional(),
});
export type PeerLimitsUpdate = z.infer<typeof peerLimitsUpdateSchema>;

/** The stored limits after an update: null removes a limit, absent keeps it. */
export function mergePeerLimits(current: PeerLimits, update: PeerLimitsUpdate): PeerLimits {
  const next: PeerLimits = { ...current };
  for (const key of PEER_LIMIT_KEYS) {
    const value = update[key];
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  if (update.neverSkip !== undefined) next.neverSkip = update.neverSkip;
  return next;
}

const peerLimitsPatchSchema = z.object({ peerLimits: peerLimitsUpdateSchema });

/**
 * A settings PATCH applied to the stored settings (SPEC §11): each key the
 * patch names replaces the stored one, except `peerLimits`, which is merged
 * field by field (`mergePeerLimits`). The daemon's settings route and store
 * both use it, so the rule lives in one place.
 */
export function mergeProfileSettingsPatch(
  previous: ProfileSettings,
  patch: Record<string, unknown>,
): z.ZodSafeParseResult<ProfileSettings> {
  if (!('peerLimits' in patch)) return profileSettingsSchema.safeParse({ ...previous, ...patch });
  const update = peerLimitsPatchSchema.safeParse({ peerLimits: patch.peerLimits });
  if (!update.success)
    return { success: false, error: update.error as unknown as z.ZodError<ProfileSettings> };
  return profileSettingsSchema.safeParse({
    ...previous,
    ...patch,
    peerLimits: mergePeerLimits(previous.peerLimits, update.data.peerLimits),
  });
}

export const profileSchema = z.object({
  id: profileId,
  name: fsSafeName,
  branch_prefix: z.string(),
  /** Lucide icon name (kebab-case, e.g. `rocket`); null → the default person glyph. */
  icon: z.string().nullable().default(null),
  /** A `PROFILE_ICON_COLOURS` key or six-digit hex colour; null → the default colour. */
  icon_colour: z.string().nullable().default(null),
  created_at: isoTimestamp,
});
export type Profile = z.infer<typeof profileSchema>;

export const createProfileRequestSchema = z.object({
  name: fsSafeName,
  branch_prefix: z.string().max(64).optional(),
});

/**
 * PATCH /api/profiles/:id — update the display `name` and/or the `branch_prefix`.
 * Both are optional (send only what changes). The name is a display label and
 * keys nothing on disk (dirs are id-keyed), so it is freely editable; it stays
 * `fsSafeName`-constrained and unique across profiles (a clash returns 409).
 */
export const patchProfileRequestSchema = z.object({
  name: fsSafeName.optional(),
  branch_prefix: z.string().max(64).optional(),
  /** Set/clear the profile's lucide icon (kebab-case name); null clears it. */
  icon: z.string().max(64).nullable().optional(),
  /** Set/clear the icon colour (a palette key or six-digit hex); null clears it. */
  icon_colour: z.string().max(32).nullable().optional(),
});

/** One kind's new-session seed (all optional — absent falls back to built-ins). */
const sessionSeedSchema = z.looseObject({
  baseBranch: z.string().optional(),
  separateBranch: z.boolean().optional(),
  separateWorktree: z.boolean().optional(),
});
export const sessionDefaultsSchema = z.looseObject({
  agent: sessionSeedSchema.optional(),
  terminal: sessionSeedSchema.optional(),
});
export type SessionDefaults = z.infer<typeof sessionDefaultsSchema>;

/**
 * Profile-scope settings JSON. Loose: later phases add keys (default account,
 * notifications, …) without a daemon migration. Phase 1 validates only the gate.
 */
export const profileSettingsSchema = z.looseObject({
  /** Host identity for this profile on this daemon; deliberately excluded from sync. */
  hostIcon: z.string().max(64).nullable().optional(),
  hostColour: z
    .union([z.enum(PROFILE_ICON_COLOURS), z.string().regex(/^#[0-9a-fA-F]{6}$/)])
    .nullable()
    .optional(),
  allowSkipPermissions: z.boolean().default(false),
  /**
   * Captured session environment (SPEC §4): whether this profile's session
   * shells carry the capture hook and whether captured vars are re-injected at
   * PTY spawn. Off pauses the whole feature; stored maps are kept untouched.
   */
  captureSessionEnv: z.boolean().default(true),
  /**
   * App shortcuts win over a focused terminal (SPEC §11, 14.2): chords bound
   * to registered actions — ⌃⇥ tab cycling, ⌘K — reach the app instead of
   * being eaten by xterm and sent to the PTY. Off, the terminal receives
   * every key it handles. Per profile: which keys your muscle memory owns is
   * a fact about you, not about the browser you happen to be in.
   */
  terminalAppShortcuts: z.boolean().default(true),
  /**
   * Launch-text templates (SPEC §4). A key that is ABSENT falls back to the
   * daemon's built-in default; an EMPTY string is an intentional empty preamble.
   * `onboardingTemplate` (freshly created worktree) supports a `{{rules}}` token
   * where the repo's onboarding notes are injected; `concurrentTemplate` is used
   * when a session joins an existing/shared worktree; `restartTemplate` is sent
   * when a session is resumed after a daemon restart or machine reboot.
   */
  onboardingTemplate: z.string().optional(),
  concurrentTemplate: z.string().optional(),
  restartTemplate: z.string().optional(),
  /**
   * How a session's tab/label is composed from its parts (SPEC §4). A template
   * string interpolating `${…}` variables (see `TAB_TITLE_VARIABLES`); ABSENT
   * falls back to `DEFAULT_TAB_TITLE_TEMPLATE` (`${name}`), reproducing the
   * historical display name. Empty renders (all chosen variables blank) fall
   * back to the session-id prefix, so a tab is never nameless.
   */
  tabTitleTemplate: z.string().optional(),
  /**
   * The user's drag-order of projects on the homescreen (project ids). Projects
   * absent from this list — newly created ones — sort to the top. The right
   * sidebar's cross-project grouping inherits this order (SPEC §11, §12).
   */
  projectOrder: z.array(z.string()).optional(),
  /**
   * Seed defaults for the new-session modal, per kind (SPEC §11). An absent
   * key falls back to the built-ins — since 2026-08-03 both kinds share the
   * base branch's directory. `baseBranch` absent or empty means the
   * repository's default base branch. The modal still enforces that a
   * separate branch always gets its own directory.
   */
  sessionDefaults: sessionDefaultsSchema.optional(),
  /**
   * Per-profile keyboard-shortcut overrides (SPEC §11): action-id → canonical
   * binding string (e.g. `meta+shift+KeyE`). Absent keys use the app default;
   * the web owns the action registry and the binding format.
   */
  hotkeys: z.record(z.string(), z.string()).optional(),
  /**
   * Minimum transcript retention in days for every account of this profile
   * (SPEC §5). Puddle raises an account's own setting (Claude Code's
   * `cleanupPeriodDays`) to this floor and leaves a higher value alone.
   */
  transcriptRetentionDays: z
    .number()
    .int()
    .min(1)
    .max(MAX_TRANSCRIPT_RETENTION_DAYS)
    .default(DEFAULT_TRANSCRIPT_RETENTION_DAYS),
  /**
   * One shared agent config for every account of this profile (SPEC §5,
   * "Shared profile config"). Off by default, because it changes what the
   * agent sees in every session. Turning it on seeds the profile's shared
   * folder and copies its files into each account.
   */
  sharedAgentConfig: z.boolean().default(false),
  /**
   * The past-chat search skill (memory and history M12a, fork protocol 92). On by
   * default and synced between machines, whatever shared agent config says.
   * Off means no history grant, no route file and, from M14a, no skill copy
   * for the profile's interactive Claude sessions. Read in the daemon only by
   * `historySkillEnabled` (`history/skill-setting.ts`).
   */
  historySkill: z.boolean().default(true),
  /**
   * Auto-continue (SPEC §5, fork protocol 53): when a session reaches its
   * account's usage limit, move it to the other account of the profile with
   * the most remaining capacity. Off by default and host-local, not synced.
   */
  autoContinue: z.boolean().default(false),
  /**
   * The message the moved session receives. ABSENT, or a retired default,
   * falls back to `DEFAULT_AUTO_CONTINUE_TEMPLATE` (`continueTemplate`), and an
   * empty string sends none. Not refined
   * here, so a value an older host stored never makes the profile unreadable:
   * the settings route and the migration refuse it with `continuePromptRefusal`.
   */
  autoContinueTemplate: z.string().optional(),
  /**
   * Peer agents (fork 105, roadmap peer agents X7): whether chats of this profile
   * may start and use chats on its other accounts. Off by default. Host-local,
   * never synced, exported or imported, as `autoContinue` is: it acts on this
   * host's accounts. Nothing grants peer authority yet (X10).
   */
  peerControl: z.boolean().default(false),
  /**
   * The optional limits of peer agents and `neverSkip` (fork 105). Host-local like
   * `peerControl`. Every limit starts unset, which means no limit (D25). A PATCH
   * changes only the fields it names (`mergeProfileSettingsPatch`), and it is
   * the only path that refuses a value: a stored value is read tolerantly.
   */
  peerLimits: storedPeerLimitsSchema,
  /**
   * Where new chat projects are created (fork 65, SPEC §11). ABSENT falls back to
   * `DEFAULT_CHAT_PROJECTS_ROOT`. A host path, so it is host-local and never
   * synced. Not refined here, like `autoContinueTemplate`: the settings route
   * and creation refuse an unusable value with `chatProjectsRootRefusal`.
   */
  chatProjectsRoot: z.string().optional(),
});
export type ProfileSettings = z.infer<typeof profileSettingsSchema>;

export const patchProfileSettingsRequestSchema = z.record(z.string(), z.unknown());

/**
 * `DELETE /api/profiles/:id` (fork 87, SPEC §6): `history=delete` confirms that
 * the profile's conversations go with it. Without it a profile whose
 * transcript store or Claude app archive is not empty is refused with 409
 * `profile_has_history` and these details. An older host ignores the query.
 */
export const deleteProfileQuerySchema = z
  .object({ history: z.literal('delete').optional() })
  .strict();
export type DeleteProfileQuery = z.infer<typeof deleteProfileQuerySchema>;

/** The details of 409 `profile_has_history` (fork 87). Counts only. */
export const profileHistoryCountsSchema = z
  .object({
    /** Agent conversations of the profile: its catalogue, or its transcript store's files. */
    conversations: z.number().int().nonnegative(),
    /** Chats in the profile's Claude app archive. */
    archived_chats: z.number().int().nonnegative(),
    /**
     * Present when a bounded walk stopped with entries unread, or when
     * something other than a folder stands where the archive goes: the counts
     * are a floor.
     */
    partial: z.literal(true).optional(),
    /**
     * Present when a Claude app import is staged, uploading or running for the
     * profile (X3). Deletion then asks whatever the counts say.
     */
    importing: z.literal(true).optional(),
  })
  .strict();
export type ProfileHistoryCounts = z.infer<typeof profileHistoryCountsSchema>;

/**
 * The reply of `DELETE /api/profiles/:id` when the profile is deleted but some
 * of its files could not be removed yet (fork 87, X3): 200 with this body. A
 * deletion that removed every file answers 204 as before. The files left are
 * kept under a private name in the profiles folder, never listed or counted as
 * a profile, and removed at the next profile deletion or host purge.
 */
export const deleteProfileResponseSchema = z.object({ files_left: z.literal(true) }).strict();
export type DeleteProfileResponse = z.infer<typeof deleteProfileResponseSchema>;

/**
 * Untitled drafts (protocol 10.3, SPEC §8): worktree-AGNOSTIC scratch files a
 * pane's blank-strip double-click creates, held in the profile's own
 * `profiles/<id>/untitled/` directory until an explicit save-as places them
 * into a worktree. The name pattern doubles as the traversal guard.
 */
export const untitledNameSchema = z.string().regex(/^untitled-\d+\.md$/);

export const createUntitledResponseSchema = z.object({ name: untitledNameSchema });
export type CreateUntitledResponse = z.infer<typeof createUntitledResponseSchema>;

export const untitledFileResponseSchema = z.object({
  name: untitledNameSchema,
  content: z.string(),
  mtime_ms: z.number(),
});
export type UntitledFileResponse = z.infer<typeof untitledFileResponseSchema>;

export const putUntitledRequestSchema = z.object({ content: z.string() });
export type PutUntitledRequest = z.infer<typeof putUntitledRequestSchema>;

export const putUntitledResponseSchema = z.object({ mtime_ms: z.number() });
export type PutUntitledResponse = z.infer<typeof putUntitledResponseSchema>;

import { z } from 'zod';
import { isoTimestamp, projectId, rowId, sessionId } from '../common.js';
import { huddleIdSchema } from '../huddle/values.js';
import { migrationPreflightFingerprintSchema } from './migration.js';
import { AGENT_EFFORTS, agentEffortSchema, agentModelSchema } from './launch-options.js';
import {
  AGENT_PROMPT_LIMITS,
  agentPromptInputDigestSchema,
  agentPromptPreviewSchema,
} from './agent-signal.js';

/**
 * The one permission prompt the agent's runtime owner reports as open (fork 60,
 * roadmap chat-mode C23). The daemon holds it in memory only. `id` is the
 * owner's own, since the hook payload names no tool call. `notice` offers no
 * answer: a dialog waits but its description was lost or late, or it was just
 * answered from the chat and may still be on screen (then it keeps the tool
 * name and digest, but no preview). A kind a later
 * daemon adds reads as `notice`, which offers no answer, so it fails closed.
 * The owner's segment and screen fingerprint stay private to the host.
 */
export const sessionPromptSchema = z.object({
  id: z.uuid(),
  opened_at: isoTimestamp,
  kind: z.enum(['permission', 'notice']).catch('notice'),
  tool_name: z.string().min(1).max(AGENT_PROMPT_LIMITS.toolBytes).optional(),
  input_sha256: agentPromptInputDigestSchema.optional(),
  input_bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  preview: agentPromptPreviewSchema,
});
export type SessionPrompt = z.infer<typeof sessionPromptSchema>;

/**
 * The plain answers to a permission prompt (fork 61, roadmap chat-mode C24). The
 * runtime owner types the dialog's own "Yes" or "No" option. "Yes, and don't
 * ask again" is never offered, since it saves a lasting rule.
 */
export const promptAnswerChoiceSchema = z.enum(['approve', 'deny']);
export type PromptAnswerChoice = z.infer<typeof promptAnswerChoiceSchema>;

/** `POST /api/sessions/:id/prompt/answer` (fork 61): the prompt the user saw, by its id. */
export const promptAnswerRequestSchema = z
  .object({ prompt_id: z.uuid(), choice: promptAnswerChoiceSchema })
  .strict();
export type PromptAnswerRequest = z.infer<typeof promptAnswerRequestSchema>;

/** The answer was typed into the dialog the screen check matched. */
export const promptAnswerResponseSchema = z.object({ sent: z.literal(true) });
export type PromptAnswerResponse = z.infer<typeof promptAnswerResponseSchema>;

/**
 * Every refusal of the answer route. All are 409 and typed nothing, except
 * `prompt_uncertain` (502): the owner's reply was lost, so whether the key was
 * typed is unknown and it is never sent again. Each one means "Answer in terminal".
 */
export const PROMPT_ANSWER_ERROR_CODES = [
  'prompt_changed',
  'prompt_not_on_screen',
  'prompt_unchecked',
  'prompt_unsupported',
  'prompt_uncertain',
] as const;
export type PromptAnswerErrorCode = (typeof PROMPT_ANSWER_ERROR_CODES)[number];

export const sessionStatusSchema = z.enum([
  'starting',
  'running',
  'waiting_input',
  'exited',
  'interrupted',
  'archived',
]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

/**
 * Agents own a coding conversation, terminals own a shell PTY, and huddles own
 * an orchestration graph. Terminals and huddles have no account/provider; huddles
 * additionally have no terminal segment and retain a project/worktree definition id.
 */
export const agentTerminalKindSchema = z.enum(['agent', 'terminal']);
export type AgentTerminalKind = z.infer<typeof agentTerminalKindSchema>;
export const sessionKindSchema = z.enum(['agent', 'terminal', 'huddle']);
export type SessionKind = z.infer<typeof sessionKindSchema>;
export const agentModeSchema = z.enum(['interactive', 'headless']);

/**
 * A chat's peer provenance (fork 108, roadmap peer agents X12 and 3.15): its
 * caller (null for the owner's own chat handed over), the root of its tree,
 * its depth, how it was started, the access it was asked to keep (a request,
 * not enforced) and its lifetime.
 */
export const sessionPeerSchema = z.object({
  caller_session_id: sessionId.nullable(),
  root_session_id: sessionId,
  depth: z.number().int().nonnegative(),
  pattern: z.enum(['consult', 'delegate', 'review', 'move', 'adopted']),
  access: z.enum(['read', 'write']),
  lifetime: z.enum(['caller', 'independent', 'one_shot']),
  owner_took_over: z.boolean(),
});
export type SessionPeer = z.infer<typeof sessionPeerSchema>;

export const sessionSchema = z.object({
  id: sessionId,
  project_id: projectId,
  /** Null for terminal sessions, which have no account (SPEC §4). */
  account_id: rowId.nullable(),
  worktree_path: z.string(),
  base_branch: z.string(),
  branch: z.string(),
  /** False: the session works directly on the base branch in a shared worktree (SPEC §4). */
  separate_branch: z.boolean(),
  kind: sessionKindSchema,
  /** Project-local definition identity for a huddle placement; no provider/account is implied. */
  huddle_id: huddleIdSchema.optional(),
  /** Null for terminal and huddle placements; their kind has no provider identity. */
  agent_type: z.string().nullable(),
  /** Native TUI or structured CLI execution with a terminal transcript. */
  agent_mode: agentModeSchema.optional(),
  /** Live foreground agent in a terminal session; icon hint only, never persisted. */
  detected_agent_type: z.string().nullable().optional(),
  /** Runtime status is observed in memory and has not yet been saved. */
  persistence_pending: z.boolean().optional(),
  agent_session_ref: z.string().nullable(),
  /** Durable native-conversation catalogue row; null for terminal sessions. */
  conversation_id: rowId.nullable().optional(),
  /** Native parent conversation, when the agent records a fork relationship. */
  parent_conversation_id: rowId.nullable().optional(),
  /** User-set display override; null means "use the agent's own name" (agent_title) then the id. */
  title: z.string().nullable(),
  /**
   * The agent's own session name (for Claude Code, the transcript's ai-title /
   * agent-name — the name shown in its resume picker), maintained by the daemon.
   * The default display name when the user has not set a `title`. Optional:
   * older daemons omit it; null when the agent has not named the session yet.
   */
  agent_title: z.string().nullable().optional(),
  /** Two successful native scans could no longer find this conversation. */
  conversation_missing: z.boolean().optional(),
  /** This placement owns worktree/branch-dependent destructive actions. */
  branch_owner: z.boolean().optional(),
  /** Strength of exact in-agent lifecycle synchronisation for this runtime. */
  native_sync: z.enum(['pending', 'full', 'fallback']).optional(),
  /**
   * The terminal-title "sequence" name: the last title the process set on its
   * PTY via an OSC 0/1/2 escape, normalised (leading spinner/status glyphs
   * stripped). This is the VSCode `${sequence}` variable — a name source for
   * agents and terminals that have no adapter-maintained `agent_title`. Optional:
   * older daemons omit it; null when the process has set no title. It never
   * overrides a user `title`; see `tabTitleTemplate` for how it is composed.
   */
  osc_title: z.string().nullable().optional(),
  status: sessionStatusSchema,
  /**
   * A TERMINAL session's last prompt directory, relative to `worktree_path`;
   * null (or absent, on an older daemon) means the worktree root. Initially set
   * by "Open Terminal in Directory", then updated after `cd`, so a resume
   * returns to the same directory. Always null for agents.
   */
  cwd: z.string().nullable().optional(),
  skip_permissions: z.boolean(),
  /**
   * The session's stored model and effort (fork 63, roadmap chat-mode C28), passed
   * to the agent on every launch and resume. Null or absent means the agent's
   * own default. Older daemons omit both.
   */
  agent_model: agentModelSchema.nullable().optional(),
  agent_effort: agentEffortSchema.nullable().optional(),
  /**
   * This chat's own peer switch (fork 105, roadmap peer agents X7). Absent or null
   * follows the profile's `peerControl`. False gives the chat no peer authority
   * and makes it refuse asks from its caller. Older daemons omit it.
   */
  peer_control: z.boolean().nullable().optional(),
  /**
   * Who started or continued this chat (fork 108, roadmap peer agents X12), from
   * its `peer_links` row. Absent or null for a chat no peer started, continued
   * or adopted. Older daemons omit it.
   */
  peer: sessionPeerSchema.nullable().optional(),
  created_at: isoTimestamp,
  updated_at: isoTimestamp,
  last_activity_at: isoTimestamp.nullable(),
  last_prompt_at: isoTimestamp.nullable().optional(),
  /**
   * Computed on read: when the agent's runtime owner reported that the account
   * reached its usage limit (SPEC §5, "Limit detection"). Only the open condition
   * of the owner currently serving this placement counts, on the session's own
   * account. Absent (or null) means no limit is known; older daemons omit it.
   */
  limit_reached_at: isoTimestamp.nullable().optional(),
  /**
   * Computed on read (fork 60): the permission prompt open in the agent, as the
   * runtime owner serving this placement reports it. Null means that owner
   * reports prompts and none is open. Absent means nothing is known: an older
   * daemon, an owner that does not report prompts, or no owner serving the
   * placement. Remote devices never receive it before roadmap chat-mode C33.
   */
  pending_prompt: sessionPromptSchema.nullable().optional(),
  /**
   * Computed on read (fork 77): an account switch, by hand or automatic, is in
   * progress, from its decision until the new owner is bound or the switch
   * failed. Its value is the status the session had when the switch was
   * decided, which pages show meanwhile instead of the stop and start of the
   * switch. Held in daemon memory only, so a restart never leaves it set.
   * Absent means no switch is in progress, as on an older daemon.
   */
  account_switching: sessionStatusSchema.optional(),
  /** Computed on read: the worktree dir is gone; the session can only be archived. */
  worktree_missing: z.boolean().optional(),
  /**
   * Computed on read: the session says `running` but the agent's own
   * transcript has been quiet for over an hour — the agent process is likely
   * wedged (SPEC §4). Advisory only: the daemon never interrupts an agent on
   * the strength of it (a very long tool call looks identical), it just lets
   * the UI say "this may be stalled". Optional: older daemons omit it.
   */
  stale_running: z.boolean().optional(),
  /**
   * Ahead/behind counts vs. the base branch plus a dirty-file count. Optional:
   * older daemons omit it, and it is computed only on the single-session GET
   * (`GET /api/sessions/:id`) — never on the list endpoint, where it would be
   * too expensive to compute per row.
   */
  git_summary: z
    .object({
      ahead: z.number().int().nonnegative(),
      behind: z.number().int().nonnegative(),
      dirty_files: z.number().int().nonnegative(),
    })
    .nullable()
    .optional(),
});
export type Session = z.infer<typeof sessionSchema>;

export const createSessionRequestSchema = z.object({
  project_id: projectId,
  /**
   * Required for an `agent` session, forbidden for a `terminal` one (which has
   * no account). The daemon enforces the pairing against `kind`.
   */
  account_id: rowId.optional(),
  /**
   * Defaults to `agent`. A `terminal` session spawns a plain shell in the
   * worktree — no account, no agent, no onboarding — and defaults
   * `separate_branch` to false (SPEC §4).
   */
  kind: agentTerminalKindSchema.optional(),
  base_branch: z.string().min(1).optional(),
  branch: z.string().min(1).max(200).optional(),
  /**
   * Default true for agents, false for terminals: work on a fresh branch (its
   * own new worktree). False: work directly on the base branch — `branch` must
   * then be absent (SPEC §4).
   */
  separate_branch: z.boolean().optional(),
  /**
   * Independent of `separate_branch`: whether this session gets its own working
   * directory (default true) or shares an existing one. Only meaningful — and
   * only allowed false — when `separate_branch` is false: a new branch always
   * gets its own worktree. False shares the base branch's directory (see
   * `join_session`), so concurrent agents work in the same files (SPEC §4).
   */
  separate_worktree: z.boolean().optional(),
  /**
   * When sharing a directory (`separate_worktree: false`), the path of an
   * existing git worktree of this repo to land in — any entry from
   * `GET /api/repos/:id/worktrees`, including the repo's own clone. The way to
   * drop a session into a directory another is already working in. Omit to use
   * (or create) the base branch's default directory: the clone itself when that
   * branch is checked out there, else the canonical shared worktree.
   */
  join_worktree: z.string().optional(),
  /**
   * Directory the shell starts in, RELATIVE to the session's worktree — the
   * file tree's "Open terminal in directory". `terminal` sessions only (an
   * agent is given its worktree and decides for itself); rejected otherwise.
   * Must stay inside the worktree, and is PERSISTED on the session: a resume
   * after a daemon restart brings the shell back to the same directory.
   */
  cwd: z.string().optional(),
  title: z.string().min(1).max(200).optional(),
  prompt: z.string().optional(),
  skip_permissions: z.boolean().optional(),
  /**
   * The model and effort the agent launches with (fork 63), stored on the session.
   * Agent sessions only, for an agent whose `launch_options` lists a catalogue.
   * Refused with 409 `launch_options_unsupported` when the selected runtime
   * release cannot pass them. Remote devices cannot set them before chat-mode C33.
   * An effort the agent does not take with that model is refused with 400
   * `effort_unsupported` (fork 104), with `effortUnsupportedDetailsSchema` details.
   */
  model: agentModelSchema.optional(),
  effort: agentEffortSchema.optional(),
});
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;

/**
 * The details of 400 `effort_unsupported` (fork 104, peer agents X2), on create
 * and on `PUT /api/sessions/:id/agent-settings`: the efforts the agent takes
 * with the chosen model (`effortsFor`), in the catalogue's order. Empty when
 * it takes none.
 */
export const effortUnsupportedDetailsSchema = z
  .object({ efforts: z.array(agentEffortSchema).max(AGENT_EFFORTS.length) })
  .strict();
export type EffortUnsupportedDetails = z.infer<typeof effortUnsupportedDetailsSchema>;

/**
 * Rename. An empty string clears the user override so the display name reverts
 * to the agent's own name (`agent_title`) and then the session-id prefix.
 */
export const patchSessionRequestSchema = z.object({ title: z.string().max(200) });

/**
 * `PUT /api/sessions/:id/peer-control` (fork 105, local/SSH, roadmap peer agents
 * X7): sets an agent chat's own peer switch. Null follows the profile. The
 * reply is the session.
 */
export const sessionPeerControlRequestSchema = z.strictObject({
  peer_control: z.boolean().nullable(),
});
export type SessionPeerControlRequest = z.infer<typeof sessionPeerControlRequestSchema>;

/**
 * `POST /api/sessions/:id/migrate` — tier-1 migration (SPEC §5, §6): move a
 * session to another account of the SAME (profile, agent) and resume it there.
 * The conversation itself does not move — it lives in the profile's shared
 * conversation store, reachable from every account (§S) — so migration is
 * "stop the process, repoint `account_id`, resume under the target's
 * credentials". Returns the updated session detail; `skip_permissions` is
 * re-evaluated for the target at resume time (§11.4).
 *
 * `expected_preflight` (fork 52) is the fingerprint of a migration preflight the
 * owner reviewed. The daemon recomputes it inside the stop review and answers
 * 409 `migration_review_changed` when it differs, stopping nothing.
 */
export const migrateSessionRequestSchema = z.object({
  account_id: rowId,
  expected_preflight: migrationPreflightFingerprintSchema.optional(),
});
export type MigrateSessionRequest = z.infer<typeof migrateSessionRequestSchema>;

/**
 * `POST /api/sessions/:id/handoff` — tier-2 cross-agent hand-off (SPEC §5, §6):
 * continue this session's work on an account running a DIFFERENT agent. No
 * shared conversation format exists, so nothing moves: a NEW session is created
 * in the same worktree and branch, seeded with a briefing built from the source
 * adapter's transcript plus the branch's commits and `git status`. The source
 * session is left exactly as it was, and the two are linked by events.
 *
 * Distinct from `/migrate` in outcome, not just in target — this returns a
 * different session from the one addressed in the path. Same-agent targets
 * belong on `/migrate` and are rejected here with `same_agent`.
 */
export const handoffSessionRequestSchema = z.object({ account_id: rowId });
export type HandoffSessionRequest = z.infer<typeof handoffSessionRequestSchema>;

/**
 * `GET /api/sessions/:id/env` — the session's captured environment (SPEC §4):
 * vars exported in its terminals, persisted for re-injection at PTY spawn.
 * `value` is optional for compatibility with daemons before protocol 16.2.
 */
export const sessionEnvVarSchema = z.object({
  name: z.string(),
  bytes: z.number().int().nonnegative(),
  value: z.string().optional(),
});
export const sessionEnvResponseSchema = z.object({
  vars: z.array(sessionEnvVarSchema),
});
export type SessionEnvResponse = z.infer<typeof sessionEnvResponseSchema>;

/** `DELETE /api/sessions/:id/env` — drop every captured var (the manual purge). */
export const clearSessionEnvResponseSchema = z.object({
  cleared: z.number().int().nonnegative(),
});
export type ClearSessionEnvResponse = z.infer<typeof clearSessionEnvResponseSchema>;

/** Shared by session archive and project archive (kill/discard confirmation). */
export const archiveRequestSchema = z.object({
  force: z.boolean().default(false),
  /**
   * Also delete the session's git branch (`git branch -D` — unpushed work is
   * gone for good). Only valid for separate-branch sessions; project archive
   * never deletes branches (SPEC §4).
   */
  delete_branch: z.boolean().default(false),
});

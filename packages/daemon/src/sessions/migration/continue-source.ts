import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  continuePromptRefusal,
  type Account,
  type AgentModel,
  type MigrationPreflight,
  type RuntimeIdentity,
  type RuntimeState,
  type Session,
} from '@puddle/shared';
import type { AgentAdapter } from '../../agents/adapter.js';
import { assertBinaryAvailable } from '../../agents/binary.js';
import { ApiError } from '../../http/errors.js';
import type { SessionServiceDeps } from '../service.js';
import { skipPermitted } from '../skip-permissions.js';
import { assertWindowsPromptFits } from '../windows-prompt.js';
import {
  accountIdentity,
  placementIdentity,
  abandonSwitch,
  preflightInterrupts,
  settleFailedSwitch,
  type SwitchLaunchGuard,
} from './service.js';
import { writeSwitchRecord } from './switch-record.js';
import { resumeOnSource, type ResumeWording } from './stay.js';
import { matchesLaunchOwner } from '../runtime/launch-guard.js';

/**
 * The second decision's continue on the same account (SPEC §5,
 * "Auto-continue"; K13): the account the limit was on reset first, so the
 * session goes on there with the profile's continue message. Nothing moves:
 * no account change, no shared-store adoption, no account switch marker. The
 * chat shows the Resume marker, which names the message by digest and folds
 * it (fork 78).
 *
 * It keeps the switch's safety (`migrateSessionAccount`): the exact account,
 * native conversation and model the decision was for, rechecked at every step
 * before anything stops; the reviewed preflight compared inside the stop
 * queue, refusing anything it would interrupt; a session that runs without
 * permission prompts only where it still would; and the caller's authority at
 * every check. A launch refused before it could start resumes the session once
 * more without the message, as a failed switch does. A launch that may have
 * started is left as it is: nothing is retried.
 */

type Dependencies = Pick<
  SessionServiceDeps,
  | 'sessions'
  | 'accounts'
  | 'projects'
  | 'profiles'
  | 'adapters'
  | 'runtimes'
  | 'runtimeControls'
  | 'events'
  | 'onboarding'
  | 'platform'
>;

export interface ContinueOperations {
  checkLoggedIn(account: Account, adapter: AgentAdapter): Promise<void>;
  /** The pre-launch step, run before anything stops. */
  prepareLaunch?(account: Account, adapter: AgentAdapter): Promise<void>;
  /** Windows only: throws what the resume launch with `prompt` would refuse. */
  checkLaunch?(
    account: Account,
    adapter: AgentAdapter,
    ref: string,
    prompt: string | undefined,
  ): void;
  kill(id: string, authorised: () => boolean): Promise<Session>;
  /** The resume launch on the session's own account. Its answer is the skip it used. */
  resume(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    profile: string,
    ref: string,
    guard: SwitchLaunchGuard,
    prompt: string | undefined,
  ): Promise<{ skip: boolean }>;
  /** The migration preflight for the current session and the owner state the stop reviewed. */
  preflight?(
    id: string,
    state: RuntimeState | null,
    stateReadAtMs?: number,
  ): Promise<MigrationPreflight>;
  /** Whether the daemon is closing: a failed continue then keeps its record (K26.5). */
  closing?(): boolean;
}

export interface ContinueOnSourceOptions {
  /** The preflight fingerprint the decision reviewed, rechecked before anything stops. */
  expectedPreflight: string;
  /** The continue message. Absent when the profile's is blank. */
  prompt?: string;
  /** The account the limit was on. */
  expectedAccount: number;
  /** The native conversation the decision was for. */
  expectedRef: string;
  /** The stored model whose windows were counted, null for none (K19). */
  expectedModel: AgentModel | null;
}

const WORDING: ResumeWording = {
  code: 'continue_failed',
  fallback: 'The continued launch did not start.',
  resumed: 'The session continues without the continue message.',
  failed: 'The session could not be started again. Choose Resume to start it.',
  log: 'resume without the continue message after a refused launch failed',
};

/** Caller serialises it with resume and migration (the lifecycle lock). */
export async function continueOnSourceAccount(
  deps: Dependencies,
  id: string,
  authorised: () => boolean,
  operations: ContinueOperations,
  options: ContinueOnSourceOptions,
): Promise<void> {
  const { expectedPreflight, prompt, expectedAccount, expectedRef, expectedModel } = options;
  const platform = deps.platform ?? process.platform;
  const authority = () => {
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
  };
  const changed = () =>
    ApiError.conflict('session_changed', 'The session or account changed before it continued.');
  authority();
  // The message becomes the agent's last argument: one read as an option is
  // refused, and on Windows one too long for the command line, before anything stops.
  const refusal = prompt === undefined ? null : continuePromptRefusal(prompt);
  if (refusal) throw ApiError.badRequest('invalid_continue_prompt', refusal);
  if (prompt !== undefined) assertWindowsPromptFits(() => [prompt], platform);
  const session = deps.sessions.get(id);
  if (session.kind !== 'agent' || session.account_id === null || session.agent_type === null)
    throw ApiError.badRequest('not_resumable', 'only agent sessions continue');
  if (
    session.account_id !== expectedAccount ||
    session.agent_session_ref !== expectedRef ||
    session.conversation_missing
  )
    throw changed();
  const keepsModel = (current: Session) => {
    if ((current.agent_model ?? null) === expectedModel) return;
    throw ApiError.conflict(
      'migration_model_changed',
      "The session's model changed after Puddle counted its capacity, so nothing was stopped.",
    );
  };
  keepsModel(session);
  if (session.status === 'archived')
    throw ApiError.conflict('session_archived', 'an archived session cannot continue');
  if (!existsSync(session.worktree_path))
    throw ApiError.conflict(
      'worktree_missing',
      'worktree is gone; the session can only be archived',
    );
  const project = deps.projects.get(session.project_id);
  const account = deps.accounts.get(session.account_id);
  if (account.profile_id !== project.profile_id || account.agent_type !== session.agent_type)
    throw changed();
  const adapter = deps.adapters.get(session.agent_type);
  if (!adapter.capabilities.resume)
    throw ApiError.badRequest(
      'resume_unsupported',
      `${adapter.displayName} cannot resume conversations`,
    );
  // Unattended: a session that runs without permission prompts goes on only
  // where it still would, or its turn stalls at the first prompt (K12).
  const keepsPermissions = () => {
    if (!session.skip_permissions) return;
    const settings = deps.profiles.getSettings(project.profile_id);
    if (!skipPermitted(adapter, settings, deps.accounts.get(account.id)))
      throw ApiError.conflict(
        'migration_prompts',
        'The account would now ask for permissions this session runs without, so it was not continued.',
      );
  };

  const owner = deps.runtimes?.ownerOf(id);
  const selected = deps.runtimes?.selectedOwner(id)?.runtime_id ?? null;
  if (owner && (owner.active_session_id !== id || owner.account_id !== account.id)) throw changed();
  const check = (stopped = false, prepared?: RuntimeIdentity) => {
    authority();
    const current = deps.sessions.get(id);
    // Only before the stop, as for a switch: after it, refusing leaves the session stopped.
    if (!stopped) {
      keepsPermissions();
      keepsModel(current);
    }
    if (
      current.status === 'archived' ||
      current.account_id !== account.id ||
      deps.projects.get(session.project_id).profile_id !== project.profile_id ||
      placementIdentity(current) !== placementIdentity(session) ||
      accountIdentity(deps.accounts.get(account.id)) !== accountIdentity(account) ||
      (deps.runtimes?.selectedOwner(id)?.runtime_id ?? null) !== (prepared?.runtime_id ?? selected)
    )
      throw changed();
    if (stopped) {
      // The positive evidence that the old process ended (K2): no live owner
      // and its binding `exited`. At dispatch the launcher passes the exact
      // prepared intent, the one owner allowed (upstream's `matchesLaunchOwner`).
      if (
        !matchesLaunchOwner(deps.runtimes, id, prepared) ||
        !['exited', 'interrupted'].includes(current.status)
      )
        throw changed();
      if (owner && deps.runtimes?.get(owner.runtime_id)?.state !== 'exited') throw changed();
    }
  };
  const reviewPreflight = async (state: RuntimeState | null, askedAtMs?: number) => {
    const current = operations.preflight
      ? await (askedAtMs === undefined
          ? operations.preflight(id, state)
          : operations.preflight(id, state, askedAtMs))
      : null;
    authority();
    if (!current || current.fingerprint !== expectedPreflight || preflightInterrupts(current))
      throw ApiError.conflict(
        'migration_review_changed',
        'What continuing would interrupt changed, so nothing was stopped.',
      );
  };

  assertBinaryAvailable(adapter);
  await operations.checkLoggedIn(account, adapter);
  check();
  if (operations.prepareLaunch) {
    await operations.prepareLaunch(account, adapter);
    check();
  }
  if (platform === 'win32' && operations.checkLaunch) {
    operations.checkLaunch(account, adapter, expectedRef, prompt);
    check();
  }

  // Whether this continue stopped the session, so a refused launch resumes it.
  let stopped = false;
  // The same record as a switch's, with one account (account switching K26.4).
  let recorded: string | null = null;
  const record = () => {
    recorded = writeSwitchRecord(
      deps.sessions,
      id,
      { runtime: selected, ref: expectedRef, from: account.id, to: account.id },
      prompt,
    );
  };
  if (owner) {
    if (!deps.runtimeControls) throw changed();
    stopped = true;
    await deps.runtimeControls
      .stop(
        id,
        authorised,
        async (state, askedAtMs) => {
          check();
          const current = deps.runtimes?.ownerOf(id);
          if (
            current?.runtime_id !== owner.runtime_id ||
            current.account_id !== account.id ||
            current.active_segment_id !== owner.active_segment_id ||
            state.identity.runtime_id !== owner.runtime_id ||
            state.identity.incarnation !== owner.incarnation ||
            state.identity.launch_id !== owner.launch_id ||
            state.history.current.agent_session_ref !== expectedRef ||
            state.agent?.agent_session_ref !== expectedRef
          )
            throw changed();
          // Inside the stop queue, so nothing is stopped when the reviewed impact changed.
          await reviewPreflight(state, askedAtMs);
          check();
        },
        record,
      )
      // A stop that was recorded and not confirmed leaves the owner as it is.
      // Its switch is given up, unless the daemon closes (K26.5).
      .catch((error: unknown) => {
        abandonSwitch(deps, operations, id, recorded);
        throw error;
      });
    deps.events.record(id, 'killed');
  } else {
    await reviewPreflight(null);
    check();
    record();
    if (['starting', 'running', 'waiting_input'].includes(session.status)) {
      stopped = true;
      await operations.kill(id, authorised);
    }
  }

  // The legacy backend may have spawned once its guard passed. The
  // independent launcher changes the selected owner at durable intent, so a
  // refusal before it started nothing.
  let legacySpawn = false;
  const mayRun = () => {
    if (legacySpawn) return true;
    try {
      return (
        Boolean(deps.runtimes?.ownerOf(id)) ||
        (deps.runtimes?.selectedOwner(id)?.runtime_id ?? null) !== selected
      );
    } catch {
      return true;
    }
  };
  try {
    check(true);
    const guard: SwitchLaunchGuard = (release, prepared) => {
      check(true, prepared);
      if (release === undefined) legacySpawn = true;
    };
    const { skip } = await operations.resume(
      session,
      account,
      adapter,
      project.profile_id,
      expectedRef,
      guard,
      prompt,
    );
    // The Resume marker names the message by digest, never its text, so the
    // chat folds it (fork 78). No account changed: there is no switch marker.
    const continued = prompt?.trim();
    deps.events.record(id, 'resumed', {
      was_interrupted: false,
      skip_permissions: skip,
      ...(continued
        ? { prompt_sha256: createHash('sha256').update(continued, 'utf8').digest('hex') }
        : {}),
    });
  } catch (error) {
    await settleFailedSwitch(deps, operations, id, recorded, error, async () => {
      if (stopped && !mayRun())
        await resumeOnSource(
          error,
          {
            check: () => check(true),
            resume: () =>
              operations.resume(
                session,
                account,
                adapter,
                project.profile_id,
                expectedRef,
                (release) => {
                  check(true);
                  if (release === undefined) legacySpawn = true;
                },
                undefined,
              ),
            record: () => {
              deps.events.record(id, 'resumed', { was_interrupted: false });
              deps.onboarding.watch(id, project.repo_id, session.worktree_path);
            },
          },
          WORDING,
        );
    });
    throw error;
  }
  deps.onboarding.watch(id, project.repo_id, session.worktree_path);
}

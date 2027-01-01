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
import type { AccountStateCarry, AgentAdapter } from '../../agents/adapter.js';
import { assertBinaryAvailable } from '../../agents/binary.js';
import { ApiError } from '../../http/errors.js';
import type { RuntimeSelectedRelease } from '../../runtime/lifecycle/launcher.js';
import { checkAgentSettings } from '../agent-settings.js';
import type { LaunchChoice } from '../launch-options.js';
import type { SessionServiceDeps } from '../service.js';
import { matchesLaunchOwner } from '../runtime/launch-guard.js';
import { skipPermitted } from '../skip-permissions.js';
import { assertWindowsPromptFits } from '../windows-prompt.js';
import { adoptForSwitch, assertStoreLinkable, wait } from './adoption.js';
import type { CarryOutcome } from './carry.js';
import type { FolderTrustOutlook } from './folder-trust.js';
import {
  folderTrustRequired,
  targetAccountSkip,
  trustedWithoutCarry,
  type MoveOptions,
} from './move-options.js';
import { resumeOnSource } from './stay.js';
import { fenceRefused, writeSwitchRecord } from './switch-record.js';

type Dependencies = Pick<
  SessionServiceDeps,
  | 'sessions'
  | 'accounts'
  | 'projects'
  | 'profiles'
  | 'adapters'
  | 'runtimes'
  | 'runtimeControls'
  | 'share'
  | 'events'
  | 'onboarding'
  | 'platform'
>;

/**
 * The last check before a switch's launch. The independent launcher runs it
 * with the release it pinned, just before durable launch intent. The legacy
 * backend runs it with none, just before its PTY spawn.
 */
export type SwitchLaunchGuard = (
  release?: RuntimeSelectedRelease,
  prepared?: RuntimeIdentity,
) => void;

/** What a move's private options (X5) will launch with in place of the stored values. */
export interface PlannedLaunch {
  choice?: LaunchChoice;
  /** The skip requested from the target account (`targetAccountSkip`). */
  skip?: boolean;
}

interface Operations {
  checkLoggedIn(account: Account, adapter: AgentAdapter): Promise<void>;
  /**
   * The pre-launch step for the target, run before the source is stopped. A
   * move's private options (X5) are checked in place of the stored values.
   */
  prepareLaunch?(account: Account, adapter: AgentAdapter, planned?: PlannedLaunch): Promise<void>;
  /**
   * Windows only: plans the target's resume launch with `prompt` (binary
   * resolution and command line, never a spawn) and throws what that launch
   * would refuse. Runs before the source is stopped.
   */
  checkLaunch?(
    account: Account,
    adapter: AgentAdapter,
    ref: string,
    prompt: string | undefined,
    /** What a move's private options will launch with in place of the stored values (X5). */
    launch?: PlannedLaunch,
  ): void;
  /**
   * Whether the selected runtime release passes a model and effort to `agent`
   * (peer agents X3). Asked only for a move's own `launchOptions` (X5). Absent
   * reads as no.
   */
  launchOptionsSupported?(agent: string): boolean;
  kill(id: string, authorised: () => boolean): Promise<Session>;
  resume(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    profile: string,
    ref: string,
    guard: SwitchLaunchGuard,
    /** The first message the resumed agent receives, undefined on the manual path. */
    prompt: string | undefined,
    /** The `migrated` event this launch's switch recorded, absent on the source's resume. */
    marker?: number,
    /**
     * A move's skip from the target account (X5), requested in place of the
     * session's flag. Absent: the launch requests the session's flag.
     */
    requestedSkip?: boolean,
  ): Promise<unknown>;
  /**
   * The migration preflight fingerprint (SPEC §5) for the current session and
   * the owner state the stop review inspected, null when no owner is bound.
   */
  preflight?(
    id: string,
    state: RuntimeState | null,
    /** Just before the owner was asked for `state`; the time of the call when absent. */
    stateReadAtMs?: number,
  ): Promise<MigrationPreflight>;
  /**
   * Task carry-over (SPEC §5): copies the conversation's per-account state into
   * the target after the source exited and before the account changes. Null
   * when the agent has none. Should not throw, and a throw is ignored.
   */
  carryAccountState?(
    ref: string,
    source: Account,
    target: Account,
    adapter: AgentAdapter,
  ): CarryOutcome | null;
  /**
   * Folder trust (SPEC §5): what a switch to `target` would do about the
   * agent's trust question for `folder`, read without writing anything. Only
   * an automatic switch reads it, before anything stops. Null when the agent
   * has no such question. A throw reads as `asks`.
   */
  folderTrustOutlook?(
    source: Account,
    target: Account,
    adapter: AgentAdapter,
    folder: string,
  ): FolderTrustOutlook | null;
  /**
   * Folder trust (SPEC §5): records the source account's acceptance of
   * `folder` in an idle target and says what the agent there will do about its
   * trust question. Null when the agent has no such question. Runs once the
   * source has stopped and the reviewed impact held, before the account
   * changes. Should not throw, and a throw reads as `asks`.
   */
  carryFolderTrust?(
    source: Account,
    target: Account,
    adapter: AgentAdapter,
    folder: string,
  ): FolderTrustOutlook | null;
  /** The wait between adoption attempts on Windows; a real timer by default. */
  sleep?(ms: number): Promise<void>;
  /**
   * Whether the daemon is closing (the session service's shutdown flag). A
   * switch that fails then keeps its record for the next boot (K26.5).
   */
  closing?(): boolean;
}

/**
 * Whether a preflight shows anything a switch would interrupt: a running turn,
 * any `process` entry whatever its age, entries past the list bound, or
 * processes it could not list. MCP servers start again and never count.
 */
export function preflightInterrupts(preflight: MigrationPreflight): boolean {
  return (
    preflight.busy ||
    preflight.reason !== null ||
    preflight.omitted > 0 ||
    (preflight.processes ?? []).some((entry) => entry.kind === 'process')
  );
}

/** What must not change about an account while a switch or a continue runs. */
export const accountIdentity = (account: Account) =>
  JSON.stringify({
    id: account.id,
    profile: account.profile_id,
    agent: account.agent_type,
    directory: account.config_dir,
  });
/** What must not change about a placement while a switch or a continue runs. */
export const placementIdentity = (session: Session) =>
  JSON.stringify({
    project: session.project_id,
    kind: session.kind,
    agent: session.agent_type,
    mode: session.agent_mode,
    conversation: session.conversation_id,
    ref: session.agent_session_ref,
    missing: session.conversation_missing,
    worktree: session.worktree_path,
  });

/** Caller serialises resume/migration; provider-native changes still require exact reinspection. */
export async function migrateSessionAccount(
  deps: Dependencies,
  id: string,
  targetAccountId: number,
  authorised: () => boolean,
  operations: Operations,
  options: {
    /** The fingerprint of the preflight the owner reviewed, rechecked before anything stops. */
    expectedPreflight?: string;
    /** Sent to the resumed agent on the target account (SPEC §5). The manual path sends none. */
    prompt?: string;
    /**
     * Auto-continue's stricter review: also refuse when the recomputed preflight
     * shows anything the switch would interrupt (`preflightInterrupts`), young
     * processes the fingerprint leaves out included. Needs `expectedPreflight`.
     */
    refuseInterruption?: boolean;
    /**
     * Auto-continue (K12): a session that runs without permission prompts moves
     * only to an account that would run it the same way. Checked at every check
     * before the source stops, the stop queue's own included, and not after it.
     * It never turns the skip on for an account that did not opt in.
     */
    keepPermissions?: boolean;
    /**
     * Auto-continue: refuse, before anything stops, a target whose agent would
     * stop at its folder trust question with nobody there to answer it.
     */
    requireFolderTrust?: boolean;
    /**
     * Auto-continue (K19 review): the stored model whose usage windows chose
     * the target, null for none. The switch launches the stored model, so one
     * changed since (the model picker takes no lock) was not counted: refused
     * at every check before the source stops, and not after it.
     */
    expectedModel?: AgentModel | null;
    /**
     * Called once when the switch got past its own refusals: inside the stop
     * queue after the last review, or before the stop or the launch when no
     * owner is bound. Auto-continue counts only such switches toward its 30
     * minute guard (K13).
     */
    committed?: () => void;
  } & MoveOptions = {},
): Promise<void> {
  const {
    expectedPreflight,
    prompt,
    refuseInterruption,
    keepPermissions,
    requireFolderTrust,
    expectedModel,
    committed,
    launchOptions: choice,
    carryTrust,
    skip,
  } = options;
  const platform = deps.platform ?? process.platform;
  const changed = () =>
    ApiError.conflict('session_changed', 'The session or account changed during migration.');
  const reviewPreflight = async (state: RuntimeState | null, askedAtMs?: number) => {
    if (expectedPreflight === undefined) return;
    const current = operations.preflight
      ? await (askedAtMs === undefined
          ? operations.preflight(id, state)
          : operations.preflight(id, state, askedAtMs))
      : null;
    authority();
    if (
      current?.fingerprint !== expectedPreflight ||
      (refuseInterruption && preflightInterrupts(current))
    )
      throw ApiError.conflict(
        'migration_review_changed',
        'What the switch would interrupt changed. Review it again before switching.',
      );
  };
  const authority = () => {
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
  };
  authority();
  // The prompt becomes the agent's final positional argument, after
  // `--resume <ref>` for Claude. One that starts with '-' could be parsed as a
  // command-line option, so refuse it here, before anything is stopped.
  const refusal = prompt === undefined ? null : continuePromptRefusal(prompt);
  if (refusal) throw ApiError.badRequest('invalid_continue_prompt', refusal);
  // Windows: the prompt goes on the resumed agent's command line, which
  // CreateProcess caps. Refuse one that cannot fit before anything is stopped.
  if (prompt !== undefined) assertWindowsPromptFits(() => [prompt], platform);
  const session = deps.sessions.get(id);
  if (session.kind !== 'agent' || session.account_id === null || session.agent_type === null)
    throw ApiError.badRequest('not_migratable', 'only agent sessions can migrate accounts');
  // The target was chosen by the windows of this model (K19 review).
  const keepsModel = (current: Session) => {
    if (expectedModel === undefined || (current.agent_model ?? null) === expectedModel) return;
    throw ApiError.conflict(
      'migration_model_changed',
      "The session's model changed while Puddle chose the other account, so nothing was stopped.",
    );
  };
  keepsModel(session);
  const project = deps.projects.get(session.project_id);
  const source = deps.accounts.get(session.account_id);
  const target = deps.accounts.get(targetAccountId);
  if (source.profile_id !== project.profile_id || source.agent_type !== session.agent_type)
    throw changed();
  if (target.profile_id !== project.profile_id)
    throw ApiError.badRequest(
      'cross_profile_account',
      'the target account belongs to a different profile',
    );
  if (target.agent_type !== session.agent_type)
    throw ApiError.badRequest(
      'agent_mismatch',
      `the target account runs ${target.agent_type}, not ${session.agent_type}`,
    );
  if (target.id === source.id)
    throw ApiError.badRequest('same_account', 'the session already runs on this account');
  if (session.status === 'archived')
    throw ApiError.conflict('session_archived', 'an archived session cannot migrate');
  if (!existsSync(session.worktree_path))
    throw ApiError.conflict(
      'worktree_missing',
      'worktree is gone; the session can only be archived',
    );
  const ref = session.agent_session_ref;
  if (!ref || session.conversation_missing)
    throw ApiError.conflict('no_session_ref', 'no available agent session ref recorded');
  const adapter = deps.adapters.get(session.agent_type);
  if (!adapter.capabilities.resume)
    throw ApiError.badRequest(
      'resume_unsupported',
      `${adapter.displayName} cannot resume conversations`,
    );
  if (!adapter.conversationShare && !adapter.migrateSession)
    throw ApiError.conflict(
      'migration_unsupported',
      `${adapter.displayName} cannot migrate this conversation to another account`,
    );

  // A move's model and effort (peer agents X5): checked as agent-settings
  // checks a choice, here and at every check before the source stops.
  const checksChoice = () => {
    if (choice)
      checkAgentSettings(
        session,
        adapter,
        choice,
        (agent) => operations.launchOptionsSupported?.(agent) ?? false,
      );
  };
  checksChoice();

  // The session's stored flag says how its current launch ran: every launch
  // writes back the skip it actually used (`resumeSpawn`), so this snapshot is
  // what the switch must keep, even after the target's launch turned it off.
  const keepsPermissions = () => {
    if (!keepPermissions || !session.skip_permissions) return;
    const settings = deps.profiles.getSettings(project.profile_id);
    if (!skipPermitted(adapter, settings, deps.accounts.get(target.id)))
      throw ApiError.conflict(
        'migration_prompts',
        'The other account would ask for permissions this session runs without, so it was not moved.',
      );
  };
  keepsPermissions();

  const owner = deps.runtimes?.ownerOf(id);
  const selected = deps.runtimes?.selectedOwner(id)?.runtime_id ?? null;
  if (owner && (owner.active_session_id !== id || owner.account_id !== source.id)) throw changed();
  let expectedAccount = source.id;
  const check = (stopped = false, prepared?: RuntimeIdentity) => {
    authority();
    // Only before the source stops. Once it has, a gate closed since then puts
    // prompts back on every account, the source included, so refusing would
    // only send the session back to the account at its limit. A cleared opt-in
    // on the target is still refused below, as any account change is.
    if (!stopped) {
      keepsPermissions();
      checksChoice();
    }
    const current = deps.sessions.get(id);
    if (!stopped) keepsModel(current);
    const account = deps.accounts.get(target.id);
    if (
      current.status === 'archived' ||
      current.account_id !== expectedAccount ||
      deps.projects.get(session.project_id).profile_id !== project.profile_id ||
      placementIdentity(current) !== placementIdentity(session) ||
      accountIdentity(deps.accounts.get(source.id)) !== accountIdentity(source) ||
      accountIdentity(account) !== accountIdentity(target) ||
      account.logged_in !== verifiedTarget.logged_in ||
      account.skip_permissions_default !== verifiedTarget.skip_permissions_default ||
      (deps.runtimes?.selectedOwner(id)?.runtime_id ?? null) !== (prepared?.runtime_id ?? selected)
    )
      throw changed();
    if (stopped) {
      // The positive evidence that the source's process ended, rechecked at the
      // target's launch guard before durable intent (K2): its binding `exited`,
      // which the reconciler records only from the owner's final state with every
      // terminal ended. A `failed` or live binding launches nothing anywhere.
      if (
        !matchesLaunchOwner(deps.runtimes, id, prepared) ||
        !['exited', 'interrupted'].includes(current.status)
      )
        throw changed();
      if (owner && deps.runtimes?.get(owner.runtime_id)?.state !== 'exited') throw changed();
    }
  };
  assertBinaryAvailable(adapter);
  await operations.checkLoggedIn(target, adapter);
  const verifiedTarget = deps.accounts.get(target.id);
  check();
  // What a move's private options (X5) will launch with, planned before the
  // switch stores them: its pair, and the skip the target account permits now.
  const planned = (): PlannedLaunch => ({
    ...(choice ? { choice } : {}),
    ...(skip === 'target_account'
      ? {
          skip: targetAccountSkip(
            adapter,
            deps.profiles.getSettings(project.profile_id),
            deps.accounts.get(target.id),
          ),
        }
      : {}),
  });
  // Whether a move's private options change what the target launch carries.
  const moves = choice !== undefined || skip === 'target_account';
  // A refused retention floor must leave the source running and the account unchanged.
  if (operations.prepareLaunch) {
    if (moves) await operations.prepareLaunch(verifiedTarget, adapter, planned());
    else await operations.prepareLaunch(verifiedTarget, adapter);
    check();
  }
  // Windows: the target's launch puts the prompt on a command line that may
  // run through cmd.exe. What that launch would refuse is refused here, after
  // the pre-launch step wrote its files and before anything stops.
  if (platform === 'win32' && operations.checkLaunch) {
    if (moves) operations.checkLaunch(verifiedTarget, adapter, ref, prompt, planned());
    else operations.checkLaunch(verifiedTarget, adapter, ref, prompt);
    check();
  }
  // Windows: a target that cannot hold a link to the shared store could never
  // see the conversation, so refuse before anything stops.
  if (deps.share && adapter.conversationShare) {
    await assertStoreLinkable(deps.share, session, verifiedTarget, platform);
    check();
  }
  // An automatic switch never goes to an account whose agent would stop at its
  // folder trust question with nobody there (SPEC §5, "Folder trust"). Read
  // before anything stops, and written only below, once the switch can no
  // longer be refused by its own review.
  const folderTrustRefused = () =>
    ApiError.conflict(
      'migration_folder_trust',
      'The other account would ask whether to trust this folder, and nobody is there to answer, so the session was not moved.',
    );
  if (requireFolderTrust) {
    let outlook: FolderTrustOutlook | null;
    try {
      outlook =
        operations.folderTrustOutlook?.(source, verifiedTarget, adapter, session.worktree_path) ??
        null;
    } catch {
      outlook = 'asks';
    }
    check();
    if (outlook === 'asks') throw folderTrustRefused();
  }
  // A move carries no trust (peer agents X5): the target's own answer, read
  // only, before anything stops and again before the account changes.
  const targetTrusts = () =>
    trustedWithoutCarry(adapter, session.agent_mode ?? 'interactive', () =>
      operations.folderTrustOutlook
        ? operations.folderTrustOutlook(
            source,
            deps.accounts.get(target.id),
            adapter,
            session.worktree_path,
          )
        : null,
    );
  if (carryTrust === false) {
    const trusted = targetTrusts();
    check();
    if (!trusted) throw folderTrustRequired(verifiedTarget);
  }
  // Whether this switch stopped the session, so a failure may resume it again.
  let stopped = false;
  // The switch in flight (account switching K26.4): written with the stop
  // request, or where a switch without an owner commits, so a restart that
  // cuts the switch off finishes it once at the next boot (K26.6).
  let recorded: string | null = null;
  const record = () => {
    recorded = writeSwitchRecord(
      deps.sessions,
      id,
      {
        runtime: selected,
        ref,
        from: source.id,
        to: target.id,
        // A peer move's continue is the only switch that takes its skip from the target.
        ...(skip === 'target_account' ? { peer: true as const } : {}),
      },
      prompt,
    );
    committed?.();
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
            current.account_id !== source.id ||
            current.active_segment_id !== owner.active_segment_id ||
            state.identity.runtime_id !== owner.runtime_id ||
            state.identity.incarnation !== owner.incarnation ||
            state.identity.launch_id !== owner.launch_id ||
            state.history.current.agent_session_ref !== ref ||
            state.agent?.agent_session_ref !== ref
          )
            throw changed();
          // Inside the stop queue, so nothing is stopped when the reviewed impact changed.
          await reviewPreflight(state, askedAtMs);
          check();
        },
        // In the stop request's transaction: a refused stop records nothing.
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
  let rollback: (() => Promise<void>) | null = null;
  let previousChoice: LaunchChoice | null = null;
  let carried: AccountStateCarry | null = null;
  let marker: number | undefined;
  const canRollback = () => {
    try {
      return (
        !deps.runtimes?.ownerOf(id) &&
        (deps.runtimes?.selectedOwner(id)?.runtime_id ?? null) === selected &&
        deps.sessions.get(id).account_id === expectedAccount &&
        placementIdentity(deps.sessions.get(id)) === placementIdentity(session) &&
        accountIdentity(deps.accounts.get(source.id)) === accountIdentity(source) &&
        accountIdentity(deps.accounts.get(target.id)) === accountIdentity(target)
      );
    } catch {
      return false;
    }
  };
  // Resuming on the source after a failed switch: the same checks as `check`,
  // for the source account, and only while no owner is bound or selected. At
  // dispatch the launcher passes the exact prepared intent, the one owner allowed.
  const checkSource = (prepared?: RuntimeIdentity) => {
    authority();
    const current = deps.sessions.get(id);
    if (
      !['exited', 'interrupted'].includes(current.status) ||
      current.account_id !== source.id ||
      deps.projects.get(session.project_id).profile_id !== project.profile_id ||
      placementIdentity(current) !== placementIdentity(session) ||
      accountIdentity(deps.accounts.get(source.id)) !== accountIdentity(source) ||
      !matchesLaunchOwner(deps.runtimes, id, prepared) ||
      (deps.runtimes?.selectedOwner(id)?.runtime_id ?? null) !==
        (prepared?.runtime_id ?? selected) ||
      (owner && deps.runtimes?.get(owner.runtime_id)?.state !== 'exited')
    )
      throw changed();
  };
  // The source must still see the conversation, or a resume there would find
  // none. An adoption that moved the store and could not link it back leaves
  // it only in the shared store, so the source is relinked first (never by
  // copying). Throws when it still cannot see it.
  const sourceSees = async () => {
    if (!adapter.conversationShare || !adapter.hasConversation) return;
    const sees = await adapter.hasConversation(ref, source);
    checkSource();
    if (sees) return;
    try {
      await deps.share?.backfillAccount(source);
    } catch {
      /* Seen below. */
    }
    checkSource();
    const relinked = await adapter.hasConversation(ref, source);
    checkSource();
    if (!relinked) throw new Error('The original account cannot see the conversation');
  };
  const sourceResume = {
    check: checkSource,
    resume: async () => {
      await sourceSees();
      if (operations.prepareLaunch) {
        await operations.prepareLaunch(source, adapter);
        checkSource();
      }
      const guard: SwitchLaunchGuard = (_release, prepared) => {
        checkSource(prepared);
        if (
          deps.sessions.get(id).skip_permissions &&
          (!deps.profiles.getSettings(project.profile_id).allowSkipPermissions ||
            !deps.accounts.get(source.id).skip_permissions_default)
        )
          throw changed();
      };
      // No continue prompt: the session goes on where it was, as after Resume.
      await operations.resume(session, source, adapter, project.profile_id, ref, guard, undefined);
    },
    record: () => {
      deps.events.record(id, 'resumed', { was_interrupted: false });
      deps.onboarding.watch(id, project.repo_id, session.worktree_path);
    },
  };
  // Whether the target's launch may have started, so that a failure leaves the
  // session where it is. The legacy backend may have spawned once its guard
  // passed. The independent launcher dispatches only after durable intent,
  // which changes the selected owner: a refusal before it (the guard itself, a
  // stored launch option, admission, the provider's protocol check) started
  // nothing, and the session resumes on the source.
  let legacySpawn = false;
  const targetMayRun = () => {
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
    // Reuse the shared-store adoption and adapter-copy fall-through. Neither path
    // may start until the old owner has closed its PTYs and provider resources.
    if (deps.share)
      await adoptForSwitch(
        deps.share,
        session,
        verifiedTarget,
        platform,
        () => check(true),
        operations.sleep ?? wait,
      );
    const shared =
      adapter.conversationShare && (await adapter.hasConversation?.(ref, verifiedTarget));
    check(true);
    if (!shared) {
      if (!adapter.migrateSession)
        throw ApiError.conflict(
          'migration_unsupported',
          'The other account cannot see this conversation yet.',
        );
      await adapter.migrateSession(ref, source, verifiedTarget, session.worktree_path);
      rollback = () => adapter.migrateSession!(ref, verifiedTarget, source, session.worktree_path);
      check(true);
    }
    // Per-account state the store does not hold, such as the task list. Copied
    // only now that the source owner has exited, and never allowed to stop the
    // migration: what is not carried stays in the source account.
    try {
      const outcome = operations.carryAccountState?.(ref, source, verifiedTarget, adapter);
      carried = outcome?.carry ?? null;
    } catch {
      carried = null;
    }
    check(true);
    // The owner's answer to the agent's folder trust question goes with the
    // chat to an idle target (SPEC §5, "Folder trust"). Only now: the source
    // has stopped and the reviewed impact held, so a switch its own checks
    // refused wrote nothing. A switch by hand goes on whatever this says, as
    // its review told him. An automatic one goes back to the source.
    if (carryTrust === false) {
      const trusted = targetTrusts();
      check(true);
      if (!trusted) throw folderTrustRequired(verifiedTarget);
    } else {
      let trust: FolderTrustOutlook | null;
      try {
        trust =
          operations.carryFolderTrust?.(source, verifiedTarget, adapter, session.worktree_path) ??
          null;
      } catch {
        trust = 'asks';
      }
      check(true);
      if (requireFolderTrust && trust === 'asks') throw folderTrustRefused();
    }
    // Skip from the target alone, by the rule of 3.7 (neverSkip included).
    // Turned on here for a target that permits it. Otherwise the launch
    // requests none and turns a source's skip off, the way any switch drops
    // it, with the K25 check prepareLaunch ran for this planned skip.
    const targetSkip = skip === 'target_account' ? planned().skip : undefined;
    // The account, a move's own choices (peer agents X5) and the skip are one
    // transaction, so a switch refused or cut off before here stored none of
    // them, and none is ever stored without the others (K26.12).
    deps.sessions.atomically(() => {
      deps.sessions.setAccountId(id, target.id);
      if (choice) {
        const current = deps.sessions.get(id);
        previousChoice = {
          model: current.agent_model ?? null,
          effort: current.agent_effort ?? null,
        };
        deps.sessions.setLaunchOptions(id, choice);
      }
      if (targetSkip && !deps.sessions.get(id).skip_permissions)
        deps.sessions.setSkipPermissions(id, true);
    });
    expectedAccount = target.id;
    check(true);
    const guard: SwitchLaunchGuard = (release, prepared) => {
      check(true, prepared);
      // resumeSpawn recalculates this flag for the target. Do not let a later
      // profile/account policy change cross the asynchronous launch boundary.
      // A move's skip also follows the profile's neverSkip (peer agents X5).
      const settings = deps.profiles.getSettings(project.profile_id);
      if (
        deps.sessions.get(id).skip_permissions &&
        (!settings.allowSkipPermissions ||
          !deps.accounts.get(target.id).skip_permissions_default ||
          (skip === 'target_account' && settings.peerLimits.neverSkip))
      )
        throw changed();
      if (release === undefined) legacySpawn = true;
    };
    // The chat's account switch marker, recorded before the launch so it comes
    // before the first record the target writes. It carries the digest of the
    // continue message, never its text, so the chat can fold that message into
    // the marker (SPEC §5). Withdrawn below if the session goes back.
    const continued = prompt?.trim();
    marker = deps.events.record(id, 'migrated', {
      from_account: source.id,
      to_account: target.id,
      ...(continued
        ? { prompt_sha256: createHash('sha256').update(continued, 'utf8').digest('hex') }
        : {}),
    });
    // A move's skip from the target is requested in place of the session's
    // flag, which the downgrade is measured from: the snapshot carries the flag
    // as stored above.
    if (targetSkip === undefined)
      await operations.resume(
        session,
        verifiedTarget,
        adapter,
        project.profile_id,
        ref,
        guard,
        prompt,
        marker,
      );
    else
      await operations.resume(
        { ...session, skip_permissions: deps.sessions.get(id).skip_permissions },
        verifiedTarget,
        adapter,
        project.profile_id,
        ref,
        guard,
        prompt,
        marker,
        targetSkip,
      );
  } catch (error) {
    // The daemon closes after the switch was recorded (K26.5): everything
    // stays as a hard kill here would leave it. The account, the choice, the
    // skip, the copied conversation, the carried state and the chat marker are
    // not put back, so the next boot continues on the account this switch
    // reached, never on the source once the target was committed (K26.21).
    if (recorded !== null && operations.closing?.() === true) throw error;
    // A prepared/failed replacement still owns its launch and copied native data.
    // selectedOwner changes at durable intent, unlike ownerOf's live-only query.
    const mayRun = targetMayRun();
    let onSource = expectedAccount === source.id && canRollback();
    if (rollback && canRollback()) {
      try {
        await rollback();
      } catch {
        /* Keep the existing best-effort adapter rollback contract. */
      }
      if (canRollback()) {
        deps.sessions.setAccountId(id, source.id);
        onSource = true;
      }
    } else if (!onSource && !mayRun && canRollback()) {
      // A shared store moved nothing, so only the account goes back. The
      // target's launch was refused before it could start.
      deps.sessions.setAccountId(id, source.id);
      onSource = true;
    }
    // The target's launch turns skip-permissions off for an account that never
    // opted in. Refused before it could start, it changed nothing, so the
    // session keeps the permission mode it had. A resume re-evaluates it.
    if (onSource && !mayRun) {
      try {
        if (deps.sessions.get(id).skip_permissions !== session.skip_permissions)
          deps.sessions.setSkipPermissions(id, session.skip_permissions);
      } catch {
        /* The session went away: nothing to restore. */
      }
    }
    // Back on the source, a move's model and effort go too (peer agents X5),
    // unless something changed them since, before the source resumes below.
    // The skip a move turned on goes back only through the restore above: a
    // launch that may have run keeps the skip it was given.
    if (onSource && choice && previousChoice) {
      try {
        const current = deps.sessions.get(id);
        if (
          (current.agent_model ?? null) === choice.model &&
          (current.agent_effort ?? null) === choice.effort
        )
          deps.sessions.setLaunchOptions(id, previousChoice);
      } catch {
        /* The session went away: nothing to restore. */
      }
    }
    // The carried copy goes only with an account that is back on the source. A
    // shared-store session left on the target resumes there and needs it.
    if (carried && onSource) {
      try {
        carried.rollback();
      } catch {
        /* Best effort, like the adapter rollback: the source keeps its own copy. */
      }
    }
    // Stopped here and nothing started on the target: continue on the source,
    // without the prompt. A session that was not running is not started, and a
    // launch on the target that may have started is left as it is.
    // Back on its account, the session did not switch: the chat drops the marker.
    if (marker !== undefined && onSource) {
      try {
        deps.events.record(id, 'migration_withdrawn', { migrated: marker });
      } catch {
        /* The session went away: there is no chat to correct. */
      }
    }
    await settleFailedSwitch(deps, operations, id, recorded, error, async () => {
      if (stopped && !mayRun) await resumeOnSource(error, sourceResume);
    });
    throw error;
  }
  deps.onboarding.watch(id, project.repo_id, session.worktree_path);
}

/**
 * A switch whose stop failed after its record was written (the stop was not
 * confirmed): the record and its message end, so no later launch or boot
 * acts on them, unless the daemon closes, when the next boot settles it.
 */
export function abandonSwitch(
  deps: Pick<Dependencies, 'sessions'>,
  operations: Pick<Operations, 'closing'>,
  id: string,
  recorded: string | null,
): void {
  if (recorded === null || operations.closing?.() === true) return;
  try {
    deps.sessions.clearSwitch(id, recorded, false);
  } catch {
    /* The session went away. */
  }
}

/**
 * What a failed switch does with its record (account switching K26.5). While
 * the daemon closes, the record and the message stay, and the source is not
 * resumed: the next boot finishes the switch. At Shut down's launch fence,
 * the record goes and the message stays for the owner's Resume (K2). Every
 * other failure returns to the source as before (W3), which sends no message,
 * and then ends the record and the message, unless that return consumed them.
 */
export async function settleFailedSwitch(
  deps: Pick<Dependencies, 'sessions'>,
  operations: Pick<Operations, 'closing'>,
  id: string,
  recorded: string | null,
  error: unknown,
  returnToSource: () => Promise<void>,
): Promise<void> {
  const closing = () => operations.closing?.() === true;
  const clear = (keepMessage: boolean) => {
    if (recorded === null) return;
    try {
      deps.sessions.clearSwitch(id, recorded, keepMessage);
    } catch {
      /* The session went away: nothing is kept. */
    }
  };
  if (recorded !== null && closing()) return;
  if (recorded !== null && fenceRefused(error)) {
    clear(true);
    return;
  }
  try {
    await returnToSource();
  } finally {
    if (!closing()) clear(false);
  }
}

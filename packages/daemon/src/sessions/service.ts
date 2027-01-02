import type { SessionCreationCaller, SessionLaunchCaller } from './creation/caller.js';
import type {
  Account,
  AgentModel,
  AgentSettings,
  AgentSettingsRequest,
  AgentSignalRequest,
  AgentTurnSignal,
  ClearSessionEnvResponse,
  CreateSessionRequest,
  MigrationPreflight,
  ProjectSessionCounts,
  PromptAnswerRequest,
  PromptAnswerResponse,
  RestartSessionRuntimeRequest,
  Session,
  SessionEnvResponse,
  SessionPrompt,
  SessionRuntimeInspection,
  SessionStatus,
} from '@puddle/shared';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { LoginAnswers } from '../agents/accounts/login-answers.js';
import { trustedLoginAnswer } from '../agents/accounts/login-outcome.js';
import { AgentLaunchError } from '../agents/launch-error.js';
import type { AgentAdapter, LaunchOpts, UnstartedConversation } from '../agents/adapter.js';
import { assertBinaryAvailable } from '../agents/binary.js';
import type { AdapterRegistry } from '../agents/registry.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { ConversationStore } from '../db/stores/conversations.js';
import type { EventStore } from '../db/stores/events.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { ProjectStore } from '../db/stores/projects.js';
import type { RepoStore } from '../db/stores/repos.js';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { KeyedMutex } from '../git/mutex.js';
import { HostAdmission } from '../host/lifecycle/admission.js';
import { ApiError } from '../http/errors.js';
import { containedPath } from '../http/routes/worktrees/worktree-shared.js';
import type { LogStore } from '../logs/log-store.js';
import type { PtyManager } from '../pty/pty-manager.js';
import type { ShellHooks } from '../pty/shell-hooks.js';
import type { ProgrammeOperation } from '../puddlang/runtime-turn-store.js';
import type { RuntimeControls } from '../runtime/controller/controls.js';
import { promptRefused } from '../runtime/controller/prompt-refusals.js';
import type { RuntimeProgrammeTurns } from '../runtime/controller/programme-turns.js';
import type { RuntimeLauncher, RuntimeLaunchGuard } from '../runtime/lifecycle/launcher.js';
import type { StorageMonitor } from '../storage/monitor.js';
import { RuntimePersistence } from '../storage/runtime-persistence.js';
import { assertChatShared } from '../worktrees/chat-project.js';
import type { CreateWorktreeResult, WorktreeManager } from '../worktrees/manager.js';
import type { ConversationShare } from './conversation-share.js';
import { SessionEnvironment } from './environment.js';
import { buildHandoffPrompt } from './handoff.js';
import { SessionIdentity } from './identity.js';
import { LegacySessionOwner } from './legacy/owner.js';
import { FALLBACK_REPORTED, LaunchOptionsFallback } from './migration/launch-options.js';
import { SwitchWatch, type SwitchFailure } from './migration/switch-watch.js';
import type { ConversationActivityReader } from './migration/activity.js';
import type { MoveOptions } from './migration/move-options.js';
import { migrateSessionAccount, type PlannedLaunch } from './migration/service.js';
import {
  continueOnSourceAccount,
  type ContinueOnSourceOptions,
} from './migration/continue-source.js';
import type { OwnerActivity } from './migration/owner-activity.js';
import type { PeerTakeoverHooks } from '../peers/takeover.js';
import { ownerKeyed } from '../peers/owner-keys.js';
import { ownerTyped } from './migration/passive-input.js';
import { manualContinuePrompt, type LastTurnReader } from './migration/last-turn.js';
import { SwitchHold } from './migration/switch-hold.js';
import { checkLaunchOptions, launchFields, type LaunchChoice } from './launch-options.js';
import {
  launchRefusal,
  type LaunchLoginDetail,
  type LaunchPreflight,
  type LaunchPreflightInput,
} from './launch-preflight.js';
import { skipPermitted } from './skip-permissions.js';
import { agentSettingsOf, checkAgentSettings } from './agent-settings.js';
import { carryAccountState, type CarryOutcome } from './migration/carry.js';
import {
  carryFolderTrust,
  folderTrustOutlook,
  type FolderTrustOutlook,
} from './migration/folder-trust.js';
import type { PuddlePaths } from '../paths.js';
import { MigrationPreflights, type PreflightOptions } from './migration/preflight.js';
import type { MarkerFileSync } from './onboarding.js';
import { buildConcurrentWorktreeNote, buildInterruptedResumeNote } from './onboarding.js';
import type { AccountPreLaunch } from './pre-launch.js';
import { launchPrompt, worktreeFreshness } from './launch-prompt.js';
import { assertWindowsPromptFits } from './windows-prompt.js';
import { launchCommandArgs } from './command-flags.js';
import { assertWindowsResumeLaunch } from './migration/windows-continue.js';
import { mergeAgentEnv } from '../agents/agent-process.js';
import { providerResumeGuard } from './runtime/provider.js';
import { SessionRuntimeService } from './runtime/service.js';
import { attachNativeBackground, type NativeBackgroundFork } from './native-background.js';
import { preserveNativeSource } from './native-creation.js';
import { SnapshotCapture } from './snapshot-capture.js';
import { terminalCommandSpawn, type TerminalCommand } from './terminal-command.js';
import type { PowerShellLanguageProbe } from '../pty/powershell-language.js';

export interface SessionServiceDeps {
  /** The host platform; `process.platform` unless a test injects one. */
  platform?: NodeJS.Platform;
  /**
   * The owner's use of a session (K13, `owner-activity.ts`): an answer to the
   * agent's prompt withdraws automatic continue's second decision.
   */
  ownerActivity?: Pick<OwnerActivity, 'answered'>;
  /**
   * The owner taking over a chat another chat started (peer agents X17):
   * his free input and his Resume take it over, an answer to its prompt does
   * not, and hand back clears it. Absent: no peer chats here.
   */
  peerTakeover?: PeerTakeoverHooks;
  /** Windows only: reads a PowerShell's language mode (tests inject a stand-in). */
  powershellLanguage?: PowerShellLanguageProbe;
  storage?: StorageMonitor;
  storagePaths?: string[];
  profiles: ProfileStore;
  accounts: AccountStore;
  repos: RepoStore;
  projects: ProjectStore;
  sessions: SessionStore;
  /** Durable external ownership must never fall through to in-process controls. */
  runtimes?: RuntimeStore;
  runtimeControls?: RuntimeControls;
  runtimeLauncher?: RuntimeLauncher;
  /** Test seam for the migration preflight's platform and process table. */
  migrationPreflight?: PreflightOptions;
  runtimeShellHooks?: (runtimeId: string) => ShellHooks | null;
  /** Bounded wait for a switched runtime to confirm its placement; false once `open` is. */
  runtimeSwitchSettled?: (runtimeId: string, open: () => boolean) => Promise<boolean>;
  runtimePriorRefs?: (sessionId: string) => ReadonlySet<string> | undefined;
  /** Another placement's launch snapshot, for the sibling rule (K23 review, `SessionRefs`). */
  runtimeRivalSnapshot?: (sessionId: string) => ReadonlySet<string> | null | undefined;
  /**
   * Waits between capture attempts for an agent its launch snapshot alone
   * identifies (K23 review): after a fresh launch and after a typed line.
   * Overridable for tests.
   */
  snapshotCaptureDelays?: { launch?: readonly number[]; input?: readonly number[] };
  runtimeProgrammeTurns?: RuntimeProgrammeTurns;
  runtimeTerminalAgent?: (sessionId: string) => string | null;
  /** The serving owner's open prompt (chat-mode C23): undefined is unknown, null is none. */
  runtimePendingPrompt?: (sessionId: string) => SessionPrompt | null | undefined;
  /**
   * The serving owner says no turn is open (K15 review, `runtimeTurnIdle`).
   * False is never evidence either way; absent → never said.
   */
  runtimeTurnIdle?: (sessionId: string) => boolean;
  conversations: ConversationStore;
  events: EventStore;
  worktrees: WorktreeManager;
  ptys: PtyManager;
  adapters: AdapterRegistry;
  logs: LogStore;
  onboarding: MarkerFileSync;
  /** Shared conversation store (Workstream S); absent → no adoption. */
  share?: ConversationShare;
  /** Retention floor and shared config before each agent launch (SPEC §5); absent → none. */
  preLaunch?: Pick<AccountPreLaunch, 'prepare'>;
  /** The profiles tree task carry-over checks account folders against (SPEC §5); absent → none. */
  accountPaths?: Pick<PuddlePaths, 'profilesDir'>;
  /** Kept login answers for the guard before a launch (D4); absent → checked live each time. */
  loginAnswers?: Pick<LoginAnswers, 'fresh' | 'check' | 'clear'>;
  /**
   * The last turn of a session's conversation, for a switch by hand (SPEC §5,
   * "Continue prompt"); absent → only a usage limit from the hook or the status
   * row sends the message.
   */
  lastTurn?: LastTurnReader;
  /**
   * Whether a session's conversation gained a record since a moment, for a
   * switch whose target did not start (SPEC §5); absent → never known, so no
   * continue message is kept.
   */
  conversationActivity?: ConversationActivityReader;
  /** Session shell hooks (SPEC §4); absent → no cwd hook, history still isolated via env. */
  shellHooks?: ShellHooks;
  /** waiting_input quiet window; overridable for tests. */
  statusQuietMs?: number;
  /** Periodic agent-name re-read interval; overridable for tests. */
  titleRefreshMs?: number;
}

export interface StatusEvent {
  session: string;
  status: SessionStatus;
  last_activity_at: string | null;
}

/**
 * An account switch began or ended (fork 77, continuity fix F6). The gateway
 * sends it as a status message: the session's current status, with
 * `account_switching` while the switch is in progress and without it once it
 * ended. A separate event, so the daemon's own status listeners never see a
 * status twice.
 */
export interface AccountSwitchEvent extends StatusEvent {
  account_switching?: SessionStatus;
}

/** A failure the user must see, relayed to every client as a toast (SPEC §4). */
export interface NoticeEvent {
  level: 'error' | 'warning';
  title: string;
  detail?: string;
  session?: string;
  term?: string;
  /** Why automatic continue did not move `session` at its limit (fork 77), without advice. */
  auto_continue_reason?: string;
}

export interface RenameEvent {
  session: string;
  /** User override (null → use agent_title, then osc_title, then the id prefix). */
  title: string | null;
  /** The agent's own name; carried so a live agent-title change updates the default. */
  agent_title: string | null;
  /** The terminal-title "sequence" name; carried so a live change updates the default. */
  osc_title?: string | null;
}

export type LifecycleSignal = Extract<
  AgentSignalRequest,
  { event: 'session_start' | 'session_end' }
>;

export interface SessionSwitchEvent {
  sourceSession: string;
  targetSession: string;
  targetProject: string;
  cause: 'clear' | 'resume' | 'fork';
  outcome: 'rebound' | 'focused-existing';
}

const LIVE_STATUSES: SessionStatus[] = ['starting', 'running', 'waiting_input'];

/** A kept continue message changed between a Resume's choice and its launch. */
const continueChanged = () =>
  ApiError.conflict('session_changed', 'The session changed before its resume. Resume it again.');

/**
 * Orchestrates the session state machine (SPEC §4). SQLite rows are the
 * durable truth; LegacySessionOwner owns daemon-hosted processes and the
 * independent launcher owns new persistent runtimes. Emits 'status' (StatusEvent) and
 * 'renamed' (RenameEvent).
 */
export class SessionService extends EventEmitter {
  /** Resolve current placement through stable runtime ownership for puddlang. */
  scriptRuntime(reference: string) {
    const external = this.deps.runtimeProgrammeTurns?.inspect(reference);
    if (external) return { ...external, session: this.get(external.handle.session_id) };
    const live = this.legacy.runtime(reference) ?? this.legacy.session(reference);
    if (!live) throw ApiError.conflict('agent_not_live', 'The agent has no live runtime');
    const control = live.lifecycleResource?.control;
    const agentType = this.get(live.activeSessionId).agent_type;
    // Only an adapter that declares exact automated turns (K24: Antigravity's
    // headless channel is exact, but puddlang control stays refused for it).
    if (!control || agentType === null || this.deps.adapters.get(agentType).scriptedTurns !== true)
      throw ApiError.conflict(
        'scripted_turns_unavailable',
        'This runtime has no exact automated-turn channel; use a supported agent with full native synchronisation',
      );
    return {
      handle: { runtime_id: live.runtimeId, session_id: live.activeSessionId },
      session: this.get(live.activeSessionId),
      ready: control.ready,
    };
  }

  scriptAsk(
    reference: string,
    prompt: string,
    signal: AbortSignal,
    schema?: Record<string, unknown>,
    scope?: ProgrammeOperation,
    preserveOnAbort?: () => boolean,
    dispatched?: () => void,
  ): Promise<string> {
    const runtime = this.scriptRuntime(reference);
    const live = this.legacy.runtime(runtime.handle.runtime_id);
    if (live?.lifecycleResource?.control)
      return live.lifecycleResource.control.ask(prompt, signal, schema);
    if (!scope || !this.deps.runtimeProgrammeTurns)
      throw new Error('An independent runtime ask requires durable programme identity');
    return this.deps.runtimeProgrammeTurns.ask(
      runtime.handle.runtime_id,
      scope,
      prompt,
      signal,
      schema,
      preserveOnAbort,
      dispatched,
    );
  }

  /** Stop only the programme's recorded owner, never a replacement in its old placement. */
  async stopScriptRuntime(id: string, profile: string): Promise<void> {
    const owner = this.deps.runtimes?.get(id);
    if (owner) {
      if (owner.profile_id !== profile)
        throw new ApiError(403, 'profile_scope', 'Runtime belongs to another profile');
      if (owner.state === 'exited') return;
      if (!['prepared', 'running'].includes(owner.state) || !this.deps.runtimeControls)
        throw ApiError.conflict(
          'runtime_stop_unconfirmed',
          'Runtime descendant cleanup is unconfirmed',
        );
      const sessionId = owner.active_session_id;
      await this.deps.runtimeControls.stop(
        sessionId,
        () =>
          this.deps.runtimes?.ownerOf(sessionId)?.runtime_id === id &&
          this.deps.runtimes.get(id)?.profile_id === profile,
      );
      return;
    }
    const live = this.legacy.runtime(id);
    if (!live) return;
    const sessionId = live.activeSessionId;
    await this.kill(
      sessionId,
      () =>
        this.legacy.runtime(id) === live &&
        live.activeSessionId === sessionId &&
        this.deps.projects.get(this.get(sessionId).project_id).profile_id === profile,
    );
  }
  private readonly loginChecks = new Map<number, Promise<boolean>>();
  private readonly lifecycleMutex = new KeyedMutex();
  private readonly lifecycleAdmission = new HostAdmission();
  private readonly launchBackend:
    { kind: 'independent'; launcher: RuntimeLauncher } | { kind: 'legacy' };
  private readonly legacy: LegacySessionOwner;
  private readonly environment: SessionEnvironment;
  private readonly identity: SessionIdentity;
  /** Capture bursts for an agent its launch snapshot alone identifies (K23 review). */
  private readonly snapshotCapture: SnapshotCapture;
  private shuttingDown = false;
  private readonly persistence: RuntimePersistence;

  private readonly runtimeMaintenance: SessionRuntimeService;
  private readonly preflights: MigrationPreflights;
  private readonly launchOptionsFallback: LaunchOptionsFallback;
  private readonly switchWatch: SwitchWatch;
  /**
   * Sessions with an account switch in progress, and the status each had when
   * its switch was decided (fork 77). Memory only: a restart never leaves one set.
   */
  private readonly switching = new Map<string, SessionStatus>();
  /** A switch kept shown across the model fallback's launch (K4). */
  private readonly switchHold: SwitchHold;
  /**
   * Session and account pairs whose adapter said, in `prepareLaunch`, that it
   * can put the prompts back on a resume that turns skip-permissions off (K25).
   * `resumeSpawn` takes the entry. Memory only.
   */
  private readonly promptsRestorable = new Set<string>();
  /**
   * The caller-end rule of peer agents (X14, D17): the owner's kill and every
   * archive stop the `caller`-lifetime chats below the session. Set once by
   * the daemon. Plain `kill` calls inside the daemon (migrations, puddlang, a
   * profile's end) do not run it.
   */
  private peerLifetimes: {
    callerEnded(sessionId: string, authorised: () => boolean): Promise<unknown>;
  } | null = null;

  constructor(private readonly deps: SessionServiceDeps) {
    super();
    this.launchBackend = deps.runtimeLauncher
      ? { kind: 'independent', launcher: deps.runtimeLauncher }
      : { kind: 'legacy' };
    this.runtimeMaintenance = new SessionRuntimeService(
      deps,
      // Restart runs the pre-launch step itself before stopping the owner.
      (id, guard, caller) => this.resumeCore(id, guard, undefined, caller, undefined, true),
      (account, adapter) => this.assertLoggedIn(account, adapter),
      (id, account, adapter) => this.prepareLaunch(id, account, adapter),
    );
    this.preflights = new MigrationPreflights(deps, deps.migrationPreflight);
    this.environment = new SessionEnvironment(deps);
    this.persistence = new RuntimePersistence(deps.sessions, deps.events, deps.storage);
    this.identity = new SessionIdentity(
      deps,
      this.persistence,
      (id) => this.legacy.bindRuntimeConversation(id),
      (event) => this.emit('renamed', event),
    );
    this.snapshotCapture = new SnapshotCapture({
      attempt: (id) => this.captureBySnapshot(id),
      ...(deps.snapshotCaptureDelays?.input ? { delays: deps.snapshotCaptureDelays.input } : {}),
    });
    this.legacy = new LegacySessionOwner(deps, this.environment, this.identity, this.persistence, {
      transition: (id, status) => this.transition(id, status),
      assertLegacyRuntime: (id) => this.assertLegacyRuntime(id),
      runLifecycle: (work) =>
        this.lifecycleAdmission.run(() =>
          this.lifecycleMutex.run('native-conversation-switch', work),
        ),
      emit: (event, ...args) => this.emit(event, ...args),
    });
    this.launchOptionsFallback = new LaunchOptionsFallback({
      sessions: deps.sessions,
      accounts: deps.accounts,
      ...(deps.runtimes ? { runtimes: deps.runtimes } : {}),
      events: deps.events,
      // Same admission and exclusion as any resume. Not a switch: the account
      // stays. In a switch the switch watch follows this launch too, and the
      // fallback's notice waits for its verdict (SPEC §5).
      resume: (sessionId) => {
        const watched = this.switchWatch.relaunching(sessionId);
        // The switch stays shown until this launch's verdict (K4).
        if (watched && this.switchHold.relaunching(sessionId, this.switching.get(sessionId)))
          this.announceHeld(sessionId);
        // Whether this launch reached the launcher's guard: before it, nothing
        // can have recorded intent, so a session running afterwards was started
        // by the owner's own Resume (K4 review). Marking changes no behaviour.
        let reached = false;
        const mark = () => void (reached = true);
        const launch = this.lifecycleAdmission.run(() =>
          this.lifecycleMutex.run('native-conversation-switch', () =>
            watched ? this.resumeCore(sessionId, mark, mark) : this.resumeCore(sessionId),
          ),
        );
        if (!watched) return launch;
        const settle = () => {
          if (this.switchHold.settled(sessionId)) this.announceHeld(sessionId);
        };
        return launch.then(
          async () => {
            const verdict = this.switchWatch.verdict(sessionId);
            this.switchWatch.rebind(sessionId);
            const failed = (await verdict) === 'failed';
            settle();
            return failed ? FALLBACK_REPORTED : undefined;
          },
          (error: unknown) => {
            const reported = this.switchWatch.relaunchFailed(sessionId, reached);
            settle();
            if (reported) return FALLBACK_REPORTED;
            throw error;
          },
        );
      },
      notice: (event) => this.emit('notice', event),
    });
    // Every switch's launch on the target (SPEC §5, "A switch that does not start").
    this.switchWatch = new SwitchWatch({
      sessions: deps.sessions,
      accounts: deps.accounts,
      ...(deps.runtimes ? { runtimes: deps.runtimes } : {}),
      events: deps.events,
      // A failure's event, kept message and caller record commit together.
      atomic: (work) => deps.events.transaction(work),
      ...(deps.conversationActivity ? { activitySince: deps.conversationActivity } : {}),
      notice: (event) => this.emit('notice', event),
    });
    this.switchHold = new SwitchHold({
      fallbackArmed: (id) => this.launchOptionsFallback.armed(id),
      watching: (id) => this.switchWatch.watching(id),
    });
    // Registered before the gateway's, so an exit the model fallback acts on
    // goes out with the switch still shown (K4).
    this.on('status', (event: StatusEvent) => {
      if (event.status === 'exited') this.switchHold.exited(event.session);
      this.launchOptionsFallback.observe(event);
      this.switchWatch.observe(event);
      // A hold this ends needs no announcement: the gateway sends this status next.
      this.switchHold.sweep(event.session);
    });
    // The reconciler's change after an owner's binding finishes, which publishes
    // no second status when the agent's exit already published `exited`.
    this.on('sessions-changed', () => {
      this.launchOptionsFallback.changed();
      this.switchWatch.changed();
      for (const id of this.switchHold.sweep()) this.announceHeld(id);
    });
    this.on('session-switched', (event: SessionSwitchEvent) => this.switchWatch.switched(event));
    // A status change is another chance to see the conversation; an exit is the last.
    this.on('status', (event: StatusEvent) => {
      this.snapshotCapture.once(event.session);
      if (!LIVE_STATUSES.includes(event.status)) this.snapshotCapture.cancel(event.session);
    });
    this.on('status', (event: StatusEvent) => {
      if (LIVE_STATUSES.includes(event.status)) return;
      if (this.deps.sessions.pendingHistoryIds(event.session).has(event.session)) {
        this.emit('sessions-changed', {
          projectIds: [this.deps.sessions.get(event.session).project_id],
        });
      }
    });
    this.on('session-switched', (event: SessionSwitchEvent) => {
      if (
        event.outcome !== 'rebound' ||
        !['clear', 'fork'].includes(event.cause) ||
        this.shuttingDown
      )
        return;
      // Queue behind the switch's lifecycle mutex; never await this from the
      // native hook whose delivery allows the TUI to release the old thread.
      void this.lifecycleAdmission
        .run(() =>
          this.lifecycleMutex.run('native-conversation-switch', () =>
            preserveNativeSource(
              this.deps,
              event,
              (id, guard, ref) =>
                this.resumeCore(id, (_release, prepared) => guard(prepared), guard, undefined, ref),
              () => !this.shuttingDown,
            ),
          ),
        )
        .catch((error: unknown) => {
          if (this.shuttingDown) return;
          this.emit('notice', {
            level: 'warning',
            title: 'Original conversation could not resume',
            detail: `The new conversation is preserved. Resume the original explicitly after checking it. ${error instanceof Error ? error.message : String(error)}`,
            session: event.sourceSession,
          } satisfies NoticeEvent);
        });
    });
  }

  /**
   * Daemon shutdown: PTYs are about to be killed, but their sessions must
   * KEEP their live status rows — the next boot's reconcile pass turns them
   * into `interrupted` (SPEC §4). Without this, the exit handlers would
   * record a graceful `exited` and the restart AT would lie.
   */
  beginShutdown(): void {
    this.shuttingDown = true;
    this.launchOptionsFallback.close();
    this.switchWatch.close();
    this.switchHold.close();
    this.lifecycleAdmission.close();
    this.snapshotCapture.close();
    this.identity.beginShutdown();
    this.legacy.beginShutdown();
  }

  /**
   * The owner typed into a session (the gateway's stdin). A line typed into the
   * agent's terminal may open the conversation of an agent its launch snapshot
   * alone identifies, so it starts a short capture burst (K23 review).
   */
  observeInput(sessionId: string, data: string, term: string): void {
    if (term !== 'agent') return;
    // The owner's first own input to the chat ends its unattended mark (A7),
    // before the input is forwarded. Terminal replies are not his input.
    // In a chat another chat started a key he pressed takes the chat over,
    // unless it answers a question the chat waits on (peer agents X17, D21).
    // Scrolling or clicking to watch it does not (`ownerKeyed`).
    if (ownerTyped(data)) {
      this.clearUnattended(sessionId);
      if (ownerKeyed(data)) this.peerOwner(sessionId, 'input');
    }
    if (!/[\r\n]/.test(data)) return;
    if (this.snapshotTarget(sessionId) !== null) this.snapshotCapture.burst(sessionId);
  }

  /**
   * A placement the daemon itself must capture a ref for (K23 review): an
   * interactive agent on the independent backend whose adapter has
   * `refsBySnapshot`, with no ref yet and not archived. K24 review: one that
   * synchronises natively too, as the fallback for hooks that never named its
   * conversation, but only once its launch window has passed
   * (captureBySnapshot).
   */
  private snapshotTarget(
    sessionId: string,
  ): { session: Session; account: Account; adapter: AgentAdapter } | null {
    if (this.shuttingDown || this.launchBackend.kind !== 'independent') return null;
    try {
      const session = this.deps.sessions.get(sessionId);
      if (
        session.kind !== 'agent' ||
        session.account_id === null ||
        session.agent_mode === 'headless' ||
        session.agent_session_ref !== null ||
        session.status === 'archived'
      )
        return null;
      const account = this.deps.accounts.get(session.account_id);
      const adapter = this.deps.adapters.get(session.agent_type ?? account.agent_type);
      return adapter.refsBySnapshot ? { session, account, adapter } : null;
    } catch {
      return null; // gone, or its account or agent is
    }
  }

  /** One capture attempt; true while the placement still waits for its ref. */
  private async captureBySnapshot(sessionId: string): Promise<boolean> {
    const target = this.snapshotTarget(sessionId);
    if (target === null) return false;
    // K24 review: while the launch window waits for a natively synchronised
    // session's hooks, nothing captures; a burst keeps waiting past it.
    if (target.session.native_sync === 'full' && this.identity.refs.inLaunchWindow(sessionId))
      return true;
    try {
      const captured = await this.identity.refs.refreshAvailable(
        target.session,
        target.account,
        target.adapter,
      );
      if (!captured) return true;
      this.snapshotCaptured(target.session);
      return false;
    } catch (error) {
      this.deps.storage?.noteFailure(error);
      return true;
    }
  }

  private snapshotCaptured(session: Session): void {
    if (this.shuttingDown) return;
    this.identity.refreshAgentIdentity(session.id);
    this.emit('sessions-changed', { projectIds: [session.project_id] });
  }

  /** Drain native capture before pausing the shared-store adoption it can trigger. */
  pause(): ReturnType<HostAdmission['pause']> {
    // Legacy agents have no independent journal for identity events during a pause.
    // Their first upgrade still uses the explicitly interrupting migration path.
    if (this.legacy.liveCount)
      throw new ApiError(
        503,
        'host_maintenance',
        'Daemon-owned agents require an interrupting upgrade.',
      );
    const refs = this.identity.pauseCapture();
    let lifecycle: ReturnType<HostAdmission['pause']>;
    try {
      lifecycle = this.lifecycleAdmission.pause();
    } catch (error) {
      refs.release();
      throw error;
    }
    const resumeObservations = this.legacy.pauseObservations();
    // The switch watch writes nothing until release. Its transcript reads only
    // read, and their decisions wait for the release.
    const releaseWatch = this.switchWatch.pause();
    let adoption: ReturnType<HostAdmission['pause']> | undefined;
    let released = false;
    return {
      drain: async (timeoutMs = 30_000) => {
        const deadline = performance.now() + timeoutMs;
        await refs.drain(timeoutMs);
        await lifecycle.drain(deadline - performance.now());
        if (released || this.shuttingDown)
          throw new Error('Native observation pause ended before drainage');
        adoption ??= this.identity.pauseAdoption();
        await adoption.drain(deadline - performance.now());
      },
      release: () => {
        if (released) return;
        released = true;
        adoption?.release();
        lifecycle.release();
        refs.release();
        resumeObservations();
        releaseWatch();
      },
    };
  }

  /** Await native identity/switch and shared-store observations admitted before shutdown. */
  async drainObservations(): Promise<void> {
    this.beginShutdown();
    await Promise.all([this.identity.drain(), this.lifecycleAdmission.drain()]);
  }

  get(id: string): Session {
    return this.withComputed(this.deps.sessions.get(id));
  }

  /** Removed as each control is routed through the adopted external backend. */
  assertLegacyRuntime(id: string): void {
    if (this.deps.sessions.get(id).kind === 'huddle')
      throw ApiError.conflict(
        'huddle_control_required',
        'Use huddle lifecycle controls for this placement',
      );
    if (this.deps.runtimes?.ownerOf(id)) {
      throw ApiError.conflict(
        'runtime_reconciliation_required',
        'This placement has an independent runtime awaiting reconciliation; its work has not been stopped.',
      );
    }
  }

  list(
    filter: { project_id?: string; profile_id?: string; status?: SessionStatus } = {},
  ): Session[] {
    const pending = this.deps.sessions.pendingHistoryIds();
    return this.deps.sessions
      .list({ ...filter, status: undefined })
      .filter(
        (s) =>
          !pending.has(s.id) ||
          this.keepTemporarySession(s.id, this.persistence.state(s.id)?.status ?? s.status),
      )
      .map((s) => this.withComputed(s))
      .filter((s) => filter.status === undefined || s.status === filter.status);
  }

  private keepTemporarySession(id: string, status: SessionStatus): boolean {
    return (
      LIVE_STATUSES.includes(status) ||
      this.deps.runtimes?.ownerOf(id) != null ||
      this.deps.ptys.liveTerms(id).length > 0
    );
  }

  /** Match list()'s pending observations without filesystem probes or full session allocations. */
  projectSessionCounts(profileId?: string): Map<string, ProjectSessionCounts> {
    const counts = new Map<string, ProjectSessionCounts>();
    const pending = this.deps.sessions.pendingHistoryIds();
    for (const row of this.deps.sessions.statusRows(profileId)) {
      const status = this.persistence.state(row.id)?.status ?? row.status;
      if (status === 'archived') continue;
      if (pending.has(row.id) && !this.keepTemporarySession(row.id, status)) continue;
      let entry = counts.get(row.project_id);
      if (!entry)
        counts.set(
          row.project_id,
          (entry = { total: 0, running: 0, waiting_input: 0, interrupted: 0 }),
        );
      entry.total++;
      if (status === 'running' || status === 'waiting_input' || status === 'interrupted')
        entry[status]++;
    }
    return counts;
  }

  /**
   * Renames the puddle session only — the git branch is untouched (SPEC §6).
   * An empty title CLEARS the user override, so the display name reverts to the
   * agent's own name (`agent_title`), then the terminal-title name (`osc_title`),
   * then the session-id prefix.
   */
  rename(id: string, title: string): Session {
    this.deps.sessions.get(id);
    const trimmed = title.trim();
    this.deps.sessions.setTitle(id, trimmed === '' ? null : trimmed);
    const session = this.get(id);
    this.emit('renamed', {
      session: id,
      title: session.title,
      agent_title: session.agent_title ?? null,
      osc_title: session.osc_title ?? null,
    } satisfies RenameEvent);
    return session;
  }

  /**
   * An agent chat's own peer switch (peer agents X7, fork 105). Null follows the
   * profile's `peerControl`, false keeps peer authority from this chat. Stored
   * only: grants and their revocation are X10, so nothing reaches the agent.
   */
  setPeerControl(id: string, value: boolean | null): Session {
    const session = this.get(id);
    if (session.kind !== 'agent')
      throw ApiError.badRequest('peer_control_agent_only', 'Only an agent chat has a peer switch');
    this.deps.sessions.setPeerControl(id, value);
    this.emit('sessions-changed', { projectIds: [session.project_id] });
    return this.get(id);
  }

  /**
   * POST /api/sessions/:id/peer/hand-back (fork 116, peer agents X17): the owner
   * hands a chat he took over back to the chat that started it. 404 for an
   * unknown chat, 409 `peer_no_caller` when no other chat started it, and a
   * chat not taken over changes nothing.
   */
  handBackPeer(id: string): Session {
    const session = this.get(id);
    const takeover = this.deps.peerTakeover;
    if (!takeover) throw new ApiError(404, 'not_found', 'Peer chats are not available here');
    if (takeover.handBack(id)) this.emit('sessions-changed', { projectIds: [session.project_id] });
    return this.get(id);
  }

  /**
   * The owner's free input, Resume or answer reaches the peer takeover (X17).
   * A failed write never stops his input: only the error's name is logged.
   */
  private peerOwner(sessionId: string, kind: 'input' | 'resume' | 'answered'): void {
    const takeover = this.deps.peerTakeover;
    if (!takeover) return;
    try {
      let taken = false;
      if (kind === 'input') taken = takeover.ownerInput(sessionId);
      else if (kind === 'resume') taken = takeover.ownerResume(sessionId);
      else takeover.ownerAnswered(sessionId);
      if (taken)
        this.emit('sessions-changed', {
          projectIds: [this.deps.sessions.get(sessionId).project_id],
        });
    } catch (error) {
      console.warn(
        `peer takeover: recording the owner's ${kind} failed (${error instanceof Error ? error.name : 'unknown'})`,
      );
    }
  }

  /**
   * Whether the selected runtime release passes a stored model and effort to
   * `agent` (peer agents X3: the release names that agent).
   */
  private launchOptionsSupported(agent: string): boolean {
    // The legacy backend builds the arguments in this daemon.
    return this.launchBackend.kind === 'independent'
      ? this.launchBackend.launcher.launchOptionsSupported(agent)
      : true;
  }

  private settingsAdapter(session: Session): AgentAdapter | null {
    return session.agent_type && this.deps.adapters.has(session.agent_type)
      ? this.deps.adapters.get(session.agent_type)
      : null;
  }

  /** The stored model and effort, and whether a choice can be stored (fork 64). */
  agentSettings(id: string): AgentSettings {
    const session = this.get(id);
    return agentSettingsOf(session, this.settingsAdapter(session), (agent) =>
      this.launchOptionsSupported(agent),
    );
  }

  /**
   * Replaces the stored model and effort (fork 64, chat-mode C29). Stored only:
   * nothing is typed into the agent and nothing is stopped. The next launch
   * or resume passes the choice, which the chat's Apply runs as a restart.
   */
  updateAgentSettings(id: string, request: AgentSettingsRequest): AgentSettings {
    const session = this.get(id);
    const adapter = this.settingsAdapter(session);
    checkAgentSettings(session, adapter, request, (agent) => this.launchOptionsSupported(agent));
    this.deps.sessions.setLaunchOptions(id, request);
    this.emit('sessions-changed', { projectIds: [session.project_id] });
    return this.agentSettings(id);
  }

  async create(
    input: CreateSessionRequest,
    agentMode: NonNullable<Session['agent_mode']> = 'interactive',
    programme?: ProgrammeOperation,
    creation?: SessionCreationCaller,
    /**
     * Private to the daemon, never on the wire. `unattended`: a chat a huddle
     * spawned with nobody present (artifacts and schedules A7). Its launches
     * carry the adapter's `unattendedEnv()` until the owner takes over.
     * `origin`: the create route's lease, remote or local (peer agents X10,
     * rule 9), recorded beside the runtime binding. `launchNote: 'omit'`: a
     * peer child (peer agents X37, D29) launches with no prompt at all, so its
     * first native turn is its caller's first ask, which carries the folder
     * note in the child header instead. Only managed creation in a joined
     * folder may pass it. Huddle spawns and puddlang keep their note.
     */
    options?: { unattended?: boolean; origin?: 'remote' | 'local'; launchNote?: 'omit' },
  ): Promise<Session> {
    const omitNote = options?.launchNote === 'omit';
    if (omitNote && (!creation || !input.join_worktree))
      throw new Error('Only managed creation in a joined folder may omit the launch note');
    if (creation) {
      if (
        programme ||
        this.launchBackend.kind !== 'independent' ||
        (input.kind ?? 'agent') !== 'agent' ||
        input.separate_branch !== false ||
        input.separate_worktree !== false ||
        !input.join_worktree ||
        input.prompt !== undefined
      )
        throw new Error(
          'Managed creation requires an independent agent in an explicit existing worktree; prompt it separately',
        );
      creation.check();
    }
    const project = this.deps.projects.get(input.project_id);
    const profile = this.deps.profiles.get(project.profile_id);
    const repo = this.deps.repos.get(project.repo_id);
    const chat = project.kind === 'chat';
    assertChatShared(project.kind, repo.path, input);
    await this.admitCreateStorage(repo.path);

    // A terminal session has no account/agent — it forks off into its own path
    // (a shell in the worktree, no onboarding, no conversation — SPEC §4).
    if ((input.kind ?? 'agent') === 'terminal') {
      if (agentMode === 'headless')
        throw ApiError.badRequest('agent_mode', 'Terminal placements cannot use headless mode');
      if (input.model !== undefined || input.effort !== undefined)
        throw ApiError.badRequest(
          'launch_options_unsupported',
          'A terminal has no agent to launch with a model or effort',
        );
      return this.createTerminal(input, project, profile, repo);
    }
    if (input.cwd !== undefined) {
      throw ApiError.badRequest('cwd_terminal_only', 'cwd applies to terminal sessions only');
    }
    if (input.account_id === undefined) {
      throw ApiError.badRequest('account_required', 'an agent session needs an account_id');
    }
    // Agents get their own branch and directory by default, except in a chat project.
    const separateBranch = !chat && input.separate_branch !== false;
    const separateWorktree = !chat && input.separate_worktree !== false;
    // Every launch refusal that needs no write, in its order (memory and
    // history M16a). Windows: an interactive agent's first prompt goes on its
    // command line (headless turns send it on stdin), so one too long is
    // refused there, before any worktree, session row or launch intent exists.
    // It is measured with each launch text the worktree it lands in may give
    // it, onboarding notes too. A chat's first message goes alone.
    const preflight = await this.preflightLaunch({
      profileId: project.profile_id,
      accountId: input.account_id,
      agentMode,
      model: input.model,
      effort: input.effort,
      skipPermissions: input.skip_permissions,
      prompts: () => {
        if (omitNote) return [''];
        if (chat) return [input.prompt ?? ''];
        const settings = this.deps.profiles.getSettings(project.profile_id);
        return worktreeFreshness(input, separateBranch, separateWorktree).map((fresh) =>
          launchPrompt(settings, repo.onboarding_notes, input.prompt, fresh),
        );
      },
      recordLogin: true,
    });
    if (!preflight.ok)
      throw new ApiError(preflight.status, preflight.code, preflight.message, preflight.details);
    const { account, adapter, skip, launchChoice } = preflight;
    const sessionId = randomUUID();
    // Before the worktree and the placement exist, so a refused floor leaves nothing behind.
    // The notice waits for the row: a create that fails later raises none.
    // Every worktree of a repository shares one agent memory, so the
    // repository stands in for the worktree that does not exist yet.
    const sharedConfigError = await this.prepareLaunchQuietly(
      sessionId,
      account,
      adapter,
      repo.path,
    );
    const worktree = await this.resolveSessionWorktree({
      repo,
      profile,
      sessionId,
      input,
      separateBranch,
      separateWorktree,
      chat,
    });
    await this.deps.storage?.assertAdmission([worktree.worktreePath]);
    creation?.check();
    const session = this.deps.sessions.create(
      {
        id: sessionId,
        project_id: project.id,
        account_id: account.id,
        worktree_path: worktree.worktreePath,
        base_branch: worktree.baseBranch,
        branch: worktree.branch,
        separate_branch: separateBranch,
        branch_owned: worktree.created,
        kind: 'agent',
        agent_type: account.agent_type,
        agent_mode: agentMode,
        title: input.title ?? null,
        skip_permissions: skip,
        agent_model: launchChoice.model,
        agent_effort: launchChoice.effort,
        ...(options?.unattended === true ? { unattended: true } : {}),
      },
      this.deps.runtimeLauncher ? programme : undefined,
      creation,
    );
    this.raisePreLaunchNotice(sessionId, account, sharedConfigError);

    // Every freshly created worktree onboards — and only those (SPEC §4).
    // Attaching to an existing shared worktree is a reuse, like a hand-off:
    // the environment already exists, so no onboarding — but other agents may
    // be working in that same directory, so the prompt carries a concurrency
    // heads-up rather than going in bare. The launch text is the profile's
    // template (Settings → Sessions), falling back to the built-in default.
    // A chat project's chats (fork 65) are conversations, not tasks in a
    // worktree: the first message goes alone, with neither text. A peer child
    // gets no launch text at all (X37): its header carries the folder note.
    const settings = this.deps.profiles.getSettings(project.profile_id);
    const preamble = omitNote
      ? ''
      : chat
        ? (input.prompt ?? '')
        : launchPrompt(settings, repo.onboarding_notes, input.prompt, worktree.created);
    const fields = launchFields(adapter, launchChoice);
    const launchOpts = {
      // The account's command flags (28.37), less what the session's own choice sets.
      ...launchCommandArgs(this.deps.accounts, account, adapter, fields),
      worktreePath: worktree.worktreePath,
      sessionId,
      // A cleared template with no task prompt means no initial prompt at all.
      prompt: preamble === '' ? undefined : preamble,
      skipPermissions: skip,
      configDir: account.config_dir,
      ...fields,
    };
    // Keep the durable placement for ownership/recovery, but do not offer an
    // unused launch in saved history. Explicit/onboarding prompts are real work.
    if (launchOpts.prompt === undefined && adapter.conversationDiscovery)
      this.deps.sessions.deferHistory(sessionId);
    const spawn = async () => {
      await this.spawnAgent(
        sessionId,
        worktree.worktreePath,
        account,
        adapter,
        adapter.launchArgs(launchOpts),
        'starting',
        launchOpts,
        undefined,
        programme,
        undefined,
        undefined,
        creation,
        undefined,
        false,
        options?.origin,
      );
      if (input.prompt?.trim()) this.recordPrompt(sessionId);
    };
    if (
      agentMode !== 'headless' &&
      this.launchBackend.kind === 'independent' &&
      adapter.refsBySnapshot
    )
      await this.identity.refs.launchBySnapshot(
        session,
        account,
        adapter,
        spawn,
        () => this.snapshotCaptured(session),
        ...(this.deps.snapshotCaptureDelays?.launch
          ? [this.deps.snapshotCaptureDelays.launch]
          : []),
      );
    else if (agentMode === 'headless' || this.launchBackend.kind === 'independent') await spawn();
    else
      await this.identity.refs.launchAndCapture(
        session,
        account,
        adapter,
        launchOpts,
        spawn,
        () => this.identity.refreshAgentIdentity(sessionId),
        (error, phase) => {
          // Minted-id launches run after the HTTP response has returned, so no
          // request remains to carry an unexpected spawn/capture failure.
          const detail = (error as Error).message;
          console.warn(`agent ${phase} ${sessionId} failed: ${detail}`);
          if (phase === 'spawn') {
            this.emit('notice', {
              level: 'error',
              title: `${adapter.displayName} failed to start`,
              detail,
              session: sessionId,
              term: 'agent',
            } satisfies NoticeEvent);
          }
        },
      );
    this.legacy.bindRuntimeConversation(sessionId);
    // Adopt-after-first-write: the conversation file rarely exists this early,
    // so this is a best-effort first attempt; the waiting_input flip retries.
    this.identity.scheduleAdopt(sessionId);
    this.deps.events.record(sessionId, 'created', {
      branch: worktree.branch,
      base_ref: worktree.baseRef,
      account_id: account.id,
      skip_permissions: skip,
      separate_branch: separateBranch,
      branch_owned: worktree.created,
      worktree_created: worktree.created,
    });
    // Only the worktree's creator watches its .puddle/ markers: in a shared
    // worktree, concurrent watchers would race to claim `session-title`.
    if (worktree.created) this.deps.onboarding.watch(sessionId, repo.id, worktree.worktreePath);
    this.deps.projects.touch(project.id);
    return this.get(session.id);
  }

  /**
   * A terminal session (SPEC §4): a plain shell PTY in a worktree, with no
   * account, no agent, and no onboarding. Unlike agent sessions it defaults to
   * the shared base-branch worktree (`separate_branch` off) — a scratch shell
   * usually wants the branch as-is, not a fresh one. There is no conversation
   * to adopt and no `.puddle/` markers to watch.
   */
  /**
   * Picks the worktree a new session lands in from the two independent axes
   * (SPEC §4): `separate_branch` (a fresh branch in its own worktree, vs. the
   * base branch) and `separate_worktree` (its own directory, vs. sharing one).
   * A separate branch always gets its own directory; only a base-branch session
   * may share. `join_session` shares a specific existing session's directory;
   * otherwise sharing uses the base branch's canonical shared worktree. Shared
   * by both the agent and terminal create paths.
   */
  private async resolveSessionWorktree(opts: {
    repo: ReturnType<RepoStore['get']>;
    profile: ReturnType<ProfileStore['get']>;
    sessionId: string;
    input: CreateSessionRequest;
    separateBranch: boolean;
    /** Effective directory axis (its own default already applied per kind). */
    separateWorktree: boolean;
    /**
     * A chat project (fork 65): the session lands in the registered clone on the
     * branch checked out there, or nothing is created. `assertChatShared` has
     * already refused every other axis and directory.
     */
    chat?: boolean;
  }): Promise<CreateWorktreeResult> {
    const { repo, profile, sessionId, input, separateBranch, separateWorktree } = opts;
    if (opts.chat)
      return this.deps.worktrees.attachShared({
        repo,
        baseBranch: input.base_branch,
        chatFolder: true,
      });

    if (separateBranch) {
      // A separate branch always gets its own directory; an explicit request to
      // share one alongside it is a contradiction.
      if (input.separate_worktree === false) {
        throw ApiError.badRequest(
          'shared_worktree_needs_shared_branch',
          'sharing a working directory requires working on the base branch — disable separate branch first',
        );
      }
      if (input.join_worktree !== undefined) {
        throw ApiError.badRequest(
          'join_needs_shared_branch',
          'joining an existing directory requires working on the base branch — disable separate branch first',
        );
      }
      return this.deps.worktrees.create({
        repo,
        sessionId,
        baseBranch: input.base_branch,
        requestedBranch: input.branch,
        title: input.title ?? null,
        prompt: input.prompt ?? null,
        branchPrefix: profile.branch_prefix,
      });
    }

    // Base branch (no separate branch): a `branch` name makes no sense here.
    if (input.branch !== undefined) {
      throw ApiError.badRequest(
        'branch_with_shared',
        'a session without a separate branch works directly on the base branch; omit branch',
      );
    }

    // Land in a specific existing worktree (the clone or any other on the branch).
    if (input.join_worktree !== undefined) {
      return this.deps.worktrees.joinWorktree({ repo, worktreePath: input.join_worktree });
    }

    // Own new directory on the base branch, or the branch's default shared
    // directory (the clone if on that branch, else the canonical shared
    // worktree) when the caller shares one.
    return separateWorktree
      ? this.deps.worktrees.createOnBase({ repo, sessionId, baseBranch: input.base_branch })
      : this.deps.worktrees.attachShared({ repo, baseBranch: input.base_branch });
  }

  /** Internal one-shot execution; resume always starts an ordinary shell. */
  /**
   * The free-space admission `create` meets first, for a caller that must
   * refuse before a write of its own (the artifact chat's folder trust, A3).
   */
  async admitCreateStorage(repoPath: string): Promise<void> {
    await this.deps.storage?.assertAdmission([...(this.deps.storagePaths ?? []), repoPath]);
  }

  async createCommandTerminal(
    input: CreateSessionRequest,
    command: TerminalCommand,
  ): Promise<Session> {
    // Windows: a session shell that cannot run Puddle's hook, or a command the
    // wrapper cannot pass to cmd.exe, is refused before a worktree or session
    // row exists: a refused run must not leave an exited (and shell-resumable)
    // session. refuseWindowsTerminal keeps the shell check as a backstop.
    if ((this.deps.platform ?? process.platform) === 'win32')
      await this.admitWindowsCommand(command);
    const project = this.deps.projects.get(input.project_id);
    const repo = this.deps.repos.get(project.repo_id);
    assertChatShared(project.kind, repo.path, input);
    return this.createTerminal(
      { ...input, kind: 'terminal' },
      project,
      this.deps.profiles.get(project.profile_id),
      repo,
      command,
    );
  }

  private async createTerminal(
    input: CreateSessionRequest,
    project: ReturnType<ProjectStore['get']>,
    profile: ReturnType<ProfileStore['get']>,
    repo: ReturnType<RepoStore['get']>,
    command?: TerminalCommand,
  ): Promise<Session> {
    await this.deps.storage?.assertAdmission([...(this.deps.storagePaths ?? []), repo.path]);
    const separateBranch = input.separate_branch === true; // default off for terminals
    const separateWorktree = input.separate_worktree === true; // terminals: share by default
    const sessionId = randomUUID();
    const worktree = await this.resolveSessionWorktree({
      repo,
      profile,
      sessionId,
      input,
      separateBranch,
      separateWorktree,
      chat: project.kind === 'chat',
    });
    await this.deps.storage?.assertAdmission([worktree.worktreePath]);
    const session = this.deps.sessions.create({
      id: sessionId,
      project_id: project.id,
      account_id: null,
      worktree_path: worktree.worktreePath,
      base_branch: worktree.baseBranch,
      branch: worktree.branch,
      separate_branch: separateBranch,
      kind: 'terminal',
      agent_type: null,
      title: input.title ?? null,
      skip_permissions: false,
      // Validated before the row exists, so a bad cwd leaves no half-made session.
      cwd: this.validateCwd(worktree.worktreePath, input.cwd),
    });
    await this.spawnTerminal(sessionId, this.startDirOf(session), command);
    this.deps.events.record(sessionId, 'created', {
      branch: worktree.branch,
      base_ref: worktree.baseRef,
      kind: 'terminal',
      separate_branch: separateBranch,
      worktree_created: worktree.created,
    });
    this.deps.projects.touch(project.id);
    return this.get(session.id);
  }

  /**
   * Launches (or relaunches) a terminal session's shell on the `agent` PTY term
   * so the existing terminal view attaches to it unchanged. No status detector:
   * a shell only flips `starting → running` on first output and `→ exited` when
   * it dies (SPEC §4).
   */
  /**
   * Validates a requested terminal start directory and returns it in the
   * WORKTREE-RELATIVE form the column stores, or null for the worktree root.
   *
   * Relative so the stored value cannot drift from `worktree_path`, and run
   * through the same containment guard the file routes use, so a `..` can never
   * name a directory outside the worktree.
   */
  private validateCwd(worktreeRoot: string, cwd: string | undefined): string | null {
    if (cwd === undefined || cwd === '') return null;
    const absolute = containedPath(worktreeRoot, cwd);
    if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
      throw ApiError.badRequest('cwd_not_a_directory', `cwd '${cwd}' is not a directory`);
    }
    // Stored and sent root-relative, `/`-separated on every host (a no-op on POSIX).
    const rel = relative(worktreeRoot, absolute).split(sep).join('/');
    return rel === '' ? null : rel;
  }

  /**
   * Where this session's shells start: its recorded `cwd` under the worktree,
   * else the worktree root. Falls back to the root if the directory has since
   * been deleted — a stale `cwd` must not make the session unspawnable.
   */
  private startDirOf(session: Session): string {
    const cwd = session.cwd ?? null;
    if (cwd === null || cwd === '') return session.worktree_path;
    const absolute = join(session.worktree_path, cwd);
    return existsSync(absolute) && statSync(absolute).isDirectory()
      ? absolute
      : session.worktree_path;
  }

  private async spawnTerminal(
    sessionId: string,
    worktreePath: string,
    command?: TerminalCommand,
    beforeLaunch?: RuntimeLaunchGuard,
  ): Promise<void> {
    this.assertLegacyRuntime(sessionId);
    if ((this.deps.platform ?? process.platform) === 'win32') {
      const before = this.deps.sessions.get(sessionId).status;
      await this.refuseWindowsTerminal(sessionId);
      // The first probe starts PowerShell (up to two 20 s attempts) outside
      // any lock: a kill or archive in that window must not be overtaken by
      // a launch into a stopped session or a removed worktree.
      this.assertLegacyRuntime(sessionId);
      const after = this.deps.sessions.get(sessionId);
      if (after.status !== before)
        throw ApiError.conflict(
          'session_changed',
          'The session changed while its shell was being checked.',
        );
      if (!existsSync(after.worktree_path))
        throw ApiError.conflict('worktree_missing', 'worktree is gone');
    }
    if (this.launchBackend.kind === 'independent') {
      try {
        await this.launchBackend.launcher.launch(
          sessionId,
          (hooks) => {
            const { shell, args, env } = this.environment.shellSpawnParts(sessionId, false, hooks);
            // POSIX: /bin/sh -c; Windows: the inline Node wrapper (terminal-command.ts).
            const spawn = command
              ? terminalCommandSpawn(command, shell, args, this.deps.platform ?? process.platform)
              : { file: shell, args };
            return {
              file: spawn.file,
              args: spawn.args,
              cwd: command?.cwd ?? worktreePath,
              env: { ...env, ...command?.env },
              cols: 120,
              rows: 32,
            };
          },
          { codeRunDirectory: command?.managedRunDirectory, beforeLaunch },
        );
      } catch (error) {
        // Prepared intent may already be executing. Never erase that ownership
        // or fall back to another spawn after a missing supervisor response.
        if (
          !this.deps.runtimes?.ownerOf(sessionId) &&
          !this.shuttingDown &&
          this.deps.sessions.get(sessionId).status !== 'archived'
        ) {
          this.transition(sessionId, 'exited');
          this.deps.events.record(sessionId, 'spawn_failed', { message: String(error) });
        }
        throw error;
      }
      return;
    }
    this.legacy.spawnTerminal(sessionId, worktreePath, command);
  }

  /**
   * Windows terminals run PowerShell with Puddle's hook, and a PowerShell host
   * in ConstrainedLanguage mode is refused through spawn_failed before any
   * launch intent. A one-shot command terminal runs through the inline Node
   * wrapper, which hands over to that same shell (terminal-command.ts).
   */
  /**
   * A Windows command terminal's checks that need no session row: the session
   * shell's language mode, and that the wrapper can carry every command (a
   * batch file whose arguments cmd.exe cannot hold throws
   * `UnsafeCmdArgumentError`). The plan built here is discarded; the launch
   * builds its own with the session's shell. Both refusals are spawn_failed.
   */
  private async admitWindowsCommand(command: TerminalCommand): Promise<void> {
    try {
      await this.environment.requireUsableShell();
      // Any absolute programme stands in for the shell, which is not checked here.
      terminalCommandSpawn(command, process.execPath, [], 'win32');
    } catch (error) {
      throw new ApiError(500, 'spawn_failed', (error as Error).message);
    }
  }

  private async refuseWindowsTerminal(sessionId: string): Promise<void> {
    try {
      await this.environment.requireUsableShell();
    } catch (error) {
      if (!this.shuttingDown && this.deps.sessions.get(sessionId).status !== 'archived') {
        this.transition(sessionId, 'exited');
        this.deps.events.record(sessionId, 'spawn_failed', { message: (error as Error).message });
      }
      throw new ApiError(500, 'spawn_failed', (error as Error).message);
    }
  }

  /** Discovery is metadata; admission and exact native attachment remain launch responsibilities. */
  async attachBackground({
    accountId,
    conversationId,
    source: exact,
  }: NativeBackgroundFork): Promise<void> {
    await this.lifecycleAdmission.run(() =>
      this.lifecycleMutex.run('native-conversation-switch', async () => {
        const event = await attachNativeBackground(
          this.deps,
          accountId,
          conversationId,
          (id, guard) =>
            this.resumeCore(
              id,
              (_release, prepared) => guard(prepared),
              guard,
              undefined,
              exact?.childRef,
            ),
          () => !this.shuttingDown,
          exact,
        );
        if (event) this.emit('session-switched', event);
      }),
    );
  }

  /**
   * `continuePending`: the explicit Resume (the route) and the daemon's boot
   * pass. It sends, once, the continue message a failed switch kept (SPEC §5,
   * "A switch that does not start") in place of the restart note. Every other
   * launch of the session drops that message.
   *
   * `byOwner`: the owner pressed Resume (the route). It ends an unattended
   * chat's mark (artifacts and schedules A7): this launch goes without the
   * adapter's unattended variables, and the mark is cleared for good at the
   * launch's last step before durable intent, so a refused Resume keeps it.
   * Boot auto-resume and every other caller leave it.
   */
  async resume(
    id: string,
    options: {
      continuePending?: boolean;
      byOwner?: boolean;
      /** The Resume route's lease (peer agents X10, rule 9). Absent keeps the previous origin. */
      origin?: 'remote' | 'local';
      /**
       * The daemon's boot pass (account switching K26.3): a kept continue
       * message goes only into the conversation it was written for. A launch
       * that starts a new conversation (K22) drops it instead.
       */
      atBoot?: boolean;
    } = {},
  ): Promise<Session> {
    return this.lifecycleMutex.run('native-conversation-switch', () =>
      this.resumeCore(
        id,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        options.continuePending,
        options.byOwner,
        options.origin,
        options.atBoot,
      ),
    );
  }

  /** Private orchestrator entry: normal resume, with authority and atomic launch attribution. */
  async resumeForCaller(id: string, caller: SessionLaunchCaller): Promise<Session> {
    return this.lifecycleMutex.run('native-conversation-switch', () => {
      caller.check();
      if (this.launchBackend.kind !== 'independent')
        throw new Error('Orchestrated resume requires an independent runtime');
      return this.resumeCore(id, () => caller.check(), undefined, caller);
    });
  }

  private async resumeCore(
    id: string,
    beforeLaunch?: RuntimeLaunchGuard,
    beforeLegacySpawn?: () => void,
    caller?: SessionLaunchCaller,
    exactRef?: string,
    launchPrepared = false,
    continuePending = false,
    byOwner = false,
    origin?: 'remote' | 'local',
    atBoot = false,
  ): Promise<Session> {
    this.assertLegacyRuntime(id);
    const session = this.deps.sessions.get(id);
    await this.deps.storage?.assertAdmission([
      ...(this.deps.storagePaths ?? []),
      session.worktree_path,
    ]);
    // K22: a conversation the agent cannot resume is started fresh in this
    // placement. The catalogue lists neither an empty chat nor one never
    // saved, so it may already read as missing.
    const restartFrom = await this.unstartedRef(session, exactRef);
    if (session.conversation_missing && restartFrom === null) {
      throw ApiError.conflict(
        'conversation_missing',
        'the native conversation no longer exists; this placement cannot resume',
      );
    }
    if (session.conversation_id !== null && session.conversation_id !== undefined) {
      const owner = this.legacy.conversation(session.conversation_id);
      if (owner && owner.activeSessionId !== id) {
        const existing = this.deps.sessions.get(owner.activeSessionId);
        throw ApiError.conflict(
          'conversation_live',
          'this native conversation is already running in another placement',
          { existing_session_id: existing.id, existing_project_id: existing.project_id },
        );
      }
    }
    if (session.status !== 'exited' && session.status !== 'interrupted') {
      throw ApiError.conflict(
        'not_resumable',
        `session is ${session.status}; only exited or interrupted sessions resume`,
      );
    }
    if (!existsSync(session.worktree_path)) {
      throw ApiError.conflict(
        'worktree_missing',
        'worktree is gone; the session can only be archived',
      );
    }
    // A terminal session has no conversation to resume — a shell process cannot
    // be reattached across a restart — so "resume" just relaunches a fresh
    // shell, in the SAME directory it was opened in (`cwd`, SPEC §4).
    if (session.kind === 'terminal') {
      const wasInterrupted = session.status === 'interrupted';
      await this.spawnTerminal(session.id, this.startDirOf(session), undefined, beforeLaunch);
      if (!this.deps.runtimes?.usesExternalTerminals(session.id))
        this.transition(session.id, 'running');
      this.deps.events.record(id, 'resumed', { was_interrupted: wasInterrupted });
      return this.get(id);
    }
    if (session.account_id === null || session.agent_type === null) {
      throw ApiError.conflict('not_resumable', 'session has no agent to resume');
    }
    const account = this.deps.accounts.get(session.account_id);
    const project = this.deps.projects.get(session.project_id);
    const adapter = this.deps.adapters.get(session.agent_type);
    if (!adapter.capabilities.resume) {
      throw ApiError.badRequest(
        'resume_unsupported',
        `${adapter.displayName} cannot resume conversations`,
      );
    }
    assertBinaryAvailable(adapter); // before assertLoggedIn — see its doc comment
    await this.assertLoggedIn(account, adapter);
    if (!launchPrepared)
      await this.prepareLaunch(id, account, adapter, {
        // Nothing saved is resumed: an unstarted conversation starts again (K22),
        // and a headless session without a ref starts a new one.
        freshConversation:
          restartFrom !== null || (session.agent_mode === 'headless' && !session.agent_session_ref),
      });
    // A live native creation identified both conversations. Legacy repair can
    // select a sibling born in the same worktree and is only for manual resume.
    let ref = exactRef;
    let freshRef: string | undefined;
    if (restartFrom !== null) {
      if (this.deps.sessions.get(id).agent_session_ref !== restartFrom.ref)
        throw ApiError.conflict(
          'conversation_changed',
          'The native conversation changed before resume',
        );
      // Before any write: an older owner would start the agent under the placement id.
      if (
        this.launchBackend.kind === 'independent' &&
        !this.launchBackend.launcher.freshRefsSupported()
      )
        throw ApiError.conflict(
          'conversation_restart_unsupported',
          'Update the runtime to start this session in a new conversation',
        );
      // A taken id needs a new one. An id nothing holds starts again as it is,
      // so the placement keeps its ref.
      freshRef = restartFrom.state === 'empty' ? randomUUID() : restartFrom.ref;
      ref = undefined;
    } else if (exactRef !== undefined) {
      if (session.agent_session_ref !== exactRef)
        throw ApiError.conflict(
          'conversation_changed',
          'The native conversation changed before resume',
        );
    } else if (session.agent_mode !== 'headless' || session.agent_session_ref) {
      ref = await this.identity.refs.resolveForResume(
        session,
        account,
        adapter,
        this.deps.runtimePriorRefs?.(session.id),
      );
    }

    const wasInterrupted = session.status === 'interrupted';
    // At boot a kept message never goes into a new conversation: it was written
    // for the old one, and this launch drops it (account switching K26.3).
    const offers = continuePending && !(atBoot && restartFrom !== null);
    // Read after every await above, and consumed only at the launch's guard.
    const pending = offers ? this.deps.sessions.pendingContinue(id) : null;
    const { skip } = await this.resumeSpawn(session, account, adapter, project.profile_id, ref, {
      // A new conversation has nothing to be told about: no note becomes its first prompt.
      interruptedNote: wasInterrupted && freshRef === undefined,
      ...(freshRef === undefined ? {} : { freshRef }),
      beforeLaunch,
      beforeLegacySpawn,
      caller,
      takesContinue: offers,
      ...(pending === null ? {} : { pendingContinue: pending }),
      ...(byOwner ? { byOwner: true } : {}),
      ...(origin === undefined ? {} : { origin }),
    });
    // A Resume that sent a kept continue message names it by digest, never its
    // text (fork 78): Claude writes the message after this marker, so the chat
    // folds it here, as it does for the switch's own marker. resumeSpawn took
    // the message at its guard, or threw. An ordinary Resume names nothing, so
    // a message the owner types after it always shows as his.
    const continued = pending?.trim();
    // Nothing was saved under the id: perhaps never, perhaps a deleted chat.
    // Say so, since the owner expects the conversation to continue.
    if (restartFrom?.state === 'absent')
      this.emit('notice', {
        level: 'warning',
        title: 'Started a new conversation',
        detail: `${adapter.displayName} has no saved conversation for this session, so it started a new one.`,
        session: id,
      } satisfies NoticeEvent);
    this.deps.events.record(id, 'resumed', {
      was_interrupted: wasInterrupted,
      skip_permissions: skip,
      ...(continued
        ? { prompt_sha256: createHash('sha256').update(continued, 'utf8').digest('hex') }
        : {}),
    });
    this.deps.onboarding.watch(id, project.repo_id, session.worktree_path);
    return this.get(id);
  }

  /**
   * Shared resume spawn path for `resume` and `migrate` (SPEC §11.4). The
   * permissions gate is RE-EVALUATED for THIS account at THIS moment — a
   * session that ran without prompts loses the flag if the gate has since
   * closed or the target account never opted in; the resume continues with
   * prompts on and says so in the terminal (a silent downgrade, never a hard
   * failure). Spawns the agent under the account's env in the session's
   * worktree, transitions to `running`, and returns the effective flags. The
   * caller records the lifecycle event (`resumed` / `migrated`).
   */
  private async resumeSpawn(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    profileId: string,
    ref: string | undefined,
    opts: {
      interruptedNote: boolean;
      /** A prompt for the resumed agent when there is no interruption note (migration). */
      prompt?: string;
      beforeLaunch?: RuntimeLaunchGuard;
      beforeLegacySpawn?: () => void;
      caller?: SessionLaunchCaller;
      /** The explicit Resume: it sends a kept continue message (`pendingContinue`). */
      takesContinue?: boolean;
      /**
       * The continue message a failed switch kept, read by the explicit Resume.
       * Sent in place of any other prompt, and consumed just before durable intent.
       */
      pendingContinue?: string;
      /** K22: a new native id, for a fresh launch in place of an unstarted conversation. */
      freshRef?: string;
      /** The owner's own Resume: launch attended and clear the unattended mark (A7). */
      byOwner?: boolean;
      /** Who asked for this Resume (peer agents X10, rule 9). */
      origin?: 'remote' | 'local';
      /** A move's skip from the target account (peer agents X5), in place of the session's flag. */
      requestedSkip?: boolean;
    },
  ): Promise<{ skip: boolean; downgraded: boolean }> {
    // Again here, before the first write: the selector may change after prepareLaunch.
    this.assertStoredLaunchOptions(session.id, adapter);
    this.assertAccountEnv(adapter);
    this.assertRuntimeProvider(adapter);
    // A move's skip from the target (peer agents X5) is requested in place of
    // the session's flag. The downgrade is still measured from that flag.
    const skip = this.evaluateSkip(
      profileId,
      account,
      adapter,
      opts.requestedSkip ?? session.skip_permissions,
    );
    const downgraded = session.skip_permissions && !skip;
    // K25: prepareLaunch asked the adapter about this downgrade. One it never
    // asked about (the gate closed after it ran) is refused, never assumed safe.
    const restorable = this.promptsRestorable.delete(promptsRestoreKey(session.id, account.id));
    if (downgraded && ref !== undefined && adapter.promptsRestoreRefusal && !restorable)
      throw ApiError.conflict(
        'skip_downgrade_unsupported',
        `Skip-permissions was turned off while this session was resuming, and ${adapter.displayName} may keep running its conversation without prompts. Resume it again.`,
      );
    if (downgraded) this.deps.sessions.setSkipPermissions(session.id, false);
    // The interruption note is the profile's `restartTemplate` (Settings →
    // Sessions), falling back to the built-in default; a cleared template sends
    // no note at all.
    let restartNote: string | undefined;
    if (opts.interruptedNote) {
      const note = buildInterruptedResumeNote(
        this.deps.profiles.getSettings(profileId).restartTemplate,
      );
      restartNote = note.trim() === '' ? undefined : note;
    }
    const { launchOpts, args } = this.resumeLaunch(
      session,
      account,
      adapter,
      ref,
      skip,
      opts.pendingContinue ?? restartNote ?? opts.prompt,
      opts.freshRef,
    );
    // A kept continue message (migration 057) is settled once, after every
    // check that can refuse the launch (the caller's guard, the provider's
    // runtime protocol, the creation check and the launcher's own) and just
    // before durable launch intent (or the legacy spawn): this launch takes it
    // when it sends it, and drops it otherwise, so it is never sent twice and
    // never after the session ran again. The message is read again here: one
    // kept after the explicit Resume chose its prompt refuses the launch, so the
    // next Resume sends it.
    let settled = false;
    const settleContinue = () => {
      if (settled) return;
      if (opts.pendingContinue !== undefined) {
        if (!this.deps.sessions.takeContinue(session.id, opts.pendingContinue))
          throw continueChanged();
      } else if (opts.takesContinue && this.deps.sessions.pendingContinue(session.id) !== null) {
        throw continueChanged();
      } else this.deps.sessions.clearContinue(session.id);
      // The owner took over (A7): at the same point, so a refused Resume keeps the mark.
      if (opts.byOwner) {
        this.deps.sessions.clearUnattended(session.id);
        // His Resume takes a chat another chat started over (peer agents X17).
        this.peerOwner(session.id, 'resume');
      }
      settled = true;
    };
    await this.spawnAgent(
      session.id,
      session.worktree_path,
      account,
      adapter,
      args,
      'running',
      launchOpts,
      ref,
      undefined,
      opts.beforeLaunch,
      () => {
        opts.beforeLegacySpawn?.();
        settleContinue();
      },
      opts.caller,
      settleContinue,
      opts.byOwner === true,
      opts.origin,
    );
    this.legacy.bindRuntimeConversation(session.id);
    // A continue message or a switch's prompt is a turn the chat receives, so it
    // orders the sidebar like a typed one (`last_prompt_at`). The restart note is not.
    const sent = opts.pendingContinue ?? (restartNote === undefined ? opts.prompt : undefined);
    if (sent?.trim()) this.recordPrompt(session.id);
    if (!this.deps.runtimes?.usesExternalTerminals(session.id))
      this.transition(session.id, 'running');
    if (downgraded) {
      if (this.deps.runtimes?.ownerOf(session.id))
        this.emit('notice', {
          level: 'warning',
          title: 'Permission prompts enabled',
          detail: 'skip-permissions no longer permitted; continuing with prompts on.',
          session: session.id,
        } satisfies NoticeEvent);
      else
        this.deps.ptys.note(
          session.id,
          'agent',
          'skip-permissions no longer permitted; continuing with prompts on.',
        );
    }
    return { skip, downgraded };
  }

  /** The launch options and arguments of `resumeSpawn`'s launch, shared with its Windows plan. */
  private resumeLaunch(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    ref: string | undefined,
    skip: boolean,
    prompt: string | undefined,
    nativeSessionId?: string,
    /** A move's model and effort, planned before the switch stores them (peer agents X5). */
    choice?: LaunchChoice,
  ): { launchOpts: LaunchOpts; args: string[] } {
    // The stored choice as it is now, not as the caller's snapshot saw it.
    const stored = this.deps.sessions.get(session.id);
    const fields = launchFields(
      adapter,
      choice ?? {
        model: stored.agent_model ?? null,
        effort: stored.agent_effort ?? null,
      },
    );
    const launchOpts = {
      ...(nativeSessionId === undefined ? {} : { nativeSessionId }),
      // The launching account's own command flags (28.37), a switch's target included.
      ...launchCommandArgs(this.deps.accounts, account, adapter, fields),
      worktreePath: session.worktree_path,
      sessionId: session.id,
      // A blank prompt sends nothing, like a cleared restart template.
      prompt: prompt?.trim() ? prompt : undefined,
      skipPermissions: skip,
      configDir: account.config_dir,
      ...fields,
    };
    const args = ref ? adapter.resumeArgs(ref, launchOpts) : adapter.launchArgs(launchOpts);
    return { launchOpts, args };
  }

  /**
   * Windows: the launch `resumeSpawn` would make for a switch to `account`,
   * planned as its PTY would plan it, and refused here before anything stops
   * (`windows-continue.ts`). Never spawns. A headless agent receives its
   * prompt on standard input, so only its interactive form is planned.
   */
  private checkWindowsResume(
    sessionId: string,
    account: Account,
    adapter: AgentAdapter,
    ref: string,
    prompt: string | undefined,
    /** A move's private options (peer agents X5), which the switch stores only later. */
    planned: PlannedLaunch = {},
  ): void {
    const stored = this.deps.sessions.get(sessionId);
    if (stored.agent_mode === 'headless') return;
    const profileId = this.deps.projects.get(stored.project_id).profile_id;
    const skip = this.evaluateSkip(
      profileId,
      account,
      adapter,
      planned.skip ?? stored.skip_permissions,
    );
    const { launchOpts, args } = this.resumeLaunch(
      stored,
      account,
      adapter,
      ref,
      skip,
      prompt,
      undefined,
      planned.choice,
    );
    // The launch's own variables over the daemon's, which the owner starts from.
    const captured =
      this.deps.profiles.getSettings(profileId).captureSessionEnv !== false
        ? this.deps.sessions.getEnv(sessionId)
        : {};
    assertWindowsResumeLaunch({
      displayName: adapter.displayName,
      binary: adapter.binary,
      args,
      overrides: mergeAgentEnv([captured, adapter.env(account)], 'win32'),
      base: process.env,
      ...(launchOpts.prompt === undefined ? {} : { prompt: launchOpts.prompt }),
    });
  }

  /** Tier-1 migration shares the same native-conversation exclusion as resume. */
  async migrate(
    id: string,
    targetAccountId: number,
    authorised: () => boolean = () => true,
    options: {
      /** The reviewed preflight fingerprint, rechecked before anything stops. */
      expectedPreflight?: string;
      /** The continue prompt for the resumed agent, from auto-continue. */
      prompt?: string;
      /** Auto-continue: also refuse when the recomputed preflight shows anything to interrupt. */
      refuseInterruption?: boolean;
      /** Auto-continue: refuse a target that would ask for permissions the session skips (K12). */
      keepPermissions?: boolean;
      /** Auto-continue: refuse a target whose agent would ask to trust the folder (SPEC §5). */
      requireFolderTrust?: boolean;
      /** Auto-continue: refuse when the stored model is no longer the one counted (K19 review). */
      expectedModel?: AgentModel | null;
      /**
       * A switch by hand (the route): with no `prompt`, send the profile's continue
       * message when the session stopped over an unanswered turn or at a limit,
       * or a turn is still in flight (`manualContinuePrompt`, K15), never after
       * a turn that finished.
       */
      continueInterrupted?: boolean;
      /** Called once, with how it failed, when the switch failed after all (`SwitchWatch`). */
      failed?: (reason: SwitchFailure) => void;
      /** Called once when the switch got past its own refusals (K13, `migrateSessionAccount`). */
      committed?: () => void;
    } & MoveOptions = {},
  ): Promise<Session> {
    const { continueInterrupted, failed, ...switchOptions } = options;
    await this.lifecycleAdmission.run(() =>
      this.lifecycleMutex.run('native-conversation-switch', () =>
        this.whileSwitching(id, async () => {
          // Decided inside the lock, before the switch validates the prompt and
          // stops anything. The transcript read is bounded (`LAST_TURN_WAIT_MS`).
          const prompt =
            switchOptions.prompt ??
            (continueInterrupted ? await manualContinuePrompt(this.deps, id) : undefined);
          return migrateSessionAccount(
            this.deps,
            id,
            targetAccountId,
            authorised,
            {
              checkLoggedIn: (account, adapter) => this.assertLoggedIn(account, adapter),
              prepareLaunch: (account, adapter, planned) =>
                this.prepareLaunch(id, account, adapter, planned ? { planned } : {}),
              checkLaunch: (account, adapter, ref, prompt, planned) =>
                this.checkWindowsResume(id, account, adapter, ref, prompt, planned),
              launchOptionsSupported: (agent) => this.launchOptionsSupported(agent),
              kill: (sessionId, check) => this.kill(sessionId, check),
              // A switch the daemon's close cuts off keeps its record (K26.5).
              closing: () => this.shuttingDown,
              // The model fallback watches this launch (SPEC §5, "Model and effort"),
              // and on the target the switch watch does ("A switch that does not start").
              resume: async (
                session,
                account,
                adapter,
                profile,
                ref,
                beforeLaunch,
                prompt,
                marker,
                requestedSkip,
              ) => {
                this.launchOptionsFallback.arm(id, prompt);
                if (session.account_id !== null && account.id !== session.account_id)
                  this.switchWatch.arm(id, {
                    from: session.account_id,
                    prompt,
                    ...(failed ? { failed } : {}),
                    ...(marker === undefined ? {} : { marker }),
                  });
                try {
                  const result = await this.resumeSpawn(session, account, adapter, profile, ref, {
                    interruptedNote: false,
                    prompt,
                    beforeLaunch,
                    // The legacy backend runs the same guard just before its spawn,
                    // which tells the switch a failure after it may have started.
                    beforeLegacySpawn: () => beforeLaunch(),
                    ...(requestedSkip === undefined ? {} : { requestedSkip }),
                  });
                  this.launchOptionsFallback.bind(id);
                  this.switchWatch.bind(id);
                  return result;
                } catch (error) {
                  this.launchOptionsFallback.disarm(id);
                  this.switchWatch.disarm(id);
                  throw error;
                }
              },
              preflight: (sessionId, state, stateReadAtMs) =>
                this.preflights.review(sessionId, state, stateReadAtMs),
              carryAccountState: (ref, source, target, adapter) =>
                this.carryAccountState(id, ref, source, target, adapter),
              folderTrustOutlook: (source, target, adapter, folder) =>
                this.deps.accountPaths
                  ? folderTrustOutlook(
                      {
                        paths: this.deps.accountPaths,
                        sessions: this.deps.sessions,
                        runtimes: this.deps.runtimes,
                      },
                      adapter,
                      source,
                      target,
                      folder,
                    )
                  : null,
              carryFolderTrust: (source, target, adapter, folder) =>
                this.deps.accountPaths
                  ? carryFolderTrust(
                      {
                        paths: this.deps.accountPaths,
                        sessions: this.deps.sessions,
                        runtimes: this.deps.runtimes,
                      },
                      adapter,
                      source,
                      target,
                      folder,
                    )
                  : null,
            },
            { ...switchOptions, ...(prompt === undefined ? {} : { prompt }) },
          );
        }),
      ),
    );
    return this.get(id);
  }

  /**
   * Automatic continue's second decision on the same account (K13): stops the
   * session if its agent still runs and resumes it there with the continue
   * message, under the same native-conversation exclusion as resume and
   * migrate. No account changes, so this is not an account switch: no switch
   * state, marker or watch.
   */
  async continueOnSource(
    id: string,
    authorised: () => boolean,
    options: ContinueOnSourceOptions,
  ): Promise<Session> {
    await this.lifecycleAdmission.run(() =>
      this.lifecycleMutex.run('native-conversation-switch', () =>
        continueOnSourceAccount(
          this.deps,
          id,
          authorised,
          {
            checkLoggedIn: (account, adapter) => this.assertLoggedIn(account, adapter),
            prepareLaunch: (account, adapter) => this.prepareLaunch(id, account, adapter),
            checkLaunch: (account, adapter, ref, prompt) =>
              this.checkWindowsResume(id, account, adapter, ref, prompt),
            kill: (sessionId, check) => this.kill(sessionId, check),
            closing: () => this.shuttingDown,
            resume: (session, account, adapter, profile, ref, beforeLaunch, prompt) =>
              this.resumeSpawn(session, account, adapter, profile, ref, {
                interruptedNote: false,
                prompt,
                beforeLaunch,
                beforeLegacySpawn: () => beforeLaunch(),
              }),
            preflight: (sessionId, state, stateReadAtMs) =>
              this.preflights.review(sessionId, state, stateReadAtMs),
          },
          options,
        ),
      ),
    );
    return this.get(id);
  }

  /** Whether the switch watch still follows the session's latest switch (K2). */
  switchWatched(id: string): boolean {
    return this.switchWatch.watching(id);
  }

  /** The status a session with an account switch in progress shows (fork 77), or undefined. */
  accountSwitching(id: string): SessionStatus | undefined {
    return this.switching.get(id) ?? this.switchHold.shown(id);
  }

  /**
   * Runs one account switch with its in-progress state set (fork 77, continuity
   * fix F6): from the decision, inside the lifecycle lock, until the switch
   * returns with the new owner bound or throws on any of its failure paths,
   * the resume on the original account included. Its end is announced with the
   * session's current status, then `sessions-changed` (F22), so the account
   * label and capacity are right at once.
   */
  private async whileSwitching(id: string, run: () => Promise<void>): Promise<void> {
    let decided: Session;
    try {
      decided = this.withComputed(this.deps.sessions.get(id));
    } catch {
      return run();
    }
    this.switching.set(id, decided.status);
    this.announceSwitch(id);
    try {
      await run();
    } finally {
      this.switching.delete(id);
      try {
        // The model fallback may still launch again in this switch (K4).
        this.switchHold.ended(id, decided.status, this.deps.sessions.get(id).status);
        this.announceSwitch(id);
        this.emit('sessions-changed', {
          projectIds: [this.deps.sessions.get(id).project_id],
        });
      } catch {
        // The session went away: nothing to announce.
      }
    }
  }

  /** A held switch started or ended outside `whileSwitching` (K4). */
  private announceHeld(id: string): void {
    if (this.shuttingDown) return;
    try {
      this.announceSwitch(id);
    } catch {
      // The session went away: nothing to announce.
    }
  }

  private announceSwitch(id: string): void {
    const session = this.withComputed(this.deps.sessions.get(id));
    const shown = this.accountSwitching(id);
    this.emit('account-switch', {
      session: id,
      status: session.status,
      last_activity_at: session.last_activity_at,
      ...(shown === undefined ? {} : { account_switching: shown }),
    } satisfies AccountSwitchEvent);
  }

  /**
   * Task carry-over for one migration (SPEC §5). What stays behind in the
   * source account raises one warning, and the move goes on.
   */
  private carryAccountState(
    sessionId: string,
    ref: string,
    source: Account,
    target: Account,
    adapter: AgentAdapter,
  ): CarryOutcome | null {
    if (!this.deps.accountPaths) return null;
    const outcome = carryAccountState(this.deps.accountPaths, adapter, ref, source, target);
    if (outcome?.incomplete)
      this.emit('notice', {
        level: 'warning',
        title: 'Task list not carried over',
        detail: `Some of this session's task list stayed with account '${source.label}'. The conversation continues on '${target.label}'. The daemon log says why.`,
        session: sessionId,
      } satisfies NoticeEvent);
    return outcome;
  }

  /**
   * What a migration would interrupt, with the fingerprint migrate rechecks
   * (SPEC §5). Given a target account (fork 80), it also says whether the agent
   * there asks to trust the session's folder, and when asked with
   * `permissions` (fork 86) whether the switch is refused for turning
   * skip-permissions off. Those reads are bounded, write nothing and are not
   * part of the fingerprint.
   */
  async migrationPreflight(
    id: string,
    authorised: () => boolean,
    targetAccountId?: number,
    opts: { permissions?: boolean } = {},
  ): Promise<MigrationPreflight> {
    const preflight = await this.preflights.inspect(id, authorised);
    if (targetAccountId === undefined) return preflight;
    const refused = opts.permissions
      ? await this.migrationSkipDowngradeRefused(id, targetAccountId)
      : null;
    // Read after the inspection's awaits: the session may have moved meanwhile.
    const folderTrust = this.migrationFolderTrust(id, targetAccountId);
    return {
      ...preflight,
      ...(folderTrust === null ? {} : { folder_trust: folderTrust }),
      ...(refused === null ? {} : { skip_downgrade_refused: refused }),
    };
  }

  /**
   * The session and both accounts of a switch of `id` to `targetAccountId`,
   * or null when the account is not a switch target of the session: the same
   * account, another profile or agent, an unknown account or not an agent.
   */
  private switchTarget(
    id: string,
    targetAccountId: number,
  ): { session: Session; profile: string; source: Account; target: Account } | null {
    try {
      const session = this.deps.sessions.get(id);
      if (session.kind !== 'agent' || session.account_id === null || session.agent_type === null)
        return null;
      const profile = this.deps.projects.get(session.project_id).profile_id;
      const source = this.deps.accounts.get(session.account_id);
      const target = this.deps.accounts.get(targetAccountId);
      if (
        target.id === source.id ||
        [source, target].some(
          (account) => account.profile_id !== profile || account.agent_type !== session.agent_type,
        )
      )
        return null;
      return { session, profile, source, target };
    } catch {
      // An unknown account or session names no target.
      return null;
    }
  }

  /**
   * Whether the agent on `targetAccountId` would ask to trust the session's
   * folder after a switch (SPEC §5, "Folder trust"), or null when the account
   * is not a switch target of the session or the agent has no such question.
   */
  migrationFolderTrust(id: string, targetAccountId: number): FolderTrustOutlook | null {
    const accountPaths = this.deps.accountPaths;
    if (!accountPaths) return null;
    const found = this.switchTarget(id, targetAccountId);
    if (!found) return null;
    try {
      return folderTrustOutlook(
        { paths: accountPaths, sessions: this.deps.sessions, runtimes: this.deps.runtimes },
        this.deps.adapters.get(found.session.agent_type!),
        found.source,
        found.target,
        found.session.worktree_path,
      );
    } catch {
      return null;
    }
  }

  /**
   * Whether a switch of `id` to `targetAccountId` would be refused because it
   * turns the session's skip-permissions off for an agent that cannot put the
   * prompts back (fork 86, K25 review): the check `prepareLaunch` makes before a
   * switch stops anything (`assertPromptsRestorable`). Null when the account
   * is not a switch target. The gate, the opt-in and the session are read
   * again after the adapter's answer, which may run a version probe.
   */
  private async migrationSkipDowngradeRefused(
    id: string,
    targetAccountId: number,
  ): Promise<boolean | null> {
    const downgrade = () => {
      const found = this.switchTarget(id, targetAccountId);
      if (!found) return null;
      const adapter = this.deps.adapters.get(found.session.agent_type!);
      if (!found.session.skip_permissions || !adapter.promptsRestoreRefusal) return false;
      if (this.evaluateSkip(found.profile, found.target, adapter, true)) return false;
      return { adapter, target: found.target };
    };
    const first = downgrade();
    if (!first) return first;
    if ((await first.adapter.promptsRestoreRefusal!(first.target)) === null) return false;
    const again = downgrade();
    return again === null ? null : again !== false;
  }

  /**
   * Tier-2 cross-agent hand-off (SPEC §5): continue this session's work on a
   * DIFFERENT agent. Nothing moves — no shared conversation format exists — so
   * a new session is created in the same worktree and branch, seeded with a
   * briefing summarising the conversation and the branch state. The source
   * session is deliberately left alone: it keeps its status and its history,
   * and the two are linked by events.
   */
  async handoff(id: string, targetAccountId: number): Promise<Session> {
    const session = this.deps.sessions.get(id);
    if (session.kind !== 'agent' || session.account_id === null || session.agent_type === null) {
      throw ApiError.badRequest(
        'not_migratable',
        'only agent sessions can hand off to another agent',
      );
    }
    const project = this.deps.projects.get(session.project_id);
    const target = this.deps.accounts.get(targetAccountId); // 404 if unknown
    // Validations mirror migrate()'s, in the same order (SPEC §5).
    if (target.profile_id !== project.profile_id) {
      throw ApiError.badRequest(
        'cross_profile_account',
        'the target account belongs to a different profile',
      );
    }
    if (target.agent_type === session.agent_type) {
      throw ApiError.badRequest(
        'same_agent',
        `the target account also runs ${session.agent_type}; use migrate to move between accounts of one agent`,
      );
    }
    if (session.status === 'archived') {
      throw ApiError.conflict('session_archived', 'an archived session cannot hand off');
    }
    if (!existsSync(session.worktree_path)) {
      throw ApiError.conflict(
        'worktree_missing',
        'worktree is gone; the session can only be archived',
      );
    }
    const targetAdapter = this.deps.adapters.get(target.agent_type);
    assertBinaryAvailable(targetAdapter); // before assertLoggedIn — see its doc comment
    await this.assertLoggedIn(target, targetAdapter);

    const prompt = await buildHandoffPrompt(
      {
        adapter: this.deps.adapters.get(session.agent_type),
        account: this.deps.accounts.get(session.account_id),
        session,
        logs: this.deps.logs,
        // Joining the worktree puts the concurrency note before the briefing.
        launchPromptFor: (briefing) =>
          buildConcurrentWorktreeNote(
            this.deps.profiles.getSettings(project.profile_id).concurrentTemplate,
            briefing,
          ),
      },
      this.deps.platform ?? process.platform,
    );
    // `join_worktree` lands the new session in the source's directory, on
    // whatever branch is checked out there — no second `git worktree add`, and
    // no onboarding, since the worktree is a reuse rather than a fresh one.
    const created = await this.create({
      project_id: session.project_id,
      account_id: target.id,
      separate_branch: false,
      separate_worktree: false,
      join_worktree: session.worktree_path,
      prompt,
      skip_permissions: session.skip_permissions,
    });
    this.deps.events.record(id, 'handed_off_to', {
      to_session: created.id,
      to_account: target.id,
      to_agent: target.agent_type,
    });
    this.deps.events.record(created.id, 'handed_off_from', {
      from_session: id,
      from_account: session.account_id,
      from_agent: session.agent_type,
    });
    return created;
  }

  inspectRuntime(id: string, authorised: () => boolean): Promise<SessionRuntimeInspection> {
    return this.runtimeMaintenance.inspect(id, authorised);
  }

  restartRuntime(
    id: string,
    request: RestartSessionRuntimeRequest,
    authorised: () => boolean,
    caller?: SessionLaunchCaller,
  ): Promise<Session> {
    return this.lifecycleMutex.run('native-conversation-switch', () =>
      this.runtimeMaintenance.restart(id, request, authorised, caller),
    );
  }

  /** SIGTERM the session's PTYs and wait for the agent to exit. */
  async kill(
    id: string,
    authorised: () => boolean = () => true,
    /** `endsCaller`: the owner's kill, which also stops the chats below (X14, D17). */
    options: { endsCaller?: boolean } = {},
  ): Promise<Session> {
    if (options.endsCaller === true) {
      const killed = await this.kill(id, authorised);
      this.endCaller(id, authorised);
      return killed;
    }
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
    if (this.deps.sessions.get(id).kind === 'huddle') {
      if (this.deps.runtimes?.ownerOf(id)) {
        if (!this.deps.runtimeControls)
          throw ApiError.conflict('huddle_unavailable', 'Huddle control is unavailable');
        await this.deps.runtimeControls.huddles.stop(id, authorised);
      } else if (this.deps.runtimes?.hasUnreleasedHuddle(id)) {
        throw ApiError.conflict(
          'huddle_stop_unconfirmed',
          'This huddle has unresolved runtime ownership; inspect it before cleanup',
        );
      }
      return this.get(id);
    }
    if (this.deps.runtimes?.ownerOf(id)) {
      if (!this.deps.runtimeControls) this.assertLegacyRuntime(id);
      await this.deps.runtimeControls!.stop(id, authorised);
      this.deps.events.record(id, 'killed');
      return this.get(id);
    }
    this.assertLegacyRuntime(id);
    await this.legacy.kill(id);
    this.deps.events.record(id, 'killed');
    return this.get(id);
  }

  /**
   * Archive a session (SPEC §4): a reversible hide, NOT a teardown. A live
   * session is killed first; the worktree, its branch, and the agent's
   * conversation all stay exactly where they are, so the session can be
   * unarchived later and — if its worktree is still on disk — resumed with
   * its history intact. Reclaiming a worktree's disk is a separate, explicit
   * action in the Worktrees manager; deleting a branch is done there too
   * (git refuses while the branch is checked out in the kept worktree).
   */
  async archive(id: string, authorised: () => boolean = () => true): Promise<Session> {
    const session = this.deps.sessions.get(id);
    if (session.status === 'archived') return session; // an idempotent hide
    // A live session is killed as part of archiving — one gesture from the
    // UI, no kill-then-archive dance. Still nothing is destroyed: the
    // conversation stays exactly as resumable after an unarchive.
    if (
      LIVE_STATUSES.includes(session.status) ||
      this.deps.runtimes?.ownerOf(id) ||
      (session.kind === 'huddle' && this.deps.runtimes?.hasUnreleasedHuddle(id)) ||
      this.deps.ptys.liveTerms(id).length > 0
    )
      await this.kill(id, authorised);
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
    if (this.deps.runtimes?.ownerOf(id) || this.deps.ptys.liveTerms(id).length > 0)
      throw ApiError.conflict(
        'session_changed',
        'The session started again while archive was waiting.',
      );
    this.deps.onboarding.unwatch(id);
    this.identity.forget(id);
    this.transition(id, 'archived');
    this.deps.events.record(id, 'archived', {});
    // An archived caller ends as a caller (peer agents X14, D17).
    this.endCaller(id, authorised);
    return this.get(id);
  }

  /**
   * Reverse an archive (SPEC §4): bring the session back to a resumable state.
   * We never recreate a worktree — if it was pruned, or its branch was moved or
   * deleted, the session returns visible for its terminal/conversation history
   * only, with resume disabled through the read-time `worktree_missing` flag.
   */
  async unarchive(id: string): Promise<Session> {
    const session = this.deps.sessions.get(id);
    if (session.status !== 'archived') {
      throw ApiError.conflict('not_archived', 'only an archived session can be unarchived');
    }
    const worktreePresent = existsSync(session.worktree_path);
    this.transition(id, 'exited');
    this.deps.events.record(id, 'unarchived', { worktree_present: worktreePresent });
    if (worktreePresent && session.kind !== 'huddle') {
      const project = this.deps.projects.get(session.project_id);
      this.deps.onboarding.watch(id, project.repo_id, session.worktree_path);
    }
    return this.get(id);
  }

  /** Archives all sessions of a project; refuses live ones unless forced (SPEC §4). */
  async archiveProject(
    projectId: string,
    force = false,
    authorised: () => boolean = () => true,
  ): Promise<void> {
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
    this.deps.projects.get(projectId); // 404 guard
    const sessions = this.deps.sessions.list({ project_id: projectId });
    const live = sessions.filter(
      (s) =>
        LIVE_STATUSES.includes(s.status) ||
        this.deps.runtimes?.ownerOf(s.id) ||
        this.deps.ptys.liveTerms(s.id).length > 0,
    );
    if (live.length > 0 && !force) {
      throw ApiError.conflict(
        'project_live',
        `${live.length} session(s) are running or waiting; archive with force to kill them`,
      );
    }
    for (const s of live) await this.kill(s.id, authorised);
    for (const s of sessions) {
      if (s.status !== 'archived') await this.archive(s.id, authorised);
    }
  }

  /** Spawn a shell PTY cd'd into the worktree; returns the new term id. */
  async spawnShell(sessionId: string, authorised: () => boolean = () => true): Promise<string> {
    if (this.deps.sessions.get(sessionId).kind === 'huddle')
      throw ApiError.conflict('huddle_control_required', 'Huddles do not own terminal shells');
    // Windows: the first language probe starts PowerShell, so it runs before
    // the state checks below; an archive while it runs is then still seen.
    if ((this.deps.platform ?? process.platform) === 'win32') {
      try {
        await this.environment.requireUsableShell();
      } catch (error) {
        throw new ApiError(500, 'spawn_failed', (error as Error).message);
      }
    }
    const external = this.deps.runtimes?.ownerOf(sessionId);
    if (external && !this.deps.runtimeControls) this.assertLegacyRuntime(sessionId);
    const session = this.deps.sessions.get(sessionId);
    if (session.status === 'archived') {
      throw ApiError.conflict('session_archived', 'archived sessions have no worktree');
    }
    if (!existsSync(session.worktree_path)) {
      throw ApiError.conflict('worktree_missing', 'worktree is gone');
    }
    if (external) {
      const { shell, args, env } = this.environment.shellSpawnParts(sessionId, false);
      return this.deps.runtimeControls!.spawnShell(
        sessionId,
        {
          file: shell,
          args,
          env,
          cwd: this.startDirOf(session),
          cols: 120,
          rows: 32,
        },
        () => this.environment.captureEnvEnabled(session.project_id),
        authorised,
      );
    }
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
    return this.legacy.spawnShell(sessionId, this.startDirOf(session));
  }

  /**
   * Every launch refusal that needs no write, in the order `create` meets them
   * (memory and history M16a, contract C9): the account and its folder's
   * storage, the profile, the agent, headless support, the launch options, the
   * account environment, the runtime provider, the binary, the sign-in check,
   * the permission gate and, for an interactive launch on a Windows host, the
   * first prompt's length. `create` calls it, so a new refusal of this kind
   * goes here. An `ApiError` becomes a refusal. Anything else is thrown.
   *
   * With `recordLogin` false (a check from a read, V2) it writes no row, no
   * file and no account setting. It may probe one volume (kept in memory), look
   * the binary up (cached 30 s) and start the agent's own sign-in check once,
   * which `LoginAnswers` shares, and whose positive answer it keeps 60 s.
   */
  async preflightLaunch(input: LaunchPreflightInput): Promise<LaunchPreflight> {
    try {
      const account = this.deps.accounts.get(input.accountId);
      await this.deps.storage?.assertAdmission([account.config_dir]);
      if (account.profile_id !== input.profileId) {
        throw ApiError.badRequest(
          'foreign_account',
          'the account does not belong to this project’s profile',
        );
      }
      const adapter = this.deps.adapters.get(account.agent_type);
      const agentMode = input.agentMode ?? 'interactive';
      // Only a programme asks a headless session, so an agent without exact
      // programme control (Antigravity, K24) cannot open one either.
      if (agentMode === 'headless' && (!adapter.prepareHeadlessLaunch || !adapter.scriptedTurns))
        throw ApiError.badRequest(
          'agent_mode',
          `${adapter.displayName} does not support headless mode`,
        );
      const launchChoice = checkLaunchOptions(
        adapter,
        { model: input.model, effort: input.effort },
        (agent) => this.launchOptionsSupported(agent),
      );
      this.assertAccountEnv(adapter);
      this.assertRuntimeProvider(adapter);
      assertBinaryAvailable(adapter); // before assertLoggedIn — see its doc comment
      await this.assertLoggedIn(account, adapter, { record: input.recordLogin === true });
      // Permissions gate (SPEC §11): create REJECTS a denied request outright.
      const skip = this.evaluateSkip(input.profileId, account, adapter, input.skipPermissions);
      if (input.skipPermissions === true && !skip) {
        throw ApiError.badRequest(
          'skip_permissions_denied',
          'skip_permissions requires the profile gate and the account opt-in',
        );
      }
      if (agentMode === 'interactive')
        assertWindowsPromptFits(
          input.prompts,
          this.deps.platform ?? process.platform,
          // The account's command flags share the command line (upstream merge 4.1).
          launchCommandArgs(
            this.deps.accounts,
            account,
            adapter,
            launchFields(adapter, launchChoice),
          ).commandArgs,
        );
      return { ok: true, account, adapter, skip, launchChoice };
    } catch (error) {
      if (error instanceof ApiError) return launchRefusal(error);
      throw error;
    }
  }

  /**
   * Stored logged-in flags go stale (keychain-bound credentials die with a
   * path change) — ask the agent before anything spawns, and keep the flag
   * truthful. A logged-out account would otherwise show its login screen
   * INSIDE the session and discard the preset session id.
   *
   * ALWAYS call `assertBinaryAvailable` first. Adapters implement `checkLoggedIn`
   * by asking their own CLI, so an uninstalled agent reports "logged out" — and
   * the write below would then clear a perfectly good `logged_in` flag and send
   * the user to a login flow that cannot work. This assumes the binary exists.
   *
   * A positive answer from the last 60 seconds is reused (D4): either this
   * check's own, or the subscription check's, which says the same and more.
   * Without one the check runs, and its refusal still comes before anything
   * is stopped, created or written.
   */
  /**
   * Upstream's sharing of one live check per account. `LoginAnswers` (the
   * daemon's own) shares in-flight checks the same way and keeps a positive
   * answer for a minute on top, so this runs only where none is wired.
   */
  private sharedLoginCheck(
    account: Account,
    check: (account: Account) => Promise<boolean>,
  ): Promise<boolean> {
    // Share only live checks on this host. A subsequent launch must still
    // detect an external logout, credential change or keychain failure.
    let shared = this.loginChecks.get(account.id);
    if (!shared) {
      shared = check(account).finally(() => this.loginChecks.delete(account.id));
      this.loginChecks.set(account.id, shared);
    }
    return shared;
  }

  private async assertLoggedIn(
    account: Account,
    adapter: AgentAdapter,
    opts: { record?: boolean } = {},
  ): Promise<void> {
    const check = adapter.checkLoggedIn?.bind(adapter);
    if (!check) return;
    const answers = this.deps.loginAnswers;
    let loggedIn: boolean;
    try {
      loggedIn = answers
        ? answers.fresh(account, ['launch', 'subscription']) ||
          (await answers.check(account, 'launch', () => check(account)))
        : await this.sharedLoginCheck(account, check);
    } catch (error) {
      // An agent too old to be asked, or whose version cannot be read, says
      // which through a launch error, shown as it is (K23 review).
      if (error instanceof AgentLaunchError)
        throw ApiError.conflict('agent_launch_failed', error.message);
      // The check did not answer (K21 review): nothing launches on a guess,
      // and the stored flag stays as it was. The error may hold no output.
      // The detail says which (memory and history M16a): never logged out on no answer.
      throw ApiError.conflict(
        'account_logged_out',
        `could not confirm that account '${account.label}' is logged in: its sign-in check did not answer. Try again, or log in via Settings → Accounts`,
        { login: 'unanswered' satisfies LaunchLoginDetail },
      );
    }
    // A presence-only "yes" never sets the flag: only a watched login may (K21).
    // A check from a read (`record: false`) writes no account row at all.
    if (opts.record !== false) {
      const stored = trustedLoginAnswer(adapter, loggedIn);
      if (stored !== null && stored !== account.logged_in)
        this.deps.accounts.setLoggedIn(account.id, stored);
    }
    if (!loggedIn) {
      throw ApiError.conflict(
        'account_logged_out',
        `account '${account.label}' is not logged in — log in via Settings → Accounts first`,
        { login: 'logged_out' satisfies LaunchLoginDetail },
      );
    }
  }

  /**
   * The pre-launch step for the account that is about to launch (SPEC §5,
   * "Pre-launch apply"). Throws 409 `retention_unconfirmed` when the floor
   * cannot be confirmed. A failed shared config apply only raises a notice,
   * at once, so this form is for a session whose row already exists.
   */
  private async prepareLaunch(
    sessionId: string,
    account: Account,
    adapter: AgentAdapter,
    opts: {
      freshConversation?: boolean;
      /** A move's private options (peer agents X5), checked in place of the stored values. */
      planned?: PlannedLaunch;
    } = {},
  ): Promise<void> {
    // Resume, restart and migrate call this before anything is stopped or written.
    this.assertStoredLaunchOptions(sessionId, adapter, opts.planned?.choice);
    this.assertAccountEnv(adapter);
    this.assertRuntimeProvider(adapter);
    await this.assertPromptsRestorable(
      sessionId,
      account,
      adapter,
      opts.freshConversation === true,
      opts.planned?.skip,
    );
    const launchDir = this.deps.sessions.get(sessionId).worktree_path;
    const sharedConfigError = await this.prepareLaunchQuietly(
      sessionId,
      account,
      adapter,
      launchDir,
    );
    this.raisePreLaunchNotice(sessionId, account, sharedConfigError);
  }

  /**
   * K25: a resume of a saved conversation that would turn skip-permissions off
   * (the profile gate or the account opt-in closed) is refused with the
   * adapter's reason when the agent cannot put the prompts back, so Puddle
   * never says "continuing with prompts on" over a conversation that keeps
   * running without them. An allowed answer is kept for `resumeSpawn`.
   */
  private async assertPromptsRestorable(
    sessionId: string,
    account: Account,
    adapter: AgentAdapter,
    freshConversation: boolean,
    /** The skip a move requests from the target (X5), in place of the session's flag. */
    requested = true,
  ): Promise<void> {
    const key = promptsRestoreKey(sessionId, account.id);
    this.promptsRestorable.delete(key);
    if (!adapter.promptsRestoreRefusal || freshConversation) return;
    const session = this.deps.sessions.get(sessionId);
    if (!session.skip_permissions) return;
    const profileId = this.deps.projects.get(session.project_id).profile_id;
    if (this.evaluateSkip(profileId, account, adapter, requested)) return;
    const refusal = await adapter.promptsRestoreRefusal(account);
    if (refusal !== null) throw ApiError.conflict('skip_downgrade_unsupported', refusal);
    this.promptsRestorable.add(key);
  }

  /**
   * A stored model or effort goes with every launch, so the selected runtime
   * release must still honour it for this agent (`launchOptions: 1`, and per
   * agent since peer agents X3): one rolled back to an older release would
   * drop the choice without an error. Refused with 409, never
   * dropped (SPEC §5, "Model and effort").
   */
  private assertStoredLaunchOptions(
    sessionId: string,
    adapter: AgentAdapter,
    /** A move's pair (peer agents X5): the launch carries it in place of the stored one. */
    planned?: LaunchChoice,
  ): void {
    let pair = planned;
    if (!pair) {
      const row = this.deps.sessions.get(sessionId);
      pair = { model: row.agent_model ?? null, effort: row.agent_effort ?? null };
    }
    // `launchFields` passes nothing to an agent without a catalogue, so there is nothing to check.
    if (!adapter.launchOptions || (!pair.model && !pair.effort)) return;
    if (
      this.launchBackend.kind === 'independent' &&
      !this.launchBackend.launcher.launchOptionsSupported(adapter.id)
    )
      throw ApiError.conflict(
        'launch_options_unsupported',
        'Update the runtime to launch this session with its model or effort',
      );
  }

  /**
   * An agent that takes inherited variables out (its adapter's `unsetEnv`)
   * keeps accounts apart only when the owner sets its environment, so the
   * selected runtime release must declare `accountEnv: 1` (K22 review). One
   * from before K22 would launch Gemini CLI with the keychain entry every
   * account shares and with any key it inherited. Refused with 409 before
   * anything is written, and the launcher checks the release it pins again.
   * The legacy backend sets the environment in this daemon.
   */
  private assertAccountEnv(adapter: AgentAdapter): void {
    if (
      adapter.unsetEnv?.length &&
      this.launchBackend.kind === 'independent' &&
      !this.launchBackend.launcher.accountEnvSupported()
    )
      throw ApiError.conflict(
        'account_env_unsupported',
        `Update the runtime to launch ${adapter.displayName} with this account's own environment`,
      );
  }

  /**
   * An agent added after runtime releases began listing their providers
   * (K23, `runtimeProviderListed`) launches only on a selected release that
   * names it: an older owner has no such adapter and would fail after the
   * launch intent was written. Refused with 409 before anything is written,
   * and the launcher checks the release it pins again. The legacy backend
   * runs this daemon's own adapters.
   */
  private assertRuntimeProvider(adapter: AgentAdapter): void {
    if (
      adapter.runtimeProviderListed === true &&
      this.launchBackend.kind === 'independent' &&
      !this.launchBackend.launcher.providerListed(adapter.id)
    )
      throw ApiError.conflict(
        'agent_runtime_unsupported',
        `Update the runtime to launch ${adapter.displayName}`,
      );
  }

  /**
   * The pre-launch step without its notice: returns the shared config error,
   * or null. `launchDir` is where the agent starts, or for a session whose
   * worktree does not exist yet, its repository.
   */
  private async prepareLaunchQuietly(
    sessionId: string,
    account: Account,
    adapter: AgentAdapter,
    launchDir: string,
  ): Promise<string | null> {
    if (!this.deps.preLaunch) return null;
    const { sharedConfigError } = await this.deps.preLaunch.prepare(
      sessionId,
      account,
      adapter,
      launchDir,
    );
    return sharedConfigError;
  }

  /**
   * The warning for a failed shared config apply. Profile-scoped viewers only
   * receive a notice whose session row exists, so create raises it after the insert.
   */
  private raisePreLaunchNotice(
    sessionId: string,
    account: Account,
    sharedConfigError: string | null,
  ): void {
    if (sharedConfigError === null) return;
    this.emit('notice', {
      level: 'warning',
      title: 'Shared agent config not applied',
      detail: `The session starts with account '${account.label}' as it is: ${sharedConfigError}`,
      session: sessionId,
    } satisfies NoticeEvent);
  }

  /** requested ∧ profile gate ∧ account opt-in ∧ adapter capability (SPEC §11). */
  private evaluateSkip(
    profileId: string,
    account: Account,
    adapter: AgentAdapter,
    requested: boolean | undefined,
  ): boolean {
    if (requested !== true) return false;
    if (!adapter.capabilities.skipPermissions) return false;
    return skipPermitted(adapter, this.deps.profiles.getSettings(profileId), account);
  }

  capturedEnv(id: string): SessionEnvResponse {
    return this.environment.capturedEnv(id);
  }

  /** DELETE /api/sessions/:id/env: stop injecting; returns how many vars were dropped. */
  async clearCapturedEnv(
    id: string,
    authorised: () => boolean = () => true,
  ): Promise<ClearSessionEnvResponse> {
    if (this.deps.runtimes?.ownerOf(id)) {
      if (!this.deps.runtimeControls) this.assertLegacyRuntime(id);
      return { cleared: await this.deps.runtimeControls!.clearEnvironment(id, authorised) };
    }
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
    this.assertLegacyRuntime(id);
    return { cleared: this.deps.sessions.clearEnv(id) };
  }

  /**
   * POST /api/sessions/:id/prompt/answer (fork 61, roadmap chat-mode C24). Only
   * an independent runtime owner keeps prompts and can check its screen, so
   * every other session answers in the terminal.
   */
  async answerPrompt(
    id: string,
    body: PromptAnswerRequest,
    authorised: () => boolean,
  ): Promise<PromptAnswerResponse> {
    const session = this.deps.sessions.get(id);
    if (
      session.kind !== 'agent' ||
      session.status === 'archived' ||
      !this.deps.runtimeControls ||
      !this.deps.runtimes?.ownerOf(id)
    )
      throw promptRefused('prompt_unsupported');
    // The owner answered: automatic continue never types into this session now.
    this.deps.ownerActivity?.answered(id);
    // His answer is his input to the chat: it ends an unattended mark (A7).
    this.clearUnattended(id);
    // An answer is never a peer takeover: the open ask keeps the wait (X17, D21).
    this.peerOwner(id, 'answered');
    await this.deps.runtimeControls.answerPrompt(id, body.prompt_id, body.choice, authorised);
    return { sent: true };
  }

  /**
   * Ends the unattended mark for the owner's own input (A7 review). A failed
   * write (a full disk, a closing database) never stops his keystroke or his
   * answer: the mark stays, and the next input that can write clears it.
   */
  private clearUnattended(sessionId: string): void {
    try {
      this.deps.sessions.clearUnattended(sessionId);
    } catch (error) {
      console.warn(
        `unattended: clearing the mark failed (${error instanceof Error ? error.name : 'unknown'})`,
      );
    }
  }

  /**
   * The launch command's env for a chat nobody has taken over (artifacts and
   * schedules A7): the adapter's `unattendedEnv()` while the stored mark is
   * set, so creation, an auto-continue relaunch and a boot auto-resume all
   * carry it. Empty otherwise. The owner merges it below the adapter's `env()`.
   */
  private unattendedEnv(sessionId: string, adapter: AgentAdapter): Record<string, string> {
    if (!adapter.unattendedEnv || !this.deps.sessions.unattended(sessionId)) return {};
    return adapter.unattendedEnv();
  }

  /**
   * Every agent launch (create, resume, move). One that fails clears the
   * account's kept login answer (D4), so the next launch asks the agent again:
   * a failure may mean the login the answer described is gone.
   */
  private async spawnAgent(...params: Parameters<SessionService['launchAgent']>): Promise<void> {
    try {
      await this.launchAgent(...params);
    } catch (error) {
      this.deps.loginAnswers?.clear(params[2].id);
      throw error;
    }
  }

  private async launchAgent(
    sessionId: string,
    worktreePath: string,
    account: Account,
    adapter: AgentAdapter,
    args: string[],
    initial: Extract<SessionStatus, 'starting' | 'running' | 'waiting_input'>,
    launchOpts?: LaunchOpts,
    resumeRef?: string,
    programme?: ProgrammeOperation,
    beforeLaunch?: RuntimeLaunchGuard,
    beforeLegacySpawn?: () => void,
    creation?: SessionLaunchCaller,
    /** Runs once after every check that can refuse, just before durable intent. */
    beforeIntent?: () => void,
    /** The owner is present (his Resume): never the unattended variables (A7). */
    attended = false,
    /** Who asked for this launch (peer agents X10, rule 9). Absent keeps the previous origin. */
    origin?: 'remote' | 'local',
  ): Promise<void> {
    this.assertLegacyRuntime(sessionId);
    await this.deps.storage?.assertAdmission([
      ...(this.deps.storagePaths ?? []),
      worktreePath,
      account.config_dir,
    ]);
    this.assertLegacyRuntime(sessionId);
    // K22: a fresh conversation in place of the stored one, written once every
    // check that can refuse has passed, just before intent or the legacy spawn.
    // Its stored-ref check runs before the caller's own step there, which may
    // consume a kept continue message, so a refusal leaves the message kept.
    const replacesRef =
      launchOpts?.nativeSessionId !== undefined && resumeRef === undefined
        ? (this.deps.sessions.get(sessionId).agent_session_ref ?? undefined)
        : undefined;
    const restart =
      replacesRef === undefined
        ? undefined
        : async () => {
            const ref = await adapter.resolveSessionRef(launchOpts!, account);
            return (before?: () => void) => () => {
              this.assertStoredRef(sessionId, replacesRef);
              before?.();
              this.restartConversation(sessionId, ref, replacesRef);
            };
          };
    if (this.launchBackend.kind === 'independent') {
      try {
        const mode = this.deps.sessions.get(sessionId).agent_mode ?? 'interactive';
        const opts = launchOpts ?? {
          worktreePath,
          sessionId,
          skipPermissions: this.deps.sessions.get(sessionId).skip_permissions,
        };
        const initialRef =
          !resumeRef && mode === 'interactive' && adapter.capabilities.presetSessionId
            ? await adapter.resolveSessionRef(opts, account)
            : undefined;
        const priorRefs =
          !resumeRef && !adapter.capabilities.presetSessionId && adapter.existingSessionRefs
            ? [...(await adapter.existingSessionRefs(worktreePath, account))]
            : undefined;
        if (initialRef !== undefined && replacesRef === undefined)
          this.deps.sessions.setAgentSessionRef(sessionId, initialRef);
        const replace = restart ? await restart() : undefined;
        const intent = replace === undefined ? beforeIntent : replace(beforeIntent);
        await this.launchBackend.launcher.launch(
          sessionId,
          // Built inside the launcher with no await before its intent, so the
          // mark read here is the one the launch is recorded with (A7).
          () => ({
            file: adapter.binary,
            args: [],
            cwd: worktreePath,
            env: attended ? {} : this.unattendedEnv(sessionId, adapter),
            cols: 120,
            rows: 32,
          }),
          {
            programme,
            creation,
            beforeLaunch: await providerResumeGuard(adapter, account, resumeRef, beforeLaunch),
            ...(intent ? { beforeIntent: intent } : {}),
            ...(replacesRef === undefined ? {} : { replacesRef }),
            ...(adapter.unsetEnv?.length ? { accountEnv: true } : {}),
            ...(adapter.runtimeProviderListed === true ? { listedProvider: adapter.id } : {}),
            ...(origin === undefined ? {} : { origin }),
            ...(launchOpts?.builtinCommandArgs
              ? { builtinCommandArgs: launchOpts.builtinCommandArgs }
              : {}),
            provider: {
              id: adapter.id,
              config_dir: account.config_dir,
              mode,
              skip_permissions: opts.skipPermissions,
              ...(launchOpts?.commandArgs?.length ? { command_args: launchOpts.commandArgs } : {}),
              ...(opts.prompt === undefined ? {} : { prompt: opts.prompt }),
              ...(mode === 'interactive' && adapter.detachedForks
                ? { detached_forks: 1 as const, detached_fresh_chats: 1 as const }
                : {}),
              ...(resumeRef === undefined ? {} : { resume_ref: resumeRef }),
              ...(initialRef === undefined ? {} : { initial_ref: initialRef }),
              ...(priorRefs === undefined ? {} : { prior_refs: priorRefs }),
              ...(opts.model ? { model: opts.model } : {}),
              ...(opts.effort ? { effort: opts.effort } : {}),
            },
          },
        );
        if (this.deps.sessions.get(sessionId).native_sync === 'fallback') {
          const warn = () =>
            this.emit('notice', {
              level: 'warning',
              title: 'Conversation switching is not synchronised',
              detail: `${adapter.displayName} will keep running, but in-agent conversation switches will stay in this terminal tab.`,
              session: sessionId,
            } satisfies NoticeEvent);
          // Hook-based CLIs first bind after the PTY starts. This grace period
          // only delays the notice and never grants control or changes sync.
          const owner = this.deps.runtimes?.ownerOf(sessionId);
          if (adapter.lifecycleSignals && owner && mode === 'interactive') {
            setTimeout(() => {
              if (
                this.shuttingDown ||
                this.deps.runtimes?.ownerOf(sessionId)?.runtime_id !== owner.runtime_id
              )
                return;
              if (this.deps.sessions.get(sessionId).native_sync === 'fallback') warn();
            }, 10_000).unref();
          } else warn();
        }
      } catch (error) {
        if (
          !this.deps.runtimes?.ownerOf(sessionId) &&
          !this.shuttingDown &&
          this.deps.sessions.get(sessionId).status !== 'archived'
        ) {
          this.transition(sessionId, 'exited');
          this.deps.events.record(sessionId, 'spawn_failed', { message: String(error) });
        }
        throw error;
      }
      return;
    }
    const replace = restart ? await restart() : undefined;
    await this.legacy.spawnAgent(
      sessionId,
      worktreePath,
      account,
      adapter,
      args,
      initial,
      launchOpts,
      resumeRef,
      replace === undefined ? beforeLegacySpawn : replace(beforeLegacySpawn),
    );
  }

  /**
   * K22: whether this Resume starts a fresh conversation in place of the
   * stored one, which the agent cannot resume: `empty` (nothing to resume,
   * and the id is taken) or `absent` (nothing saved under the id, which the
   * agent takes again). Only an interactive agent with preset ids, never for
   * an exact ref, and only on the adapter's certain answer. Returns the ref it
   * judged and the answer, or null.
   */
  private async unstartedRef(
    session: Session,
    exactRef: string | undefined,
  ): Promise<{ ref: string; state: UnstartedConversation } | null> {
    const ref = session.agent_session_ref;
    if (
      exactRef !== undefined ||
      session.kind !== 'agent' ||
      session.agent_mode === 'headless' ||
      !ref ||
      session.account_id === null ||
      session.agent_type === null
    )
      return null;
    try {
      const adapter = this.deps.adapters.get(session.agent_type);
      if (!adapter.unstartedConversation || !adapter.capabilities.presetSessionId) return null;
      const account = this.deps.accounts.get(session.account_id);
      const state = await adapter.unstartedConversation(ref, session.worktree_path, account);
      return state === 'empty' || state === 'absent' ? { ref, state } : null;
    } catch {
      return null;
    }
  }

  /**
   * K22: points the placement at its fresh conversation and records why. Runs
   * once, just before durable launch intent (or the legacy spawn), after the
   * stored ref is checked again: a change since the Resume refuses the launch.
   * A fresh conversation under the stored ref itself is the `absent` case
   * (nothing was saved under it), and a new ref the `unstarted` (`empty`) one.
   */
  private restartConversation(sessionId: string, ref: string, previous: string): void {
    this.assertStoredRef(sessionId, previous);
    this.deps.sessions.setAgentSessionRef(sessionId, ref);
    this.deps.events.record(sessionId, 'session_ref_restarted', {
      ref,
      previous_ref: previous,
      reason: ref === previous ? 'absent' : 'unstarted',
    });
  }

  /** K22: refuses a fresh launch when the placement's ref changed since the Resume chose it. */
  private assertStoredRef(sessionId: string, expected: string): void {
    if (this.deps.sessions.get(sessionId).agent_session_ref !== expected)
      throw ApiError.conflict(
        'conversation_changed',
        'The native conversation changed before resume',
      );
  }

  setPeerLifetimes(
    hook: { callerEnded(sessionId: string, authorised: () => boolean): Promise<unknown> } | null,
  ): void {
    this.peerLifetimes = hook;
  }

  /**
   * Starts the stops of the chats below an ended caller, under the request's
   * own authority. Never throws and never waits: a stop can take seconds to
   * confirm, and the kill or archive already happened. The hook tracks its
   * stops, so shutdown waits for them.
   */
  private endCaller(id: string, authorised: () => boolean): void {
    let ending: Promise<unknown> | undefined;
    try {
      ending = this.peerLifetimes?.callerEnded(id, authorised);
    } catch (error) {
      console.warn(`peer caller-end ${id} failed: ${(error as Error).message}`);
      return;
    }
    void ending?.catch((error: unknown) =>
      console.warn(`peer caller-end ${id} failed: ${(error as Error).message}`),
    );
  }

  setSignalPort(port: number): void {
    this.legacy.setSignalPort(port);
  }
  signalNonceFor(session: string): string | null {
    return this.legacy.signalNonceFor(session);
  }
  signalAgentStatus(nonce: string, state: 'working' | 'waiting_input'): boolean {
    return this.legacy.signalAgentStatus(nonce, state);
  }
  signalAgentTurn(signal: AgentTurnSignal): boolean {
    return this.legacy.signalAgentTurn(signal);
  }
  signalAgentLifecycle(signal: LifecycleSignal): Promise<boolean> {
    return this.legacy.signalAgentLifecycle(signal);
  }
  expectExit(stream: string, term?: string): void {
    this.legacy.expectExit(stream, term);
  }

  recordPrompt(id: string, at = new Date().toISOString()): void {
    this.persistence.observe(() => {
      const projectId = this.deps.sessions.recordPrompt(id, at);
      if (projectId) this.emit('sessions-changed', { projectIds: [projectId] });
    });
  }

  private transition(id: string, status: SessionStatus): void {
    const s = this.deps.sessions.setStatus(id, status);
    this.persistence.forget(id);
    this.emit('status', {
      session: id,
      status,
      last_activity_at: s.last_activity_at,
    } satisfies StatusEvent);
  }

  /** Worktree-missing and stale-running badges are computed, never stored (SPEC §4). */
  private withComputed(session: Session): Session {
    const pending = this.persistence.state(session.id);
    if (pending) session = { ...session, status: pending.status, persistence_pending: true };
    if (session.kind === 'terminal') {
      const detected = this.legacy.terminalAgent(session.id);
      session = {
        ...session,
        detected_agent_type:
          detected === undefined
            ? (this.deps.runtimeTerminalAgent?.(session.id) ?? null)
            : detected,
      };
    }
    if (session.status === 'archived') return session;
    const switching = this.accountSwitching(session.id);
    if (switching !== undefined) session = { ...session, account_switching: switching };
    // Held in daemon memory only, never stored: the reconciler checks that its
    // owner still serves this placement on the same segment.
    const pending_prompt =
      session.kind === 'agent' ? this.deps.runtimePendingPrompt?.(session.id) : undefined;
    if (pending_prompt !== undefined) session = { ...session, pending_prompt };
    const computed = existsSync(session.worktree_path)
      ? session
      : { ...session, worktree_missing: true };
    return this.legacy.staleRunning(computed) ? { ...computed, stale_running: true } : computed;
  }
}

/** `promptsRestorable`'s key: one session's launch under one account. */
function promptsRestoreKey(sessionId: string, accountId: number): string {
  return `${sessionId}\u0000${accountId}`;
}

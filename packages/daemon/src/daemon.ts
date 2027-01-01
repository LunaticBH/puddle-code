import type { NativeBackgroundFork } from './sessions/native-background.js';
import { HuddleOfflineReadouts } from './huddle/execution/readouts/offline.js';
import { HuddleCrashRecovery } from './runtime/huddle/recovery/automatic.js';
import { recoverHuddlesAtStartup } from './runtime/huddle/recovery/startup.js';
import { HuddleAgentLifecycle } from './huddle/operations/lifecycle/service.js';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StorageMonitor } from './storage/monitor.js';
import { createAdaptorServer, upgradeWebSocket, type ServerType } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { terminalCompression } from './ws/compression.js';
import type { AgentAdapter } from './agents/adapter.js';
import { LoginAnswers } from './agents/accounts/login-answers.js';
import { AccountObservations } from './agents/accounts/observations.js';
import { ProfileSharedConfig } from './agents/accounts/shared-config.js';
import {
  AccountSkillInstaller,
  HISTORY_ACCOUNT_SKILL,
  PEER_ACCOUNT_SKILL,
} from './agents/accounts/history-skill-installer.js';
import { loginChanged } from './agents/accounts/usage-reads.js';
import { defaultAdapters } from './agents/defaults.js';
import { AdapterRegistry } from './agents/registry.js';
import { HistoryGrants } from './security/history-grants.js';
import { PeerGrants } from './security/peer-grants.js';
import { loginChangedListeners } from './peers/login-listeners.js';
import { PeerAsks } from './peers/asks.js';
import { PeerControl } from './peers/control.js';
import { PeerRelays } from './peers/relay.js';
import { PeerMoves } from './peers/move.js';
import { PeerReports } from './peers/report.js';
import { buildHandoffPrompt } from './sessions/handoff.js';
import { runtimeHasUnsettledTurn } from './db/stores/runtime-results/pending.js';
import { PeerStarts } from './peers/start.js';
import { PeerTakeover } from './peers/takeover.js';
import { PeerAttention } from './peers/attention.js';
import { PeerLinkStore } from './db/stores/peer-links.js';
import { historySkillEnabled } from './history/skill-setting.js';
import { loadConfig, readConfig } from './config.js';
import { LogRetention } from './logs/retention.js';
import { NotebookKernels } from './notebooks/kernels.js';
import { createCodeProviders } from './code/provider.js';
import { createCodeTerminalLauncher } from './code/terminal.js';
import { CompilationService } from './compilation/service.js';
import { openDatabase } from './db/db.js';
import { readHostBootIdentity, requireNoHostRemoval } from '@puddle/shared/node/host-control';
import { AccountStore } from './db/stores/accounts.js';
import { EventStore } from './db/stores/events.js';
import { ProfileStore } from './db/stores/profiles.js';
import { ProfileStateStore } from './db/stores/profile-states.js';
import { ProjectStore } from './db/stores/projects.js';
import { RemovalStore } from './db/stores/removals.js';
import { RepoStore } from './db/stores/repos.js';
import { LayoutStore } from './db/stores/layouts.js';
import { ScratchpadStore } from './db/stores/scratchpad.js';
import { reconcileProfileDirs } from './db/profile-dirs.js';
import { SessionStore } from './db/stores/sessions.js';
import { ConversationStore } from './db/stores/conversations.js';
import { CompilationSettingsStore } from './db/stores/compilation-settings.js';
import { KeyedMutex } from './git/mutex.js';
import { ProjectMemory } from './project-memory/service.js';
import { buildApp } from './http/app.js';
import { closeRefusedBodies, type RefusedBodyTimers } from './http/refused-bodies.js';
import { LogStore } from './logs/log-store.js';
import { LatexProvider } from './latex/provider.js';
import { ensureHome, resolvePaths } from './paths.js';
import { PortScanner } from './ports/scanner.js';
import { beginExecutionStops } from './execution-stops.js';
import { attachProxyUpgrade } from './proxy/upgrade.js';
import { ProxySocketTracker } from './proxy/sockets.js';
import { PtyManager } from './pty/pty-manager.js';
import { TerminalTheme } from './pty/terminal-theme.js';
import { installShellHooks } from './pty/shell-hooks.js';
import { clearRuntime, writeRuntime } from './runtime-file.js';
import {
  PROTOCOL_VERSION,
  hostUpdateTerminal,
  type HostUpdateCommand,
  type HostUpdateReply,
} from '@puddle/shared';
import { LeaseRegistry } from './security/leases.js';
import { ProfileAccess } from './security/profile-access.js';
import { startHostControl } from './security/control.js';
import { ensureToken } from './security/token.js';
import { ConversationShare } from './sessions/conversation-share.js';
import { ConversationCatalogue } from './sessions/conversation-catalogue.js';
import { MarkerFileSync } from './sessions/onboarding.js';
import { accountHasLiveSession } from './sessions/account-activity.js';
import { AccountPreLaunch } from './sessions/pre-launch.js';
import { reconcilePass } from './sessions/reconcile.js';
import { runBootPass } from './sessions/restart/boot-pass.js';
import { launchBootId, signalShutdownThisBoot } from './runtime/ownership/fork-boot.js';
import { settleSwitches } from './sessions/restart/switches.js';
import { subscribePushNotifications } from './sessions/push-notifications.js';
import {
  SessionService,
  type NoticeEvent,
  type SessionSwitchEvent,
  type StatusEvent,
} from './sessions/service.js';
import { TranscriptService, type TranscriptRing } from './sessions/transcript/service.js';
import { followTranscriptContinuity } from './sessions/transcript/continuity.js';
import { TranscriptFollowers } from './sessions/transcript/follower.js';
import { RuntimeObservationStore } from './db/stores/runtime-observations.js';
import { RuntimeStore } from './db/stores/runtimes.js';
import { HostUpdateCompatibility } from './updates/preflight/compatibility.js';
import { HostUpdateImpact } from './updates/preflight/impact.js';
import { HostUpdateCapacity } from './updates/preflight/capacity.js';
import { HostUpdateConnector } from './updates/preflight/connector.js';
import { HostUpdateInspection } from './updates/preflight/inspection.js';
import { HostUpdateSupervision } from './updates/preflight/supervision.js';
import { HostUpdateCoordinator } from './updates/coordinator.js';
import { RemoteHostUpdates } from './updates/remote/control.js';
import { stageRemoteHostUpdate } from './updates/remote/staging.js';
import { remoteMaintenanceAuthority } from './security/remote/maintenance.js';
import { HostReleaseChecks } from './updates/catalogue/releases.js';
import { hostUpdateCatalogue } from './updates/catalogue/inventory.js';
import {
  daemonUpdatePause,
  releaseCollectionPause,
  stoppingLongWork,
} from './updates/maintenance/daemon.js';
import { buildHostCapabilities, readDatabaseSchema } from './db/fork/compare.js';
import { HostUpdateOperations } from './updates/operations/store.js';
import { HostAdmission } from './host/lifecycle/admission.js';
import {
  defaultHistoryCompileCache,
  pruneHistoryCompileCaches,
} from './history/worker/compile-cache.js';
import { HistoryWorkers } from './history/worker/pool.js';
import { HistoryArchive } from './history/archive/service.js';
import { continuedProjectsOf } from './history/archive/continued-projects.js';
import { HistoryContinues } from './history/continue/service.js';
import { continueSeedSource } from './history/continue-seed-source.js';
import { HistoryImports } from './history/import/coordinator.js';
import { HistoryIndexService } from './history/index/service.js';
import { HistoryResolver } from './history/resolve.js';
import { HistorySearch, eventCoverage } from './history/search-service.js';
import { CHAT_TRANSCRIPT_AGENTS } from './agents/chat-transcripts.js';
import { CRITICAL_BYTES } from './storage/inspect.js';
import { HostBackgroundTasks } from './host/lifecycle/background.js';
import { ReleaseCollectionMaintenance } from './host/installation/collection/maintenance.js';
import { logHeldReleaseCollection } from './host/installation/collection/held.js';
import { RuntimeLogRetention } from './storage/runtime-retention/compaction.js';
import { startUpdateWorker } from './updates/worker/supervisor.js';
import { startUpdateRecoveryWorker } from './updates/recovery/worker/supervisor.js';
import { resolveInstalledRuntimeRelease } from './runtime/lifecycle/release.js';
import { RuntimeConnections } from './runtime/transport/connections.js';
import { RuntimeReconciler } from './runtime/controller/reconcile.js';
import { RuntimeNotifications } from './runtime/controller/notifications.js';
import { runtimeSwitchSettled } from './runtime/controller/switch-settled.js';
import { runtimeTurnIdle } from './runtime/controller/turn-idle.js';
import { agentContinueRefusal, startsThroughCmd } from './sessions/migration/windows-continue.js';
import { AutoContinueStore } from './db/stores/auto-continue.js';
import { AutoContinue } from './sessions/migration/auto-continue.js';
import { LimitAlerts } from './sessions/migration/limit-alert.js';
import { transcriptLastTurn } from './sessions/migration/last-turn.js';
import { transcriptActivity } from './sessions/migration/activity.js';
import { transcriptLimitModel } from './sessions/migration/limit-model.js';
import {
  selectContinueTarget,
  sourceContinueCapacity,
  type ContinueTargetDeps,
} from './sessions/migration/target.js';
import { OwnerActivity } from './sessions/migration/owner-activity.js';
import { ownerInputHandler } from './sessions/owner-input.js';
import { resetTimeReader } from './sessions/migration/reset-time.js';
import { folderTrustOutlook } from './sessions/migration/folder-trust.js';
import { RuntimeServiceCleanup } from './runtime/lifecycle/service-cleanup.js';
import { RuntimeServiceCleanupStore } from './db/stores/runtime-service-cleanup.js';
import { notificationContent } from './sessions/notification-content.js';
import { RuntimeTerminals } from './runtime/controller/terminals.js';
import { RuntimeControls } from './runtime/controller/controls.js';
import { RuntimeProcesses } from './runtime/controller/processes.js';
import { RuntimeLauncher, type RuntimeLaunchConfiguration } from './runtime/lifecycle/launcher.js';
import { readRuntimeShellHooks } from './runtime/execution/shell-hooks.js';
import {
  acquireRuntimeControllerWhenAvailable,
  runtimeDirectory,
} from './runtime/ownership/storage.js';
import { runtimePriorRefs, runtimeRivalSnapshot } from './runtime/controller/session-refs.js';
import { RuntimeProgrammeTurns } from './runtime/controller/programme-turns.js';
import { ProgrammeTurnStore } from './puddlang/runtime-turn-store.js';
import { WorktreeManager } from './worktrees/manager.js';
import { WsGateway } from './ws/gateway.js';
import { PuddlangService } from './puddlang/service.js';
import { PuddlangStore } from './puddlang/store.js';
import { HuddleService } from './huddle/control/service.js';
import { HuddleExecutionService } from './huddle/execution/service.js';
import { resolveHuddleAgent } from './huddle/execution/agents.js';
import { HuddleSessionFeed } from './huddle/triggers/sessions/feed.js';
import { HuddleSessionDispatcher } from './huddle/triggers/sessions/dispatcher.js';
import { HuddleCompletionBaselines } from './huddle/triggers/completions/baselines.js';
import { HuddleCompletionDispatcher } from './huddle/triggers/completions/dispatcher.js';
import { HuddleAgentDispatcher } from './huddle/operations/dispatch/service.js';
import { HuddleAgentTurns } from './huddle/operations/turns/service.js';
import { HuddleTurnStore } from './huddle/operations/turns/store.js';
import { HuddleAgentSpawns } from './huddle/operations/spawns/service.js';
import { HuddleSpawnStore } from './huddle/operations/spawns/store.js';
import { HuddlePlacements } from './db/stores/huddle/placements.js';
import type { HostUpdateCheckpointReference } from '@puddle/shared';
import { HostUpdateCheckpointWriter } from './updates/checkpoints/store.js';
import { HostUpdateAdoptionWriter } from './updates/checkpoints/adoption.js';
import { pendingDaemonUpdateShutdown } from './updates/worker/shutdown.js';
import { HostShutdown } from './host/shutdown/attempt.js';
import { HostShutdownReviewer, hostShutdownFacts } from './host/shutdown/review.js';
import { detachedDaemonExitPermitted } from './host/shutdown/detached.js';

export interface DaemonOptions {
  /** Overrides PUDDLE_HOME / ~/.puddle (tests). */
  home?: string;
  /** Overrides config.json's port; 0 picks a free port (tests). */
  port?: number;
  /** Adapter set; defaults to the real ones (tests inject fakes). */
  adapters?: AgentAdapter[];
  version?: string;
  /** Quiet window for waiting_input detection (tests shrink it). */
  statusQuietMs?: number;
  /** Override launch dependencies in tests; false isolates legacy migration fixtures only. */
  runtime?: RuntimeLaunchConfiguration | false;
  /**
   * How this process closes and exits on request, the same path SIGTERM takes. Shut down
   * uses it only for a daemon no service manager supervises (an installer nohup marker).
   * It is separate from `onShutdown`, which answers the Windows host-control request.
   */
  exit?: () => void;
  /**
   * Accepts the host-control `shutdown` request (28.72) on Windows: the daemon
   * stops as `stop()` does, then calls this, with the error when stopping
   * failed (puddled's entry point then exits 0, or 1 after a failure).
   * Without it, and off Windows, the request is answered `invalid_control`.
   */
  onShutdown?: (error?: unknown) => void;
  /** Injected for tests; selects the Windows shutdown order. */
  platform?: NodeJS.Platform;
  /** Node server options, for tests that shorten its timers. */
  http?: Pick<import('node:http').ServerOptions, 'requestTimeout' | 'connectionsCheckingInterval'>;
  /** The grace timer for a refused request's body (`http/refused-bodies.ts`), injected by tests. */
  refusedBodyTimers?: RefusedBodyTimers;
}

export interface RunningDaemon {
  port: number;
  authority: LeaseRegistry;
  paths: ReturnType<typeof resolvePaths>;
  service: SessionService;
  updateInspection: HostUpdateInspection;
  admission: HostAdmission;
  /** Update evidence is accepted only for an already-dispatched daemon operation. */
  stop(update?: HostUpdateCheckpointReference): Promise<void>;
}

/**
 * Composition root: constructs every subsystem, runs the boot reconcile pass,
 * starts the periodic fetch loop and the HTTP+WS server.
 */
export async function startDaemon(opts: DaemonOptions = {}): Promise<RunningDaemon> {
  const paths = resolvePaths(opts.home);
  ensureHome(paths);
  requireNoHostRemoval(paths.home);
  const config = loadConfig(paths);
  const authority = new LeaseRegistry();
  const admission = new HostAdmission();
  const terminalIO = new HostAdmission();
  const upkeep = new HostBackgroundTasks();
  let updateCoordinator: HostUpdateCoordinator | null = null;
  let remoteUpdates: RemoteHostUpdates | null = null;
  let releaseCollection: ReleaseCollectionMaintenance | null = null;
  let observedTerminalUpdate = '';
  let announceHostUpdates = () => {};
  let hostShutdown: HostShutdown | null = null;
  const executeHostUpdate = async (
    command: HostUpdateCommand,
    authorised: () => boolean,
  ): Promise<HostUpdateReply> => {
    const result = await (updateCoordinator?.execute(command, authorised) ??
      Promise.resolve({ ok: false as const, code: 'unavailable' as const, operation: null }));
    if (command.action !== 'status') announceHostUpdates();
    const operation = result.operation;
    if (operation && hostUpdateTerminal(operation.phase)) {
      const identity = `${operation.id}:${operation.revision}`;
      if (identity !== observedTerminalUpdate) {
        observedTerminalUpdate = identity;
        releaseCollection?.request();
      }
    }
    return result;
  };
  let controlInfo: {
    port: number;
    version: { version: string; protocol: typeof PROTOCOL_VERSION };
  } | null = null;
  const failedStartup: Array<() => void | Promise<void>> = [];
  let cleanupFailed = false;
  const platform = opts.platform ?? process.platform;
  // A shutdown request can arrive between the bind and startDaemon's return:
  // it then waits for the stop handle.
  let stopDaemon: (() => Promise<void>) | null = null;
  let shutdownRequested = false;
  const onShutdown = opts.onShutdown;
  const requestShutdown = onShutdown
    ? () => {
        if (!stopDaemon) {
          shutdownRequested = true;
          return;
        }
        void stopDaemon().then(
          () => onShutdown(),
          (error: unknown) => onShutdown(error ?? new Error('Daemon stop failed')),
        );
      }
    : undefined;
  try {
    const closeControl = await startHostControl(
      paths.home,
      authority,
      () => controlInfo,
      executeHostUpdate,
      {
        check: (profile, claim) => remoteMaintenanceAuthority(paths.home, profile, claim),
        execute: (command, authorised) => {
          if (!remoteUpdates) throw new Error('Host maintenance is unavailable');
          return remoteUpdates.execute(command, authorised);
        },
      },
      {
        execute: (command, authorised, channel) =>
          hostShutdown
            ? hostShutdown.execute(command, authorised, channel)
            : Promise.resolve({ kind: 'error', code: 'unavailable' }),
        release: (channel) => hostShutdown?.release(channel),
      },
      { platform, ...(requestShutdown ? { onShutdown: requestShutdown } : {}) },
    );
    failedStartup.push(closeControl);
    requireNoHostRemoval(paths.home);
    ensureToken(paths);
    // The boot read (reg.exe on Windows, bounded) runs beside the database open.
    const hostBootRead = readHostBootIdentity();
    const db = openDatabase(paths.dbFile);
    failedStartup.push(async () => {
      // A failed drain does not prove its callbacks stopped using SQLite.
      if (cleanupFailed) return;
      await upkeep.close();
      db.close();
    });

    const profiles = new ProfileStore(db);
    const accounts = new AccountStore(db);
    const repos = new RepoStore(db);
    const projects = new ProjectStore(db);
    const profileStates = new ProfileStateStore(db);
    const removals = new RemovalStore(db);
    const scratchpad = new ScratchpadStore(db);
    const layouts = new LayoutStore(db);
    const sessions = new SessionStore(db);
    const runtimes = new RuntimeStore(db);
    const conversations = new ConversationStore(db);
    const events = new EventStore(db);
    // The last frontend report seeds new owners and converges adopted ones.
    const terminalTheme = new TerminalTheme(() => runtimeReconciler.refreshThemes());
    const adapters = new AdapterRegistry(opts.adapters ?? defaultAdapters);
    // Past-chat search grants (M12a): minted only here, after the daemon listens.
    const historyGrants = new HistoryGrants({
      home: paths.home,
      runtimes,
      declaresHistorySkill: (id) =>
        adapters.has(id) && adapters.get(id).declaresHistorySkill === true,
      enabled: (id) => historySkillEnabled(profiles, id),
    });
    failedStartup.push(() => historyGrants.close());
    // Peer grants (peer agents X10): minted only here too, after the daemon listens.
    const peerLinks = new PeerLinkStore(db);
    const peerGrants = new PeerGrants({
      home: paths.home,
      runtimes,
      sessions,
      accounts,
      profiles,
      links: peerLinks,
    });
    failedStartup.push(() => peerGrants.close());
    // Each change that can narrow a grant revokes synchronously, then checks again.
    profiles.onPeerChanged = (id) => void peerGrants.profileChanged(id);
    sessions.onPeerControlChanged = (id) => void peerGrants.chatChanged(id);
    accounts.onPeerSettingsChanged = (id) => void peerGrants.accountChanged(id);
    const hostBootId = await hostBootRead;
    const runtimeReconciler = new RuntimeReconciler({
      home: paths.home,
      bootId: hostBootId,
      db,
      runtimes,
      sessions,
      conversations,
      events,
      captureEnabled: (profileId) => profiles.getSettings(profileId).captureSessionEnv,
      theme: () => terminalTheme.colours(),
      historyGrants,
      peerGrants,
    });
    profiles.onCaptureChanged = (id) => runtimeReconciler.refreshProfile(id);
    const runtimeConnections = new RuntimeConnections(
      paths.home,
      runtimes,
      {
        connected: (id, client) => runtimeReconciler.attach(id, client),
        missing: (id) => runtimeReconciler.retire(id),
        huddleConnected: (id, client) => runtimeReconciler.attachHuddle(id, client),
        huddleMissing: (id) => runtimeReconciler.retire(id),
      },
      await acquireRuntimeControllerWhenAvailable(paths.home),
    );
    failedStartup.push(() => runtimeConnections.close());
    failedStartup.push(() => runtimeReconciler.close());
    const runtimeTerminals = new RuntimeTerminals(
      paths.home,
      runtimes,
      runtimeConnections,
      runtimeReconciler.observations,
    );
    const bootForks: NativeBackgroundFork[] = [];
    const captureBootFork = (fork: NativeBackgroundFork) => bootForks.push(fork);
    runtimeReconciler.on('background-conversation', captureBootFork);
    const bootSwitches: SessionSwitchEvent[] = [];
    const captureBootSwitch = (event: SessionSwitchEvent) => {
      if (event.outcome === 'rebound' && event.cause !== 'resume') bootSwitches.push(event);
    };
    runtimeReconciler.on('session-switched', captureBootSwitch);
    await runtimeConnections.connect();
    const runtimeControls = new RuntimeControls(
      runtimes,
      runtimeConnections,
      runtimeReconciler,
      () => new HuddleSessionFeed(db).checkpoint(),
      new HuddleCompletionBaselines({
        runtimes,
        connections: runtimeConnections,
        sessions,
        projects,
      }).capture,
    );
    failedStartup.push(() => runtimeControls.close());
    const runtimeLauncher =
      opts.runtime !== false
        ? new RuntimeLauncher(
            {
              home: paths.home,
              environment: Object.fromEntries(
                Object.entries(process.env).filter(
                  (entry): entry is [string, string] => entry[1] !== undefined,
                ),
              ),
              runtimes,
              sessions,
              projects,
              profiles,
              connections: runtimeConnections,
              reconciler: runtimeReconciler,
              theme: () => terminalTheme.colours(),
            },
            opts.runtime ?? { installed: true },
          )
        : undefined;
    if (runtimeLauncher) failedStartup.push(() => runtimeLauncher.close());
    const compilationSettings = new CompilationSettingsStore(db);

    const storagePaths = [paths.home, paths.logsDir, paths.worktreesDir, tmpdir()];
    const storage = new StorageMonitor(() => [
      ...storagePaths,
      ...repos.list().map((repo) => repo.path),
      ...sessions
        .list()
        .filter((session) => ['starting', 'running', 'waiting_input'].includes(session.status))
        .map((session) => session.worktree_path),
      ...accounts.list().map((account) => account.config_dir),
    ]);
    // A write to an existing metadata page tests SQLite recovery without replaying
    // any failed user operation or allocating a separate probe database.
    const schemaVersion = db.pragma('user_version', { simple: true }) as number;
    storage.setDatabaseProbe(() => {
      db.pragma(`user_version = ${schemaVersion}`);
    });
    void storage.refresh().catch((error: unknown) => console.warn('Storage check failed:', error));
    storage.start();
    failedStartup.push(() => storage.dispose());
    const logs = new LogStore(paths.logsDir, config.replayBytes, config.logMaxBytes, (degraded) =>
      storage.setLogsDegraded(degraded),
    );
    // Clients report their resolved terminal colours over the WS (14.1); the
    // PTY layer answers agents' OSC 10/11 colour queries from the last report.
    const ptys = new PtyManager(logs, terminalTheme, paths.logsDir, (degraded) =>
      storage.setLogsDegraded(degraded, 'screens'),
    );
    const shellHooks = installShellHooks(paths);
    failedStartup.push(() => {
      ptys.killAll();
      logs.closeAll();
    });
    const scanner = new PortScanner({
      ptys,
      external: new RuntimeProcesses(runtimes, runtimeConnections),
    });
    const worktrees = new WorktreeManager({
      runtimes,
      paths,
      storage,
      mutex: new KeyedMutex(),
      repos,
      sessions,
    });
    const latex = new LatexProvider({ sessions, repos });
    const notebooks = new NotebookKernels({ sessions, repos });
    failedStartup.push(() => notebooks.dispose());
    const onboarding = new MarkerFileSync({ repos, events, sessions, storage });
    failedStartup.push(() => onboarding.dispose());
    // Migration 004 rewrote config-dir paths to id-keyed; rename the dirs before
    // adapters install watches or inspect any native conversation store.
    reconcileProfileDirs(profiles.list(), paths);
    const sharedConfig = new ProfileSharedConfig({
      accounts,
      adapters,
      profiles,
      paths,
      mutex: new KeyedMutex(),
      isAccountIdle: (accountId) => !accountHasLiveSession({ sessions, runtimes }, accountId),
    });
    // Puddle's skill copies in each account (SPEC §5, "History skill" and
    // "Peer skill"): creation, boot reconcile, pre-launch and a changed
    // setting only, under one lock per account.
    const historySkill = new AccountSkillInstaller({
      accounts,
      adapters,
      profiles,
      paths,
      sharedConfig,
      mutex: new KeyedMutex(),
      skills: [HISTORY_ACCOUNT_SKILL, PEER_ACCOUNT_SKILL],
    });
    // One login answer per account (D4), shared by parity, the connectors
    // check and the guard before a launch, and cleared where its doc says.
    const loginAnswers = new LoginAnswers();
    const late: { gateway?: WsGateway } = {};
    const accountObservations = new AccountObservations({
      accounts,
      adapters,
      profiles,
      paths,
      sharedConfig,
      historySkill,
      sessions,
      ptys,
      background: upkeep,
      loginAnswers,
      // A login that keeps the flag true is handled as a changed login (28.66):
      // the kept usage belonged to the old one. Bound late, set below.
      loginRenewed: (account) => accounts.onLoggedInChanged?.(account),
      // The login watch (K21). The gateway is built below, and logins open
      // only through it, so these are bound late too.
      loginState: (account, state) => late.gateway?.accountChanged(account, state),
      loginViewers: (stream) => late.gateway?.viewerCount(stream, 'agent') ?? 0,
    });
    failedStartup.push(() => accountObservations.close());
    const share = new ConversationShare({
      accounts,
      adapters,
      paths,
      mutex: new KeyedMutex(),
      events,
    });
    const runtimeProgrammeTurns = new RuntimeProgrammeTurns(
      runtimes,
      runtimeConnections,
      runtimeReconciler,
      new ProgrammeTurnStore(db),
      (type) => adapters.has(type) && adapters.get(type).scriptedTurns === true,
    );
    // Exact peer asks (X13): one send each through the same busy gate, held by
    // maintenance admission. The off switch ends each open ask once, beside
    // the grants it already revokes.
    const peerAsks = new PeerAsks({
      db,
      sessions,
      accounts,
      profiles,
      links: peerLinks,
      runtimes,
      events,
      adapters,
      turns: runtimeProgrammeTurns,
      pendingPrompt: (id) => (runtimeReconciler.prompts.pending(id) ?? null) !== null,
      admission,
      // An owner unavailable at boot, or whose pass failed, may still hold a
      // result a restart's deadline must wait for (X26 review).
      reconciled: (id) =>
        runtimeConnections.get(id) !== null && !runtimeReconciler.pendingIds().includes(id),
    });
    failedStartup.push(() => void peerAsks.close());
    profiles.onPeerChanged = (id) => {
      void peerGrants.profileChanged(id);
      peerAsks.profileChanged(id);
    };
    // Automatic continue's claims and stored second decisions (K13), and the
    // owner's use that withdraws those: typing, prompt answers, his session events.
    const autoContinueStore = new AutoContinueStore(db);
    const ownerActivity = new OwnerActivity({
      redecisions: autoContinueStore.redecisions,
      events,
      // Shells a signal shutdown ends this boot are not the owner's use (K26.17).
      signalEnded: (sessionId) => {
        const owner = runtimes.selectedOwner(sessionId);
        return (
          !!owner &&
          signalShutdownThisBoot(runtimeDirectory(paths.home, owner.runtime_id), hostBootId)
        );
      },
    });
    failedStartup.push(() => ownerActivity.close());
    // The owner taking over a chat another chat started, and handing it back
    // (peer agents X17): his free input and Resume revoke its grant at once.
    const peerTakeover = new PeerTakeover({
      links: peerLinks,
      asks: peerAsks,
      grants: peerGrants,
      events,
      sessions,
      pendingPrompt: (id) => (runtimeReconciler.prompts.pending(id) ?? null) !== null,
      runtimes,
      unsettledTurn: (id) => runtimeHasUnsettledTurn(db, id),
    });
    const service = new SessionService({
      ownerActivity,
      peerTakeover,
      runtimes,
      runtimeControls,
      runtimeLauncher,
      runtimeTerminalAgent: (id) => runtimeTerminals.detectedAgent(id),
      runtimePendingPrompt: (id) => runtimeReconciler.prompts.pending(id),
      runtimeTurnIdle: (id) => runtimeTurnIdle({ runtimes, connections: runtimeConnections }, id),
      runtimeShellHooks: (id) => readRuntimeShellHooks(runtimeDirectory(paths.home, id)),
      runtimePriorRefs: (id) => runtimePriorRefs(paths.home, runtimes, id),
      runtimeRivalSnapshot: (id) => runtimeRivalSnapshot(paths.home, runtimes, id),
      runtimeSwitchSettled: (id, open) =>
        runtimeSwitchSettled(
          { reconciler: runtimeReconciler, connections: runtimeConnections, runtimes },
          id,
          open,
        ),
      runtimeProgrammeTurns,
      storage,
      storagePaths,
      profiles,
      accounts,
      repos,
      projects,
      sessions,
      conversations,
      events,
      worktrees,
      ptys,
      adapters,
      logs,
      onboarding,
      share,
      preLaunch: new AccountPreLaunch({
        paths,
        profiles,
        sessions,
        runtimes,
        sharedConfig,
        historySkill,
      }),
      accountPaths: paths,
      loginAnswers,
      // A switch by hand reads the conversation's last turn (SPEC §5). The
      // transcript service is built below, before any request is served.
      lastTurn: (id) => transcriptLastTurn(transcripts)(id),
      // A failed switch keeps its message only over an unchanged transcript.
      conversationActivity: (id, since) => transcriptActivity(transcripts)(id, since),
      shellHooks,
      statusQuietMs: opts.statusQuietMs,
    });
    // A peer turn's prompt counts as the child's latest prompt (upstream 054).
    peerAsks.onSent = (id) => service.recordPrompt(id);

    // Set, stop and the caller-end rule (X14): exact stops through the queued
    // runtime stop, and the session service's kill and archive end callers.
    const peerControl = new PeerControl({
      sessions,
      accounts,
      profiles,
      links: peerLinks,
      runtimes,
      events,
      asks: peerAsks,
      controls: runtimeControls,
      service,
      // Set's busy check: a question for the owner, or a turn still running
      // after its ask ended in Puddle only. A stop's answer for a chat that is
      // still on daemon-owned legacy terminals.
      pendingPrompt: (id) => (runtimeReconciler.prompts.pending(id) ?? null) !== null,
      unsettledTurn: (id) => runtimeHasUnsettledTurn(db, id),
      legacyLive: (id) => ptys.liveTerms(id).length > 0,
    });
    failedStartup.push(() => void peerControl.close());
    // Relay and report (X15): a relay is an ask admitted through the same
    // checks, and a report's request ids join the caller's key space.
    const peerRelays = new PeerRelays({ asks: peerAsks, sessions, accounts, events });
    const peerReports = new PeerReports({ profiles, links: peerLinks, events, asks: peerAsks });
    // Move (X16): scheduled by the chat, run once on the status that ends its
    // turn, never by polling. Its request ids join the caller's key space.
    const peerMoves = new PeerMoves({
      db,
      sessions,
      accounts,
      profiles,
      links: peerLinks,
      events,
      adapters,
      paths,
      service,
      asks: peerAsks,
      requestTaken: (callerId, requestId) => peerAsks.requestTaken(callerId, requestId),
      briefing: async (id) => {
        const session = sessions.get(id);
        return buildHandoffPrompt(
          {
            adapter: adapters.get(session.agent_type!),
            account: accounts.get(session.account_id!),
            session,
            logs,
          },
          platform,
        );
      },
      stopSource: (sourceId, moverId, authorised) =>
        peerControl.moveStop(sourceId, moverId, authorised),
      platform,
      // Windows: what the agent's resume launch would refuse in a continue's
      // first message, checked when the move is asked for (X51).
      ...(platform === 'win32'
        ? {
            continueRefusal: (message: string, accountId: number) =>
              agentContinueRefusal(
                message,
                adapters.get(accounts.get(accountId).agent_type),
                process.env,
              ),
          }
        : {}),
    });
    peerAsks.attachControl(peerMoves);
    service.on('status', (event: StatusEvent) =>
      peerMoves.statusChanged(event.session, event.status),
    );
    failedStartup.push(() => void peerMoves.close());
    service.setPeerLifetimes(peerControl);
    runtimeReconciler.on('changed', (projectId: string) =>
      service.emit('sessions-changed', { projectIds: [projectId] }),
    );
    runtimeReconciler.off('session-switched', captureBootSwitch);
    runtimeReconciler.on('session-switched', (event) => service.emit('session-switched', event));
    runtimeReconciler.on('status', (event) => service.emit('status', event));
    runtimeReconciler.on('prompt', (event) => service.emit('agent-prompt', event));
    runtimeConnections.on('disconnected', (id: string) => {
      const owner = runtimes.get(id);
      if (owner) service.emit('sessions-changed', { projectIds: [owner.project_id] });
    });
    const compilation = new CompilationService(
      [
        latex,
        ...createCodeProviders({
          sessions,
          repos,
          notebooks,
          runtimes,
          launchTerminal: createCodeTerminalLauncher({
            sessions,
            repos,
            projects,
            service,
            ptys,
            runtimes,
            runtimeReconciler,
          }),
        }),
      ],
      { settings: compilationSettings, projects, profiles },
    );
    failedStartup.push(() => compilation.dispose());
    const puddlang = new PuddlangService(new PuddlangStore(db), {
      profiles,
      accounts,
      projects,
      repos,
      adapters,
      service,
      worktrees,
    });
    failedStartup.push(() => puddlang.dispose());
    const huddles = new HuddleService({
      home: paths.home,
      profiles,
      projects,
      repos,
      worktrees,
      storage,
      placements: new HuddlePlacements(db),
      launcher: runtimeLauncher,
      changed: (projectId) => service.emit('sessions-changed', { projectIds: [projectId] }),
    });
    const huddleDispatcher = new HuddleAgentDispatcher({
      home: paths.home,
      runtimes,
      connections: runtimeConnections,
      reconciler: runtimeReconciler,
      turns: new HuddleAgentTurns(runtimeProgrammeTurns, new HuddleTurnStore(db)),
      lifecycle: new HuddleAgentLifecycle({
        db,
        sessions,
        runtimes,
        service,
        turns: runtimeProgrammeTurns,
        adapters,
      }),
      spawns: new HuddleAgentSpawns({
        store: new HuddleSpawnStore(db),
        service,
        adapters,
        runtimes,
        turns: runtimeProgrammeTurns,
        connections: runtimeConnections,
        controls: runtimeControls,
        // A5: a spawn reads its account's folder trust and never carries it.
        accounts,
        paths,
        // A6: a spawn that skips permission questions reads the profile gate again.
        profiles,
        // A8: a finished run's cleanup waits for the idle notification and
        // leaves a taken over or limited agent live.
        completed: {
          attention: runtimeReconciler.attention,
          limits: autoContinueStore,
          sessions,
        },
      }),
    });
    failedStartup.push(() => huddleDispatcher.close());
    const huddleSessionDispatcher = new HuddleSessionDispatcher({
      home: paths.home,
      feed: new HuddleSessionFeed(db),
      runtimes,
      connections: runtimeConnections,
      sessions,
      projects,
    });
    failedStartup.push(() => huddleSessionDispatcher.close());
    const huddleCompletionDispatcher = new HuddleCompletionDispatcher({
      home: paths.home,
      runtimes,
      connections: runtimeConnections,
      sessions,
      projects,
    });
    failedStartup.push(() => huddleCompletionDispatcher.close());
    const huddleOfflineReadouts = new HuddleOfflineReadouts(paths.home);
    failedStartup.push(() => huddleOfflineReadouts.close());
    const huddleExecution = new HuddleExecutionService({
      offlineReadouts: huddleOfflineReadouts,
      home: paths.home,
      accounts,
      adapters,
      profiles,
      projects,
      sessions,
      runtimes,
      definitions: huddles,
      agentBinding: (profile, project, reference, worktree, lifecycle) =>
        resolveHuddleAgent(
          { sessions, runtimes, turns: runtimeProgrammeTurns },
          profile,
          project,
          reference,
          worktree,
          lifecycle,
        ),
      controls: runtimeControls.huddles,
      launcher: runtimeLauncher,
      storage,
      // A5: Start and Apply carry folder trust for the accounts a graph spawns on.
      folderTrust: { paths, accounts, sessions, runtimes },
    });
    const updateInspection = new HostUpdateInspection({
      connector: new HostUpdateConnector(paths.home),
      compatibility: new HostUpdateCompatibility({
        home: paths.home,
        current: buildHostCapabilities(opts.version ?? '0.0.0'),
        databaseSchema: () => readDatabaseSchema(db),
        runtimes,
        connections: runtimeConnections,
      }),
      impact: new HostUpdateImpact({
        controller: randomUUID(),
        ptys,
        notebooks,
        compilation,
        puddlang,
      }),
      capacity: new HostUpdateCapacity(paths, storage),
      supervision: new HostUpdateSupervision({ home: paths.home, pid: process.pid }),
    });
    const updateAdoption = new HostUpdateAdoptionWriter({
      home: paths.home,
      db,
      runtimes,
      connections: runtimeConnections,
      reconciler: runtimeReconciler,
      version: opts.version ?? '0.0.0',
      nodePath: process.execPath,
      entryPath: fileURLToPath(import.meta.url),
      port: () => controlInfo?.port ?? null,
    });
    const stopPush = subscribePushNotifications(paths.home, service, {
      profiles,
      projects,
      sessions,
    });
    failedStartup.push(stopPush);
    const catalogue = new ConversationCatalogue({
      accounts,
      conversations,
      projects,
      repos,
      sessions,
      adapters,
      worktrees,
    });

    const attachFork = (event: NativeBackgroundFork) => {
      void service.attachBackground(event).catch((error: unknown) => {
        service.emit('notice', {
          level: 'warning',
          title: event.source?.freshSourceId
            ? 'New conversation could not open'
            : 'Native fork could not attach',
          detail:
            'Both conversations are preserved. ' +
            ((error as { code?: string })?.code === 'runtime_provider_unsupported' &&
            error instanceof Error
              ? error.message
              : 'You can resume the new conversation from the project.'),
        });
      });
    };
    catalogue.on('background-conversation', attachFork);
    runtimeReconciler.off('background-conversation', captureBootFork);
    runtimeReconciler.on('background-conversation', attachFork);

    failedStartup.push(async () => {
      service.beginShutdown();
      await catalogue.dispose();
      await service.drainObservations();
    });

    accountObservations.refresh();

    // Repair the shared conversation store's symlinks (missing/dangling) so
    // every account of a profile can still resolve its adopted conversations.
    upkeep.start('conversation-reconcile', () => share.reconcile());

    const sweptStates = profileStates.gc(config.uiStateRetentionDays);
    if (sweptStates > 0) console.log(`ui-state gc: ${sweptStates} stale row(s) removed`);

    const reconciled = reconcilePass({ sessions, events, projects, onboarding, runtimes });
    // Peer asks a restart left open (X26): never sent is not_sent, and each sent
    // one gets its deadline timer. No observer runs: a read settles it.
    peerAsks.boot();
    // A move a stopped daemon left running is recorded failed, never run again (X16).
    peerMoves.boot();
    if (reconciled.interrupted.length > 0) {
      console.log(`reconcile: ${reconciled.interrupted.length} session(s) marked interrupted`);
    }
    if (reconciled.protected.length > 0) {
      console.log(
        `reconcile: ${reconciled.protected.length} placement(s) retain independent runtime ownership; ${runtimeConnections.unavailableIds().length} owner(s) unavailable; ${runtimeReconciler.pendingIds().length} reconciliation(s) pending`,
      );
    }

    // Periodic fetch for repos with at least one non-archived session (SPEC §4).
    const fetchTimer = setInterval(
      () => {
        upkeep.startBatch('repository-fetch', repos.list(), async (repo) => {
          if (!repo.fetch_enabled || sessions.listActiveByRepo(repo.id).length === 0) return;
          await worktrees.fetchRepo(repo);
        });
      },
      config.fetchIntervalMinutes * 60 * 1000,
    );
    fetchTimer.unref();
    failedStartup.push(() => clearInterval(fetchTimer));

    const tracker = new ProxySocketTracker();
    // Chat transcripts (chat-mode C5a, C10, C11): pages for the route, and one
    // live follower per subscribed session, whose ring answers pages near the end.
    const transcripts: TranscriptService = new TranscriptService({
      sessions,
      accounts,
      adapters,
      events,
      profilesDir: paths.profilesDir,
      live: (id): TranscriptRing | undefined => transcriptFollowers.get(id),
    });
    const transcriptFollowers: TranscriptFollowers = new TranscriptFollowers({
      resolve: (id) => transcripts.locate(id).catch(() => null),
      status: (id) => {
        try {
          return sessions.get(id).status;
        } catch {
          return null;
        }
      },
    });
    failedStartup.push(() => transcriptFollowers.dispose());
    // Switches, migrations and resumes reach the live chat as they are
    // recorded, and a project's session changes find moved transcripts (C12).
    const stopTranscriptContinuity = followTranscriptContinuity({
      events,
      followers: transcriptFollowers,
      changes: [service, catalogue],
      projectOf: (id) => {
        try {
          return sessions.get(id).project_id;
        } catch {
          return null;
        }
      },
    });
    failedStartup.push(stopTranscriptContinuity);
    const gateway = new WsGateway({
      admission,
      terminalIO,
      runtimeTerminals,
      profileAccess: new ProfileAccess({ profiles, projects, sessions }),
      authority,
      ptys,
      logs,
      service,
      catalogue,
      theme: terminalTheme,
      transcripts: transcriptFollowers,
      ownerInput: ownerInputHandler({ activity: ownerActivity, service }),
    });
    late.gateway = gateway;
    // Login verification lands after the login PTY exits, when no request is in
    // flight to carry it — the push is what turns the accounts UI green (15.1).
    // A changed login also makes the agent's kept usage wrong (28.66): it is dropped first.
    // A flag that changed to logged out also drops the kept login answer (D4).
    // A logout withholds the caller grant of every runtime on the account. It runs
    // first, and each listener on its own, so a throw elsewhere never skips it (X10).
    accounts.onLoggedInChanged = loginChanged(
      adapters,
      loginChangedListeners(
        (accountId) => peerGrants.accountChanged(accountId),
        (account) => loginAnswers.flagChanged(account),
        (account) => gateway.accountChanged(account),
      ),
    );
    // Claude app export imports (28.87). Nothing starts here: the worker thread,
    // its timer and the history folders appear only when an import starts.
    // Workers keep Node's compiled code in this build's cache folder, and older
    // builds' folders are removed in the background (compile-cache.ts).
    const historyCompileCache = defaultHistoryCompileCache(paths.home);
    const historyWorkers = new HistoryWorkers(
      historyCompileCache === undefined ? {} : { compileCache: historyCompileCache },
    );
    if (historyCompileCache !== undefined) void pruneHistoryCompileCaches(historyCompileCache);
    // Built after the archive below; an upload reads it only when it runs.
    let historyContinues: HistoryContinues | undefined = undefined;
    const historyImports = new HistoryImports({
      profilesDir: paths.profilesDir,
      workers: historyWorkers,
      admission: (targets) => storage.assertAdmission(targets),
      freeBytes: async (target) =>
        (await storage.inspectPaths([target]))[0]?.available_bytes ?? null,
      floorBytes: CRITICAL_BYTES,
      emit: (event) => gateway.historyEvent(event),
      // A continue and an import of one profile never run together (M16c).
      continueRunning: (profile) => historyContinues?.running(profile) ?? false,
    });
    failedStartup.push(() => historyImports.close());
    // Archive reads (28.88): pages run here, the list and offsets rebuilds in the same worker.
    const historyArchive = new HistoryArchive({
      profilesDir: paths.profilesDir,
      workers: historyWorkers,
      removeStale: (profile) => historyImports.service.removeStale(profile),
      // The continue preflight never opens the manifest while an import runs (M16b).
      importBusy: (profile) => historyImports.busy(profile),
      // The list shows only continued records whose chat project still exists (M16c).
      continuedProjects: continuedProjectsOf(projects),
    });
    // Continue operations (M16c, on the wire in 28.96). Nothing starts here: a
    // continue's work and its event timer run only once one is started.
    historyContinues = new HistoryContinues({
      profilesDir: paths.profilesDir,
      workers: historyWorkers,
      imports: historyImports,
      archive: historyArchive,
      chatProjects: { paths, profiles, projects, repos, accounts, adapters, catalogue },
      seedFor: continueSeedSource({ accounts, adapters }),
      launch: service,
      sessionRows: sessions,
      storage,
      emit: (event) => gateway.historyEvent(event),
    });
    const continues = historyContinues;
    failedStartup.push(() => continues.close());
    // The search index (M8b). Nothing starts here either: a demand opens a
    // window, and its work, thread and timer end two minutes after the last.
    // The index's source rules and catalogue, shared with link resolves and conversation pages (M9b).
    const historyCatalogue = {
      conversations,
      accounts,
      hasTranscript: (agent: string) => CHAT_TRANSCRIPT_AGENTS.includes(agent),
      home: paths.home,
      daemonCwd: process.cwd(),
      profilesDir: paths.profilesDir,
      platform,
    };
    const historyIndex = new HistoryIndexService({
      profilesDir: paths.profilesDir,
      workers: historyWorkers,
      catalogue: historyCatalogue,
      recent: (profile, since, limit) => sessions.recentConversations(profile, since, limit),
      profileExists: (id) => {
        try {
          profiles.get(id);
          return true;
        } catch {
          return false;
        }
      },
      draining: () => admission.draining(),
      // Coverage to every local and SSH status subscriber (M9a), throttled by the service.
      onCoverage: (profile, coverage) =>
        gateway.historyEvent({
          t: 'history-index',
          profile_id: profile,
          coverage: eventCoverage(coverage),
        }),
    });
    failedStartup.push(() => historyIndex.close());
    // Past-chat search (28.89): admission here, every index read in the worker.
    // Link resolves and conversation pages (28.90) share its lifecycle.
    const historySearch = new HistorySearch({
      profilesDir: paths.profilesDir,
      workers: historyWorkers,
      index: historyIndex,
      sessions,
      links: {
        resolver: new HistoryResolver({
          profilesDir: paths.profilesDir,
          workers: historyWorkers,
          index: historyIndex,
          conversations,
          rules: historyCatalogue,
          sessions,
          archive: historyArchive,
        }),
        conversations,
        catalogue: historyCatalogue,
        transcripts,
        archive: historyArchive,
      },
      // The conversation a grant's runtime holds now (M12b): its agent's
      // search leaves it out. A huddle holds no grant.
      agentConversation: (runtime) => {
        const binding = runtimes.get(runtime);
        if (!binding || binding.role === 'huddle') return null;
        if (binding.conversation_id !== null) return binding.conversation_id;
        try {
          return sessions.get(binding.active_session_id).conversation_id ?? null;
        } catch {
          return null;
        }
      },
    });
    failedStartup.push(() => historySearch.close());
    // Project memory (28.97, M18a): made again for each request, nothing kept.
    const projectMemory = new ProjectMemory({
      paths,
      projects,
      repos,
      accounts,
      adapters,
      sharedConfig,
      activity: { sessions, runtimes },
      share,
      loginRunning: (id) => ptys.has(`login-${id}`, 'agent'),
    });
    const app = buildApp({
      version: opts.version ?? '0.0.0',
      authority,
      admission,
      api: {
        historyGrants,
        peerGrants,
        // The agent peer routes (X11) look tokens up in the same store.
        agentPeer: {
          grants: peerGrants,
          runtimes,
          reads: { sessions, accounts, profiles, links: peerLinks, adapters, asks: peerAsks },
          // Start and status (X12): managed creation through the session service.
          chats: {
            sessions,
            accounts,
            links: peerLinks,
            asks: peerAsks,
            // Set, stop and stop all (X14).
            control: peerControl,
            starts: new PeerStarts({
              sessions,
              accounts,
              profiles,
              links: peerLinks,
              events,
              adapters,
              paths,
              service,
              asks: peerAsks,
            }),
          },
          // Asks, waits and acknowledgement (X13).
          asks: { asks: peerAsks },
          // The owner's "Stop chats this chat started" (X14).
          owner: peerControl,
          // Relay and report (X15).
          relays: { relays: peerRelays },
          reports: { reports: peerReports },
          // Move and the owner's cancel (X16).
          moves: { moves: peerMoves },
        },
        historySkill,
        historyImports,
        historyArchive,
        historyContinues: continues,
        historyIndex,
        historySearch,
        storage,
        paths,
        profiles,
        accounts,
        repos,
        projects,
        profileStates,
        removals,
        scratchpad,
        layouts,
        sessions,
        catalogue,
        adapters,
        ptys,
        worktrees,
        service,
        share,
        sharedConfig,
        loginAnswers,
        logins: accountObservations,
        scanner,
        tracker,
        compilation,
        notebooks,
        latex,
        puddlang,
        huddles,
        huddleExecution,
        transcripts,
        onboarding,
        projectMemory,
        // Artifact chats (28.98, A3): checks, folder trust and the ordinary create.
        artifactChats: {
          paths,
          projects,
          profiles,
          repos,
          accounts,
          adapters,
          sessions,
          runtimes,
          worktrees,
          launch: service,
          ...(process.platform === 'win32'
            ? {
                throughCmd: (adapter: AgentAdapter) =>
                  startsThroughCmd(adapter.binary, process.env),
              }
            : {}),
        },
      },
      ws: { gateway, upgradeWebSocket },
    });

    const wss = new WebSocketServer({ noServer: true, perMessageDeflate: terminalCompression });
    // createAdaptorServer builds the server WITHOUT listening, so we own the bind
    // and can fall back off a busy port (listenWithFallback) instead of crashing.
    const server: ServerType = createAdaptorServer({
      fetch: app.fetch,
      websocket: { server: wss },
      serverOptions: opts.http ?? {},
    });
    // An export upload may arrive for longer than Node's five-minute default
    // (28.87). headersTimeout still bounds the headers, and a refused request
    // cannot hold its connection by trickling a body (X2 review).
    if ('requestTimeout' in server) {
      server.requestTimeout = 0;
      closeRefusedBodies(server, opts.refusedBodyTimers);
    }
    failedStartup.push(() => {
      wss.close();
      server.close();
      if ('closeAllConnections' in server) server.closeAllConnections();
    });
    const port = await listenWithFallback(server, opts.port ?? config.port, '127.0.0.1');
    // Record where we actually bound so clients (and a returning `puddle launch`)
    // can find us even when the preferred port was taken.
    controlInfo = {
      port,
      version: { version: opts.version ?? '0.0.0', protocol: PROTOCOL_VERSION },
    };
    writeRuntime(paths, { port, pid: process.pid });
    // Agent spawns from here on carry the /agent-signal env pair (SPEC §4).
    service.setSignalPort(port);
    historyGrants.listening(port);
    peerGrants.listening(port);
    const ownerSettled = (id: string) =>
      runtimeReconciler.settled(id) &&
      (!!runtimeConnections.get(id) ||
        !['prepared', 'running'].includes(runtimes.get(id)?.state ?? ''));
    // The usage limit alert waits while automatic continue decides that limit,
    // and then says what happened (SPEC §5, "Auto-continue").
    const limitAlerts = new LimitAlerts({
      store: autoContinueStore,
      sessions,
      accounts,
      profiles,
      watching: (id) => service.switchWatched(id),
      // A decision may release a held alert a switch's stop cleared.
      wake: () => runtimeNotifications.wake(),
    });
    const runtimeNotifications = new RuntimeNotifications({
      store: runtimeReconciler.attention,
      runtimes,
      sessions,
      accounts,
      reconciler: runtimeReconciler,
      ready: ownerSettled,
      content: (session, row) =>
        notificationContent(
          session,
          row.attention.reason,
          { ptys, adapters, accounts },
          runtimeTerminals.notificationOutput(session.id, row.attention.id),
        ),
      emit: (event) => service.emit('agent-notification', event),
      limitAlerts,
      // A peer ask's ended turn raises no idle notification, and every other
      // notification of a chat another chat started names it (X17).
      peer: new PeerAttention({
        links: peerLinks,
        asks: peerAsks.store,
        turns: new RuntimeObservationStore(db),
        sessions,
        pendingPrompt: (id) => (runtimeReconciler.prompts.pending(id) ?? null) !== null,
      }),
    });
    failedStartup.push(() => runtimeNotifications.close());
    // Auto-continue (SPEC §5): moves a session at its usage limit to another account
    // of the profile, only while the profile's autoContinue setting is on.
    const continueTargets: ContinueTargetDeps = {
      accounts,
      adapters,
      profiles,
      limits: runtimeReconciler.limits,
      paths,
      folderTrust: (source, target, folder) =>
        folderTrustOutlook(
          { paths, sessions, runtimes },
          adapters.get(source.agent_type),
          source,
          target,
          folder,
        ),
    };
    const autoContinue = new AutoContinue({
      // Its passes start after the boot pass below, in one order (K26.1).
      deferStart: true,
      // A limit an owner kept through a signal shutdown waits for the reboot (K26.18).
      signalShutdown: (runtimeId) =>
        signalShutdownThisBoot(runtimeDirectory(paths.home, runtimeId), hostBootId),
      hostBootId,
      store: autoContinueStore,
      sessions,
      accounts,
      profiles,
      reconciler: runtimeReconciler,
      ready: ownerSettled,
      selectTarget: (accountId, options) =>
        selectContinueTarget(continueTargets, accountId, options),
      // A limit refused only for capacity is decided again at the reset (K13).
      resetTime: resetTimeReader({ accounts, adapters }),
      sourceCapacity: (accountId, scope, freshAfter) =>
        sourceContinueCapacity(continueTargets, accountId, { ...scope, freshAfter }),
      continueSession: (id, authorised, options) =>
        service.continueOnSource(id, authorised, options),
      activity: ownerActivity,
      // A turn added outside Puddle withdraws a second decision (K13 review).
      // Only a prompt or turn counts: an agent a restart stopped may write
      // other records on its way out (K26.23).
      conversationActivity: transcriptActivity(transcripts, { turns: true }),
      preflight: (id) => service.migrationPreflight(id, () => true),
      migrate: (id, target, authorised, options) =>
        service.migrate(id, target, authorised, options),
      notice: (event) => service.emit('notice', event),
      explain: (row, detail, limitModel) => limitAlerts.explain(row, detail, limitModel),
      // The model a limit was for, from its transcript error (K19): read once per limit.
      limitModel: transcriptLimitModel(transcripts),
      // Windows: what the agent's resume launch would refuse, so automatic
      // continue never stops a session it then cannot start on the target.
      ...(process.platform === 'win32'
        ? {
            continueRefusal: (prompt: string, accountId: number) =>
              agentContinueRefusal(
                prompt,
                adapters.get(accounts.get(accountId).agent_type),
                process.env,
              ),
          }
        : {}),
    });
    failedStartup.push(() => autoContinue.close());
    // The owner's use and the setting turned off withdraw stored second
    // decisions, and the chat is told the retry it was promised will not
    // happen (K13 review). Set in the same turn the server began listening
    // in, so before any request is handled.
    ownerActivity.onWithdrawn = (id, cancelled, reason) =>
      autoContinue.withdrawn(id, cancelled, reason);
    profiles.onAutoContinueOff = (id) => {
      try {
        autoContinue.turnedOff(id);
      } catch (error) {
        // The second decision reads the setting again before it acts.
        console.warn(
          `auto-continue: cancel failed (${error instanceof Error ? error.name : 'unknown'})`,
        );
      }
    };
    const runtimeServiceCleanup = new RuntimeServiceCleanup({
      home: paths.home,
      store: new RuntimeServiceCleanupStore(db),
      reconciler: runtimeReconciler,
    });
    failedStartup.push(() => runtimeServiceCleanup.close());

    // Auto-resume is ON by default (SPEC §4; flipped 2026-08-09) — a daemon
    // restart brings interrupted sessions straight back; any that fail surface
    // in the UI for one-click resume. Runs AFTER the bind on purpose, so
    // auto-resumed agents get the signal env too.
    for (const event of bootSwitches) service.emit('session-switched', event);
    bootSwitches.length = 0;
    for (const fork of bootForks) attachFork(fork);
    bootForks.length = 0;
    await runBootPass({
      runtimes,
      service,
      hostBootId,
      autoResume: config.autoResume,
      interrupted: reconciled.interrupted,
      autoResumeIds: () => runtimeReconciler.autoResumeIds(),
      // Switches a restart cut off continue once or are cleared, and their
      // claims are settled, before anything else launches (K26.6, K26.7).
      settleSwitches: () =>
        settleSwitches({
          sessions,
          runtimes,
          events,
          claims: autoContinueStore,
          service,
          autoResume: config.autoResume,
          hostBootId,
          launchBootId: (id) => launchBootId(runtimeDirectory(paths.home, id)),
          // Only a new prompt or turn since the record counts: a stopping agent may
          // write other records on its way out (K26.23).
          conversationActivity: transcriptActivity(transcripts, { turns: true }),
          notice: (session, detail) =>
            service.emit('notice', {
              level: 'warning',
              title: 'Switch not continued',
              detail,
              session,
            } satisfies NoticeEvent),
        }),
      // Due second decisions and limits a reboot left act before any boot resume,
      // and a chat still waiting for its reset is held (K26.9, K26.10), with
      // automatic resume on or off (K26.14).
      decide: () => autoContinue.decideAtBoot(),
      held: (id) => autoContinueStore.redecisions.hasPending(id),
      started: () => autoContinue.start(),
    });

    // This is separate from agent auto-resume: each huddle run needs its own explicit opt-in.
    if (runtimeLauncher)
      await recoverHuddlesAtStartup({
        home: paths.home,
        runtimes,
        sessions,
        projects,
        launcher: runtimeLauncher,
        storage,
        failed: (id, error) =>
          console.warn(
            `huddle auto-start ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
      });

    const huddleCrashRecovery = runtimeLauncher
      ? new HuddleCrashRecovery({
          home: paths.home,
          runtimes,
          sessions,
          projects,
          reconciler: runtimeReconciler,
          launcher: runtimeLauncher,
          storage,
          failed: (id, error) =>
            console.warn(
              `huddle crash recovery ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
            ),
        })
      : undefined;
    huddleCrashRecovery?.start();
    if (huddleCrashRecovery) failedStartup.push(() => huddleCrashRecovery.close());

    // Register the tier-2 proxy's raw WebSocket upgrade listener AFTER serve() so
    // it becomes the SECOND 'upgrade' listener — see attachProxyUpgrade for why
    // that ordering is load-bearing. /ws stays with @hono/node-server's own listener.
    const detachProxy = attachProxyUpgrade(server as import('node:http').Server, {
      sessions,
      scanner,
      authority,
      tracker,
    });

    const retention = new LogRetention(() => {
      const current = readConfig(paths);
      return {
        logsDir: paths.logsDir,
        retentionDays: current.logRetentionDays,
        // The live LogStore keeps its boot-time replay window until restart.
        replayBytes: Math.max(config.replayBytes, current.replayBytes),
        isBusy: (stream, term) => ptys.has(stream, term) || logs.isOpen(stream, term),
      };
    });
    retention.start();
    failedStartup.push(() => retention.dispose());

    announceHostUpdates = () => gateway.hostUpdatesChanged();
    const shutdownSession = (id: string) => {
      try {
        return service.get(id);
      } catch {
        return null;
      }
    };
    hostShutdown = new HostShutdown({
      reviewer: new HostShutdownReviewer({
        runtimes,
        controls: runtimeControls,
        session: shutdownSession,
        work: () => ({
          kernels: notebooks.interruptionInventory().length,
          programmes: puddlang.interruptionInventory().length,
          compilations: compilation.interruptionInventory().length,
          terminals: ptys.interruptionInventory().length,
        }),
        ...hostShutdownFacts(paths.home),
      }),
      runtimes,
      controls: runtimeControls,
      session: shutdownSession,
      spawned: (id) => runtimes.huddleSpawnedSessions(id),
      killed: (id) => events.record(id, 'killed'),
      fence: () => runtimeLauncher?.fence() ?? null,
      notify: {
        stopping: (id) => gateway.hostStopping(id),
        cancelled: (id) => gateway.hostStoppingCancelled(id),
      },
      // Sessions stay stopped after a shut down: no second decision continues one (K26.16).
      // A switch in flight keeps only its message, for the owner's Resume (K26.11).
      sessionsStopped: () => {
        sessions.keepSwitchMessages();
        autoContinue.shutDown();
      },
      ...(opts.exit
        ? {
            exit: {
              permitted: () =>
                detachedDaemonExitPermitted(paths.home, process.pid, process.getuid?.() ?? -1),
              request: opts.exit,
            },
          }
        : {}),
    });
    const shutdownAttempts = hostShutdown;
    failedStartup.push(() => shutdownAttempts.close());
    const releaseChecks = new HostReleaseChecks({ home: paths.home, changed: announceHostUpdates });
    failedStartup.push(() => releaseChecks.close());
    const pauseParticipants = {
      historyContinues: continues,
      history: historyImports,
      historySearch,
      historyIndex,
      upkeep,
      retention,
      programmes: puddlang,
      huddles: huddleDispatcher,
      huddleSessions: huddleSessionDispatcher,
      huddleCompletions: huddleCompletionDispatcher,
      huddleReadouts: huddleOfflineReadouts,
      huddleRecovery: huddleCrashRecovery,
      compilation,
      catalogue,
      markers: onboarding,
      launcher: runtimeLauncher,
      sessions: service,
      controls: runtimeControls,
      notebooks,
      notifications: runtimeNotifications,
      autoContinue,
      cleanup: runtimeServiceCleanup,
      connections: runtimeConnections,
      reconciler: runtimeReconciler,
      historyGrants,
      peerGrants,
      refreshAccounts: () => accountObservations.refresh(),
    };
    updateCoordinator = new HostUpdateCoordinator({
      home: paths.home,
      operations: new HostUpdateOperations(paths.home),
      catalogue: () =>
        hostUpdateCatalogue({
          home: paths.home,
          version: opts.version ?? '0.0.0',
          runtimes,
          connections: runtimeConnections,
          releases: releaseChecks,
        }),
      inspection: updateInspection,
      pauseDaemon: daemonUpdatePause({
        ...pauseParticipants,
        clients: [stoppingLongWork(admission), terminalIO],
      }),
      observeAdoption: (operation, nonce) => updateAdoption.review(operation, nonce),
      inspectAdoption: (operation) => updateAdoption.review(operation),
      continueRecovery: async (operation, authorised) => {
        await startUpdateRecoveryWorker(paths.home, operation, {
          authorised,
          releasePath: dirname(dirname(fileURLToPath(import.meta.url))),
        });
      },
      installedRuntime: () => {
        try {
          return resolveInstalledRuntimeRelease(paths.home).protocol;
        } catch {
          return null;
        }
      },
      dispatch: async (operation, kind, authorised, daemon) => {
        await startUpdateWorker(paths.home, operation, {
          kind,
          authorised,
          daemon,
          releasePath: dirname(dirname(fileURLToPath(import.meta.url))),
        });
      },
    });
    failedStartup.push(() => updateCoordinator?.close());
    remoteUpdates = new RemoteHostUpdates({
      version: opts.version ?? '0.0.0',
      execute: executeHostUpdate,
      stage: (repository, target, authorised) =>
        stageRemoteHostUpdate(
          paths.home,
          dirname(dirname(fileURLToPath(import.meta.url))),
          repository,
          target,
          authorised,
        ),
    });
    // This task pauses upkeep, so it must own its schedule outside that admission.
    // Windows holds release collection (stage 4 plan, S4-11): it has no
    // reference-aware retirement under its file locks yet, so every release
    // tree is retained.
    if (platform === 'win32') logHeldReleaseCollection(paths.home);
    else
      releaseCollection = new ReleaseCollectionMaintenance({
        home: paths.home,
        runtimes,
        // Existing terminal I/O and history imports cannot create or change a
        // release reference.
        pause: releaseCollectionPause({ ...pauseParticipants, clients: [admission] }),
        controller: () => runtimeConnections.controllerIdentity(),
        reclaimResults: () => runtimeReconciler.observations.reclaimResults(),
        retireRuntimeResults: (id) => runtimeReconciler.retireResultReservations(id),
        runtimeLogs: new RuntimeLogRetention({
          home: paths.home,
          runtimes,
          retentionDays: () => readConfig(paths).logRetentionDays,
        }),
      });
    failedStartup.push(() => releaseCollection?.close());
    huddleDispatcher.start();
    huddleSessionDispatcher.start();
    huddleCompletionDispatcher.start();

    let stopping: Promise<void> | null = null;
    let shutdownUpdate: string | undefined;
    const running: RunningDaemon = {
      port,
      authority,
      paths,
      service,
      updateInspection,
      admission,
      stop(update) {
        let updateKey =
          update && `${update.operation_id}:${update.dispatch_id}:${update.preflight}`;
        if (stopping) {
          if (update && updateKey !== shutdownUpdate)
            return Promise.reject(new Error('Daemon is already stopping for another reason'));
          return stopping;
        }
        let checkpoint: HostUpdateCheckpointWriter | undefined;
        try {
          update ??=
            pendingDaemonUpdateShutdown(paths.home, runtimeConnections.controllerIdentity()) ??
            undefined;
          updateKey = update && `${update.operation_id}:${update.dispatch_id}:${update.preflight}`;
          if (update)
            checkpoint = new HostUpdateCheckpointWriter(
              { home: paths.home, db, runtimes, version: opts.version ?? '0.0.0' },
              update,
            );
        } catch (error) {
          return Promise.reject(error);
        }
        shutdownUpdate = updateKey;
        // Close admission synchronously, before any asynchronous cleanup yields.
        admission.close();
        terminalIO.close();
        // Ends uploads at once and imports inside the chat being written,
        // removes their staging and ends every history worker thread (28.87).
        // Started here, awaited only before admission drains: closing history
        // does file and thread work, and nothing may run ahead of the launcher's
        // close below, or a launch in flight slips past its fence.
        // The index's windows end first, in the same step: their running
        // slices are cancelled before the imports' close drains the threads.
        // Searches close beside them: those not started answer at once, and
        // the running ones are cancelled at their next check.
        // A continue closes first: its build is cancelled and its folder
        // removed within 8 s, and one inside its session start ends once the
        // launcher has closed (M16c).
        const continuesClosed = continues.close().catch(() => undefined);
        const searchClosed = historySearch.close().catch(() => undefined);
        const indexClosed = historyIndex.close().catch(() => undefined);
        const historyClosed = historyImports.close().catch(() => undefined);
        // Every search token dies here at once; route files stay for the next daemon.
        const grantsClosed = historyGrants.close().catch(() => undefined);
        // Every peer token dies with them; route files stay for the next daemon.
        const peersClosed = peerGrants.close().catch(() => undefined);
        // Open asks stop being driven without a cancel: their rows stay (X26).
        const asksClosed = peerAsks.close().catch(() => undefined);
        // Sets and stops in flight finish, and no new one is admitted (X14).
        const controlClosed = peerControl.close().catch(() => undefined);
        // A move in flight finishes; no new one runs (X16).
        const movesClosed = peerMoves.close().catch(() => undefined);
        upkeep.beginShutdown();
        // Ends a Shut down loop's authority; its owner in hand settles with the controls below.
        const shutdownClosed = shutdownAttempts.close();
        accountObservations.close();
        autoContinue.close();
        ownerActivity.close();
        clearInterval(fetchTimer);
        updateCoordinator?.close();
        releaseChecks.close();
        const collectionClosed = releaseCollection?.close();
        // A request already preparing a launch must not create another child
        // after cleanup has taken its inventory of daemon-owned terminals.
        ptys.beginShutdown();
        service.beginShutdown();
        const huddlesClosed = Promise.all([
          huddleDispatcher.close(),
          huddleSessionDispatcher.close(),
          huddleCompletionDispatcher.close(),
          huddleOfflineReadouts.close(),
          huddleCrashRecovery?.close(),
        ]);
        stopping = (async () => {
          await huddlesClosed;
          await collectionClosed;
          await runtimeLauncher?.close();
          runtimeNotifications.close();
          await runtimeServiceCleanup.close();
          await retention.dispose();
          storage.dispose();
          await puddlang.dispose();
          stopPush();
          controlInfo = null;
          authority.dispose();
          // Windows: the control pipe is the home's single-instance lock, so it
          // closes only once SQLite has (below). A successor never opens the
          // database beside this daemon, and meanwhile every request is
          // answered `unavailable`. POSIX keeps its order.
          if (platform !== 'win32') await closeControl();
          await catalogue.dispose();
          stopTranscriptContinuity();
          transcriptFollowers.dispose();
          // POSIX disposes of both here. Windows begins their stops here and
          // waits for them, within one bound, alongside the PTYs' teardown.
          const executionsSettled = await beginExecutionStops({
            compilation: () => compilation.dispose(),
            notebooks: () => notebooks.dispose(),
          });
          onboarding.dispose();
          await runtimeControls.close();
          await shutdownClosed;
          await runtimeReconciler.close();
          await grantsClosed;
          await peersClosed;
          await asksClosed;
          await controlClosed;
          await movesClosed;
          // Disposing execution managers settles their outstanding HTTP calls.
          // Finish admitted handlers before closing terminal state or SQLite;
          // closing a socket alone does not cancel its asynchronous handler.
          // An upload holds admission, so history has ended before it drains.
          await continuesClosed;
          await historyClosed;
          await searchClosed;
          await indexClosed;
          await Promise.all([admission.drain(), terminalIO.drain()]);
          await service.drainObservations();
          await upkeep.close();
          ptys.killAll();
          const deadline = Date.now() + 3000;
          while (ptys.liveCount() > 0) {
            if (Date.now() > deadline) {
              ptys.killAll(undefined, 'SIGKILL');
              await new Promise((r) => setTimeout(r, 200));
              break;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          // Windows: what the consoles still held is ended, and the compile
          // and kernel stops have been carried out (both at once on POSIX).
          await Promise.all([ptys.settleTeardowns(5000), executionsSettled()]);
          await ptys.closeTerminalStates();
          logs.closeAll();
          // Proxied WebSocket sockets (client + outbound upstream) are not covered
          // by closeAllConnections and would hold the process open — detach the
          // listener and tear the pairs down before closing the server.
          detachProxy();
          tracker.destroyAll();
          await new Promise<void>((resolve) => {
            wss.close();
            server.close(() => resolve());
            // Idle keep-alive and WS sockets would hold close() open forever.
            if ('closeAllConnections' in server) {
              (server as import('node:http').Server).closeAllConnections();
            }
          });
          // After the socket is closed, not before: the file's presence means "up",
          // so a reader mid-shutdown probes a dead port (→ restart), never a live
          // one it then mis-trusts.
          clearRuntime(paths);
          // Release control only after application writers and servers have
          // stopped. External owners, PTYs and journals survive this detach.
          // A failed discovery drain can still have callbacks using SQLite.
          // Retain both the controller claim and database until process exit;
          // a timeout is not proof that those callbacks have stopped.
          await runtimeConnections.close(
            checkpoint && ((controller) => checkpoint.commit(controller)),
          );
          db.close();
          if (platform === 'win32') await closeControl();
        })();
        return stopping;
      },
    };
    stopDaemon = () => running.stop();
    if (shutdownRequested) requestShutdown!();
    return running;
  } catch (err) {
    admission.close();
    terminalIO.close();
    upkeep.beginShutdown();
    controlInfo = null;
    authority.dispose();
    for (const cleanup of failedStartup.reverse()) {
      try {
        await cleanup();
      } catch {
        cleanupFailed = true;
        /* Preserve the startup failure. */
      }
    }
    throw err;
  }
}

/**
 * Bind `server` to `preferredPort`, falling back to an OS-assigned free port if
 * it is already in use — the bind IS the selection, so there is no check-then-
 * bind race. Only EADDRINUSE falls back: EACCES (a misconfigured privileged
 * port) and every other error propagate, since those are configuration faults,
 * not contention. A `preferredPort` of 0 already means "any free port".
 */
function listenWithFallback(
  server: ServerType,
  preferredPort: number,
  hostname: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let triedFallback = false;
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && !triedFallback && preferredPort !== 0) {
        triedFallback = true;
        console.warn(`port ${preferredPort} is in use — binding a free port instead`);
        server.listen(0, hostname); // retry; onError stays attached for a second failure
        return;
      }
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      resolve(typeof addr === 'object' && addr !== null ? addr.port : preferredPort);
    };
    server.on('error', onError);
    server.once('listening', onListening);
    server.listen(preferredPort, hostname);
  });
}

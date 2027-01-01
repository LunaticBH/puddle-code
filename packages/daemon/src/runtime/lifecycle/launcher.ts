import {
  HuddleContainmentRetirementRequired,
  retireEmptyDarwinContainment,
} from '../huddle/recovery/containment/darwin.js';
import type { SessionLaunchCaller } from '../../sessions/creation/caller.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  RUNTIME_LIMITS,
  RUNTIME_PROTOCOL_VERSION,
  runtimeLaunchSchema,
  runtimeStateSchema,
  type RuntimeCommand,
  type RuntimeIdentity,
  type RuntimeLaunch,
  type RuntimeProviderLaunch,
  type RuntimeSupervisor,
  type RuntimeTheme,
} from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import type { CompilationCommandRunner } from '../../compilation/process.js';
import type { RuntimeBinding, RuntimeStore } from '../../db/stores/runtimes.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import type { ProjectStore } from '../../db/stores/projects.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import { ApiError } from '../../http/errors.js';
import { HostAdmission } from '../../host/lifecycle/admission.js';
import { acquireHostClaim } from '../../security/claims.js';
import type { RuntimeConnections } from '../transport/connections.js';
import type { RuntimeReconciler } from '../controller/reconcile.js';
import { runtimeDirectory, readRuntimeJson } from '../ownership/storage.js';
import { providerCommandArgs } from './command-flags.js';
import { startRuntimeService } from './supervisor.js';
import { resolveInstalledRuntimeRelease } from './release.js';
import {
  releaseAccountEnv,
  releaseListsProvider,
  releaseFreshRefs,
  releaseLaunchOptions,
  runtimePromptAnswerKeepsTurn,
  selectedReleaseAccountEnv,
  selectedReleaseListsProvider,
  selectedReleaseFreshRefs,
  selectedReleaseLaunchOptions,
} from './agent-capabilities.js';
import { pinRuntimeShellHooks } from '../execution/shell-hooks.js';
import type { ShellHooks } from '../../pty/shell-hooks.js';
import type { ProgrammeOperation } from '../../puddlang/runtime-turn-store.js';
import { selectRuntimeSupervisor } from './lifetime.js';
import { runtimeReadyWaitMs, type WindowsSupervisorClient } from './windows.js';
import { admitRuntimeLaunchMemory } from '../resources/host/bootstrap.js';
import { acquireHuddleRecoverySource } from '../huddle/recovery/source.js';
import { resolveHuddleRuntimeRelease } from '../huddle/control/release.js';
import { launchHuddleOwner, type HuddleLaunchOptions } from '../huddle/lifecycle/launch.js';

interface LaunchOptions {
  provider?: RuntimeProviderLaunch;
  codeRunDirectory?: string;
  programme?: ProgrammeOperation;
  creation?: SessionLaunchCaller;
  /** Rechecked after admission with the exact prepared intent, before dispatch. */
  beforeLaunch?: (release: RuntimeSelectedRelease, prepared?: RuntimeIdentity) => void;
  /**
   * Runs once after every check here that can refuse the launch, inside the
   * transaction that records its durable intent (`launch.json` and the
   * prepared binding). What it consumes commits with that binding or not at
   * all, and is gone whatever happens to the launch after it (K26.25).
   */
  beforeIntent?: () => void;
  /**
   * K22: the placement's stored ref this launch's new `initial_ref` replaces,
   * for a conversation that could neither resume nor start again under its
   * own id. The caller writes the new ref in `beforeIntent`. The selected
   * release must declare `freshRefs: 1`.
   */
  replacesRef?: string;
  /**
   * K22 review: the agent takes inherited variables out (its adapter's
   * `unsetEnv`), which the owner does. The selected release must declare
   * `accountEnv: 1`, or the agent would run with the environment an older
   * owner gave it.
   */
  accountEnv?: boolean;
  /**
   * K23: the provider id the pinned release must list in its agent metadata,
   * for an agent added after releases began to list them. An older owner has
   * no such adapter and would fail after the launch intent was written.
   */
  listedProvider?: string;
  /**
   * Peer agents X10, rule 9: who asked for this launch or resume, recorded
   * beside the prepared binding (never in `launch.json`). Absent keeps the
   * placement's previous origin.
   */
  origin?: 'remote' | 'local';
  /**
   * How many leading `provider.command_args` are the built-in Codex default,
   * which only a runtime that takes command flags receives (upstream merge 2.4).
   */
  builtinCommandArgs?: number;
}

/**
 * Whether a launch names the conversation its placement holds: its resume or
 * initial ref is the stored ref, or (K22) a new initial ref replaces exactly
 * the stored ref. A resume never replaces one.
 */
export function launchMatchesPlacement(
  provider: Pick<RuntimeProviderLaunch, 'resume_ref' | 'initial_ref'> | undefined,
  stored: string | null,
  replacesRef?: string,
): boolean {
  if ((provider?.resume_ref ?? provider?.initial_ref ?? null) === stored) return true;
  return (
    replacesRef !== undefined &&
    provider?.resume_ref === undefined &&
    provider?.initial_ref !== undefined &&
    stored === replacesRef
  );
}

const freshRefsUnsupported = () =>
  ApiError.conflict(
    'conversation_restart_unsupported',
    'Update the runtime to start this session in a new conversation',
  );

const accountEnvUnsupported = () =>
  ApiError.conflict(
    'account_env_unsupported',
    "Update the runtime to launch this agent with its account's own environment",
  );

const launchOptionsUnsupported = () =>
  ApiError.conflict('launch_options_unsupported', 'Update the runtime to choose a model or effort');

const providerUnlisted = () =>
  ApiError.conflict('agent_runtime_unsupported', 'Update the runtime to launch this agent');

export type RuntimeSelectedRelease = ReturnType<typeof resolveInstalledRuntimeRelease>;

/**
 * Shut down's launch fence. It has no timer: it holds until its attempt lifts it,
 * and `drain` settles only the launches that were already admitted when it rose.
 */
export interface RuntimeLaunchFence {
  drain(): Promise<void>;
  lift(): void;
}

const shuttingDown = () =>
  ApiError.conflict(
    'host_shutting_down',
    'Puddle is shutting down on this host. Nothing was launched.',
  );
export type RuntimeLaunchGuard = NonNullable<LaunchOptions['beforeLaunch']>;

/** Production uses the installed selector and discovers the host's service manager. */
export type RuntimeLaunchConfiguration = {
  /** Explicit supervisor override for isolated fixtures. */
  kind?: RuntimeSupervisor['kind'];
  /** Supervisor command runner; isolated integration tests supply a fake supervisor. */
  run?: CompilationCommandRunner;
  /** The host platform; process.platform by default. */
  platform?: NodeJS.Platform;
  /** Windows: the resident supervisor's pipe client; isolated tests supply one. */
  supervisor?: WindowsSupervisorClient;
  /** Kind `detached`: replaces the WMI dispatch; only isolated fixtures supply one. */
  dispatchDetached?: (
    home: string,
    record: RuntimeSupervisor,
    environment?: NodeJS.ProcessEnv,
  ) => Promise<void>;
} & (
  | {
      /** Read the independent runtime selector for every new launch. */
      installed: true;
    }
  | {
      nodePath: string;
      entryPath: string;
      releasePath: string;
      build: string;
    }
);

interface Dependencies {
  home: string;
  environment: Record<string, string>;
  runtimes: RuntimeStore;
  sessions: SessionStore;
  projects: ProjectStore;
  profiles: ProfileStore;
  connections: RuntimeConnections;
  reconciler: RuntimeReconciler;
  theme?: () => RuntimeTheme | null;
}

/** Persist one launch intent, dispatch once, then observe authenticated adoption. */
export class RuntimeLauncher {
  private closed = false;
  private readonly admission = new HostAdmission();
  private readonly pending = new Set<Promise<void>>();
  private readonly fences = new Set<object>();
  constructor(
    private readonly deps: Dependencies,
    private readonly configuration: RuntimeLaunchConfiguration,
  ) {}

  selectedRelease(): RuntimeSelectedRelease {
    if ('installed' in this.configuration) return resolveInstalledRuntimeRelease(this.deps.home);
    return {
      nodePath: realpathSync(this.configuration.nodePath),
      entryPath: realpathSync(this.configuration.entryPath),
      releasePath: realpathSync(this.configuration.releasePath),
      build: this.configuration.build,
      protocol: RUNTIME_PROTOCOL_VERSION,
    };
  }

  /**
   * Whether the next launch passes a stored model and effort to `agent` (chat
   * mode C28, per agent since peer agents X3). Fixture configurations run this
   * build's own owner, which does for every adapter with a catalogue.
   */
  launchOptionsSupported(agent: string): boolean {
    if ('installed' in this.configuration)
      return selectedReleaseLaunchOptions(this.deps.home, agent);
    return true;
  }

  /**
   * Whether the live owner of `binding` keeps an exact ask open across the
   * owner's approval through `answer-prompt` (peer agents X29). An installed
   * owner is read from the release it pinned, failing closed, so an older
   * owner's answer counts as human input. Fixture configurations run this
   * build's own owner, which keeps it.
   */
  promptAnswerKeepsTurn(
    binding: Pick<RuntimeBinding, 'release_path' | 'build' | 'protocol_major' | 'protocol_minor'>,
  ): boolean {
    if ('installed' in this.configuration) return runtimePromptAnswerKeepsTurn(binding);
    return true;
  }

  /**
   * Whether the next launch may start a new conversation with a new id in
   * place of one that cannot resume (K22). Fixture configurations run this
   * build's own owner, which may.
   */
  freshRefsSupported(): boolean {
    if ('installed' in this.configuration) return selectedReleaseFreshRefs(this.deps.home);
    return true;
  }

  /**
   * Whether the next launch sets an agent's account environment and takes out
   * its adapter's `unsetEnv` (K22 review). Fixture configurations run this
   * build's own owner, which does.
   */
  accountEnvSupported(): boolean {
    if ('installed' in this.configuration) return selectedReleaseAccountEnv(this.deps.home);
    return true;
  }

  /**
   * Whether the selected release lists the agent `provider` (K23). Fixture
   * configurations run this build's own owner, which has every adapter.
   */
  providerListed(provider: string): boolean {
    if ('installed' in this.configuration)
      return selectedReleaseListsProvider(this.deps.home, provider);
    return true;
  }

  /**
   * No stage of the Windows port runs huddle owners yet: refuse a launch or a
   * recovery before anything is dispatched or connected to.
   */
  private refuseWindowsHuddle(): void {
    if ((this.configuration.platform ?? process.platform) === 'win32')
      throw ApiError.conflict(
        'huddle_runtime_unavailable',
        'Huddles are not available on Windows hosts yet',
      );
  }

  selectedHuddleRelease() {
    this.refuseWindowsHuddle();
    if (!('installed' in this.configuration))
      throw ApiError.conflict(
        'huddle_runtime_unavailable',
        'Huddles require an installed runtime with explicit huddle support',
      );
    return resolveHuddleRuntimeRelease(this.deps.home);
  }

  /** Refuse new launch intent until lifted. Launches already admitted are drained, not stopped. */
  fence(): RuntimeLaunchFence {
    const token = {};
    this.fences.add(token);
    const admitted = [...this.pending];
    return {
      drain: async () => {
        await Promise.allSettled(admitted);
      },
      lift: () => {
        this.fences.delete(token);
      },
    };
  }

  private assertUnfenced(): void {
    if (this.fences.size) throw shuttingDown();
  }

  async checkHuddleAvailable() {
    this.assertUnfenced();
    this.admission.assertOpen();
    this.refuseWindowsHuddle();
    const lifetime = await this.lifetime();
    const selected = this.selectedHuddleRelease();
    this.admission.assertOpen();
    return {
      selected,
      lifetime: lifetime.kind === 'detached' ? ('host_session' as const) : ('service' as const),
    };
  }

  recoverHuddle(
    sessionId: string,
    target: { runtimeId: string; incarnation: string },
    authorised: () => boolean,
    options: { autoStartOnly?: boolean; after?: 'owner-crash'; automatic?: boolean } = {},
  ): Promise<void> {
    return this.admit(async () => {
      this.refuseWindowsHuddle();
      const lifetime = await this.lifetime();
      const selected = this.selectedHuddleRelease();
      const { autoStartOnly = false, automatic = false } = options;
      const allowSameBoot = options.after === 'owner-crash';
      if (automatic && (!allowSameBoot || autoStartOnly || selected.huddle.automaticRecovery !== 1))
        throw ApiError.conflict(
          'huddle_recovery_unsupported',
          'Select a runtime with automatic huddle crash recovery support',
        );
      if (selected.huddle.recovery !== 1 || (autoStartOnly && selected.huddle.autoStart !== 1))
        throw ApiError.conflict(
          'huddle_recovery_unsupported',
          'Select a runtime with huddle reboot recovery support',
        );
      if (!authorised())
        throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
      const binding = this.deps.runtimes.get(target.runtimeId);
      if (
        !binding ||
        binding.incarnation !== target.incarnation ||
        binding.active_session_id !== sessionId
      )
        throw ApiError.conflict('huddle_recovery_changed', 'The recorded owner changed');
      if ((autoStartOnly || automatic) && this.deps.runtimes.stopRequested(binding.runtime_id))
        throw ApiError.conflict('huddle_stopping', 'Stop was requested for this huddle');
      const acquire = () =>
        acquireHuddleRecoverySource(
          this.deps.home,
          binding,
          lifetime.bootId,
          autoStartOnly,
          allowSameBoot && selected.huddle.crashRecovery === 1,
          automatic,
        );
      let recovery: ReturnType<typeof acquire>;
      try {
        recovery = acquire();
      } catch (error) {
        if (
          !(error instanceof HuddleContainmentRetirementRequired) ||
          selected.huddle.coalitionRecovery !== 1
        )
          throw error;
        await retireEmptyDarwinContainment(this.deps.home, error);
        if (!authorised())
          throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
        const current = this.deps.runtimes.get(binding.runtime_id);
        if (
          !current ||
          current.state !== binding.state ||
          current.incarnation !== binding.incarnation ||
          current.active_session_id !== binding.active_session_id ||
          this.deps.runtimes.stopRequested(binding.runtime_id)
        )
          throw ApiError.conflict(
            'huddle_recovery_changed',
            'Huddle recovery intent changed during service retirement',
          );
        recovery = acquire();
      }
      try {
        if (
          recovery.containment?.kind === 'darwin-resource-coalition' &&
          selected.huddle.coalitionRecovery !== 1
        )
          throw ApiError.conflict(
            'huddle_recovery_unsupported',
            'Select a runtime with macOS coalition recovery support',
          );
        await launchHuddleOwner(
          this.deps,
          sessionId,
          selected,
          lifetime,
          {
            snapshot: recovery.snapshot,
            recoverySource: recovery.source,
            recoveryContainment: recovery.containment,
            automaticCrashRecovery: automatic,
            hostId: recovery.source.scope.hostId,
            variables: recovery.activation.variables,
            bindings: recovery.activation.bindings,
            authorised,
          },
          () => this.closed,
          this.configuration.run,
        );
      } finally {
        recovery.release();
      }
    });
  }

  launchHuddle(sessionId: string, options: HuddleLaunchOptions): Promise<void> {
    return this.admit(async () => {
      this.refuseWindowsHuddle();
      const lifetime = await this.lifetime();
      const selected = this.selectedHuddleRelease();
      await launchHuddleOwner(
        this.deps,
        sessionId,
        selected,
        lifetime,
        options,
        () => this.closed,
        this.configuration.run,
      );
    });
  }

  private async supervisor(): Promise<RuntimeSupervisor['kind']> {
    if (this.configuration.kind !== undefined) return this.configuration.kind;
    try {
      return await selectRuntimeSupervisor(this.deps.home, this.configuration.run, {
        platform: this.configuration.platform,
        supervisor: this.configuration.supervisor,
      });
    } catch {
      throw new ApiError(
        503,
        'runtime_supervisor_unavailable',
        'This host has no available runtime lifetime. Check its service manager or installation.',
      );
    }
  }

  async checkAvailable(): Promise<void> {
    this.assertUnfenced();
    this.admission.assertOpen();
    await this.lifetime();
    this.selectedRelease();
    this.admission.assertOpen();
  }

  private async lifetime() {
    const kind = await this.supervisor();
    const bootId = await readHostBootIdentity();
    if (kind === 'detached' && bootId === null)
      throw new ApiError(
        503,
        'runtime_boot_unknown',
        'The host boot cannot be verified for a detached runtime.',
      );
    return { kind, bootId };
  }

  launch(
    sessionId: string,
    command: (hooks: ShellHooks) => RuntimeCommand,
    options: LaunchOptions = {},
  ): Promise<void> {
    return this.admit(() => this.start(sessionId, command, options));
  }

  private admit(action: () => Promise<void>): Promise<void> {
    if (this.fences.size) return Promise.reject(shuttingDown());
    if (this.closed)
      return Promise.reject(new ApiError(503, 'host_maintenance', 'Runtime launcher is closing'));
    if (this.pending.size >= RUNTIME_LIMITS.pendingRequests)
      return Promise.reject(ApiError.conflict('runtime_busy', 'Too many pending runtime launches'));
    let release: () => void;
    try {
      release = this.admission.enter();
    } catch (error) {
      return Promise.reject(error);
    }
    const pending = action().finally(release);
    this.pending.add(pending);
    void pending.finally(() => this.pending.delete(pending)).catch(() => {});
    return pending;
  }

  private async start(
    sessionId: string,
    command: (hooks: ShellHooks) => RuntimeCommand,
    {
      provider,
      codeRunDirectory,
      programme,
      creation,
      beforeLaunch,
      beforeIntent,
      replacesRef,
      accountEnv,
      listedProvider,
      origin,
      builtinCommandArgs,
    }: LaunchOptions,
  ): Promise<void> {
    // Establish lifetime support before recording any launch intent. An unavailable
    // manager must not leave a prepared owner or select the old in-process backend.
    const { kind, bootId } = await this.lifetime();
    if (this.closed) throw new ApiError(503, 'host_maintenance', 'Runtime launcher is closing');
    const session = this.deps.sessions.get(sessionId);
    if (this.deps.runtimes.ownerOf(sessionId))
      throw ApiError.conflict('runtime_owned', 'This placement already has an independent owner');
    const project = this.deps.projects.get(session.project_id);
    // Pin selectors before writing intent. Updating a default cannot change this launch.
    const selected = this.selectedRelease();
    // Runtime 1.4 takes command flags; an older one goes without the built-in default.
    provider = providerCommandArgs(provider, builtinCommandArgs ?? 0, selected);
    const config = { ...this.configuration, ...selected, environment: this.deps.environment };
    // The release pinned for this launch, not the one the caller checked.
    if (
      replacesRef !== undefined &&
      'installed' in this.configuration &&
      !releaseFreshRefs(selected)
    )
      throw freshRefsUnsupported();
    if (accountEnv === true && 'installed' in this.configuration && !releaseAccountEnv(selected))
      throw accountEnvUnsupported();
    if (
      listedProvider !== undefined &&
      'installed' in this.configuration &&
      !releaseListsProvider(selected, listedProvider)
    )
      throw providerUnlisted();
    // X3 review: a stored model or effort goes to this release's owner, which
    // would drop one for an agent it does not name without an error.
    if (
      provider !== undefined &&
      (provider.model !== undefined || provider.effort !== undefined) &&
      'installed' in this.configuration &&
      !releaseLaunchOptions(selected, provider.id)
    )
      throw launchOptionsUnsupported();
    beforeLaunch?.(selected);
    creation?.check();
    const identity = {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      profile_id: project.profile_id,
      project_id: project.id,
      session_id: sessionId,
      canonical_worktree_path: realpathSync(session.worktree_path),
    };
    const claim = acquireHostClaim(this.deps.home, `runtime-launch:${identity.runtime_id}`);
    let recorded = false;
    let dispatched = false;
    try {
      const directory = runtimeDirectory(this.deps.home, identity.runtime_id);
      const launch: RuntimeLaunch = runtimeLaunchSchema.parse({
        format: 1,
        identity,
        secret: randomBytes(32).toString('hex'),
        boot_id: bootId ?? undefined,
        lifetime: kind === 'detached' ? 'host_session' : 'service',
        main: command(pinRuntimeShellHooks(directory)),
        environment: this.deps.environment,
        shell_hooks: true,
        provider,
        theme: this.deps.theme?.() ?? undefined,
        capture_env: {
          enabled: this.deps.profiles.getSettings(project.profile_id).captureSessionEnv,
          values: this.deps.sessions.getEnv(sessionId),
        },
      });
      if (!launchMatchesPlacement(provider, session.agent_session_ref, replacesRef))
        throw new Error('Runtime launch conversation does not match its placement');
      const launchBytes = Buffer.byteLength(JSON.stringify(launch));
      if (launchBytes > RUNTIME_LIMITS.frameBytes)
        throw new Error('Runtime launch context exceeds its private record limit');
      this.deps.runtimes.prepare({
        // In the binding's own transaction, so what the caller consumes just
        // before the durable intent commits with it (account switching
        // K26.25, crash row S5). A launch record without a binding is removed
        // below, as before.
        intent: () => {
          beforeIntent?.();
          atomicPrivateJson(join(directory, 'launch.json'), launch);
        },
        identity,
        build: config.build,
        protocol: config.protocol,
        releasePath: config.releasePath,
        programme,
        creation,
        ...(origin === undefined ? {} : { origin }),
        ...(codeRunDirectory === undefined
          ? {}
          : { codeRunDirectory: realpathSync(codeRunDirectory) }),
      });
      recorded = true;
      try {
        // A launcher that closes during a contended wait refuses at once rather
        // than holding shutdown for the rest of the bound. A maintenance pause
        // does not: it drains admitted launches, and this one is admitted.
        await admitRuntimeLaunchMemory(this.deps.home, identity, launchBytes, {
          cancelled: () => this.closed,
        });
      } catch {
        if (this.closed) throw new ApiError(503, 'host_maintenance', 'Runtime launcher is closing');
        throw new ApiError(
          503,
          'runtime_memory_unavailable',
          'Host memory admission is unavailable for a new runtime. Existing runtimes continue running.',
        );
      }
      // Admission may have waited for another owner's ledger write: a launcher
      // closed meanwhile dispatches nothing, and the finally retires the intent.
      if (this.closed) throw new ApiError(503, 'host_maintenance', 'Runtime launcher is closing');
      if (creation) {
        // A caller's preparation guard can require an unbound intent. Once
        // prepare has bound it, use its exact bound-intent authority check.
        creation.checkDispatch(identity);
        if (beforeLaunch && JSON.stringify(this.selectedRelease()) !== JSON.stringify(selected))
          throw ApiError.conflict(
            'runtime_review_changed',
            'Runtime selection changed before dispatch',
          );
      } else beforeLaunch?.(this.selectedRelease(), identity);
      // After this point an uncertain response must preserve intent and never try
      // another backend. The same launch claim also prevents premature retirement.
      try {
        dispatched = true;
        await startRuntimeService(this.deps.home, identity, { ...config, kind });
      } catch {
        // A supervisor may have accepted the job before its reply was lost.
      }
      const deadline =
        Date.now() + runtimeReadyWaitMs(this.configuration.platform ?? process.platform);
      let delay = 50;
      while (!this.closed) {
        await this.deps.connections.connectOwner(identity.runtime_id);
        // Only preparation may bypass recovery backoff. Storage, transport and
        // adoption failures retain their ordinary retry cadence and ownership.
        await this.deps.reconciler.refreshPreparing(identity.runtime_id);
        const binding = this.deps.runtimes.get(identity.runtime_id);
        const client = this.deps.connections.get(identity.runtime_id);
        if (
          binding?.state === 'running' &&
          client?.state?.binding?.session_id === binding.active_session_id &&
          client.state.binding.segment_id === binding.active_segment_id &&
          !this.deps.reconciler.pendingIds().includes(identity.runtime_id) &&
          this.deps.runtimes.terminalForPlacement(binding.active_session_id, 'agent')
        )
          return;
        if (binding?.state === 'exited') return;
        if (binding?.state === 'failed')
          throw ApiError.conflict(
            'runtime_launch_failed',
            'The runtime exited before completing launch. Its command was not replayed.',
          );
        if (!client) {
          try {
            const final = runtimeStateSchema.parse(readRuntimeJson(join(directory, 'state.json')));
            if (
              ['exited', 'failed'].includes(final.state) &&
              Object.entries(identity).every(
                ([key, value]) => final.identity[key as keyof typeof identity] === value,
              )
            ) {
              // A terminal record is only a reason to attempt exclusive retirement;
              // the owner claim still decides whether its process has really gone.
              claim.release();
            }
          } catch {
            /* Missing/incomplete records keep launch ownership protected. */
          }
        }
        if (Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
        // A healthy owner usually becomes ready in the first two seconds.
        // Avoid sleeping through readiness, then back off on slow launches.
        delay = Math.min(delay * 2, Date.now() < deadline - 13_000 ? 100 : 1000);
      }
      throw ApiError.conflict(
        'runtime_launch_unconfirmed',
        'The runtime launch is recorded but readiness is unconfirmed. Reconnect to inspect it; the command has not been replayed.',
      );
    } finally {
      try {
        // Preparation can reject after shell hooks and launch.json were written.
        // No dispatcher has seen this identity yet. Keep the launch claim until
        // removing only this attempt's files, and preserve any committed binding.
        if (!recorded && !dispatched && !this.deps.runtimes.get(identity.runtime_id))
          rmSync(join(this.deps.home, 'runtimes', identity.runtime_id), {
            recursive: true,
            force: true,
          });
      } finally {
        claim.release();
      }
      if (recorded && !dispatched) {
        try {
          await this.deps.reconciler.retire(identity.runtime_id);
        } catch {
          // Preserve exact launch evidence if retirement cannot commit. An
          // uncertain grant is never silently erased or dispatched later.
        }
      }
    }
  }

  /** Let admitted launches settle before observation is paused; never replay rejected launches. */
  pause(): ReturnType<HostAdmission['pause']> {
    return this.admission.pause();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.admission.close();
    await Promise.allSettled([...this.pending]);
  }
}

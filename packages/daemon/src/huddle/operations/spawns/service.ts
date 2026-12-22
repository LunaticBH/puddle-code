import { setTimeout as delay } from 'node:timers/promises';
import {
  canonicalHuddleJson,
  huddleSpawnScopeSchema,
  type HuddleSpawnScope,
  type HuddleSpawnRequest,
  type HuddleSpawnOutcome,
  type RuntimeIdentity,
} from '@puddle/shared';
import type { SessionService } from '../../../sessions/service.js';
import type { AdapterRegistry } from '../../../agents/registry.js';
import type { RuntimeStore } from '../../../db/stores/runtimes.js';
import type { RuntimeProgrammeTurns } from '../../../runtime/controller/programme-turns.js';
import type { RuntimeConnections } from '../../../runtime/transport/connections.js';
import { runtimeBindingIdentity } from '../../../runtime/transport/connections.js';
import type { RuntimeControls } from '../../../runtime/controller/controls.js';
import { ApiError } from '../../../http/errors.js';
import type { AgentAdapter } from '../../../agents/adapter.js';
import type { AccountStore } from '../../../db/stores/accounts.js';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import type { PuddlePaths } from '../../../paths.js';
import { folderTrustAsks, ownFolderTrust } from '../../../sessions/migration/folder-trust.js';
import { skipPermitted } from '../../../sessions/skip-permissions.js';
import type { CreateSessionRequest } from '@puddle/shared';
import { HuddleSpawnStore, type HuddleSpawnAuthority } from './store.js';
import {
  awaitCompletedNotification,
  completedCleanupHolds,
  type CompletedCleanupDeps,
} from './completed.js';

/**
 * The ordinary create request a huddle spawn sends: the declared worktree
 * joined as it is, with no branch or folder of its own. `skip_permissions`
 * appears only when the request skips (A6), so every other spawn sends what it
 * always sent. The created session stores the choice, and every later launch
 * of the chat reuses it, a resume included. `model` and `effort` follow the
 * same rule (peer agents X6): create checks them as a start does.
 */
export function huddleSpawnCreateInput(value: HuddleSpawnRequest): CreateSessionRequest {
  return {
    project_id: value.projectId,
    account_id: value.accountId,
    join_worktree: value.worktree,
    separate_branch: false,
    separate_worktree: false,
    title: value.title,
    ...(value.skipPermissions ? { skip_permissions: true } : {}),
    ...(value.model === undefined ? {} : { model: value.model }),
    ...(value.effort === undefined ? {} : { effort: value.effort }),
  };
}

interface Pending {
  intent: string;
  abort: AbortController;
}

/** Host-side creation/readiness and exact cleanup; the owner mailbox grants dispatch once. */
export class HuddleAgentSpawns {
  private readonly pending = new Map<string, Pending>();
  constructor(
    private readonly deps: {
      store: HuddleSpawnStore;
      service: Pick<SessionService, 'create'>;
      adapters: Pick<AdapterRegistry, 'get'>;
      runtimes: RuntimeStore;
      turns: Pick<RuntimeProgrammeTurns, 'inspect'>;
      connections: Pick<RuntimeConnections, 'get'>;
      controls: Pick<RuntimeControls, 'stop'>;
      accounts: Pick<AccountStore, 'get'>;
      paths: Pick<PuddlePaths, 'profilesDir'>;
      /** The profile gate for a spawn that skips permission questions (A6). */
      profiles?: Pick<ProfileStore, 'getSettings'>;
      /** What a finished run's cleanup reads before it stops its agent (A8). */
      completed?: Omit<CompletedCleanupDeps, 'runtimes' | 'profiles'>;
    },
    private readonly readyTimeoutMs = 120_000,
  ) {
    if (!Number.isSafeInteger(readyTimeoutMs) || readyTimeoutMs < 1 || readyTimeoutMs > 120_000)
      throw new Error('Invalid huddle spawn readiness deadline');
  }

  /** Only a fresh owner claim may call this. Reconnect calls observe, never spawn. */
  async spawn(
    inputScope: HuddleSpawnScope,
    request: HuddleSpawnRequest,
    signal: AbortSignal,
    authorised: HuddleSpawnAuthority,
  ): Promise<HuddleSpawnOutcome> {
    signal.throwIfAborted();
    const scope = huddleSpawnScopeSchema.parse(inputScope);
    const abort = new AbortController();
    const currentSignal = AbortSignal.any([signal, abort.signal]);
    const authority: HuddleSpawnAuthority = (mode) =>
      (mode === 'observe' || !currentSignal.aborted) && authorised(mode);
    const bound = this.deps.store.bind(scope, request, authority);
    const key = this.key(scope);
    if (this.pending.size >= 64) throw new Error('Huddle spawn dispatch queue is full');
    if (this.pending.has(key) || bound.observe())
      throw new Error(
        'Huddle spawn was already admitted; observe it without creating another agent',
      );
    bound.caller.check();
    const adapter = this.deps.adapters.get(bound.request.agent);
    if (!adapter.scriptedTurns)
      throw new Error('Selected provider does not support exact huddle turns');
    this.assertFolderTrusted(adapter, bound.request);
    this.assertSkipPermitted(adapter, bound.request, scope.owner.profile_id);
    this.pending.set(key, { intent: bound.caller.identity, abort });
    try {
      const value = bound.request;
      // Nobody is present: the chat's launches carry the adapter's unattended
      // variables until its owner takes it over (A7), so a run never opens a page.
      await this.deps.service.create(
        huddleSpawnCreateInput(value),
        value.mode,
        undefined,
        bound.caller,
        { unattended: true },
      );
      const deadline = Date.now() + this.readyTimeoutMs;
      for (;;) {
        currentSignal.throwIfAborted();
        bound.caller.check();
        const result = this.observe(scope, value, authority);
        if (result) return result;
        const runtime = bound.observe()?.runtime;
        if (runtime && !['prepared', 'running'].includes(this.exact(runtime).state))
          throw new Error('Spawned agent ended before exact readiness was observed');
        if (Date.now() >= deadline)
          throw new Error('Spawned agent did not become ready; inspect its retained runtime');
        await delay(Math.min(100, Math.max(1, deadline - Date.now())), undefined, {
          signal: currentSignal,
        });
      }
    } finally {
      // Controller loss/maintenance does not itself authorise stopping an accepted owner.
      this.pending.delete(key);
    }
  }

  /** Retain readiness before returning it. This method never launches or stops anything. */
  observe(scope: HuddleSpawnScope, request: HuddleSpawnRequest, authorised: HuddleSpawnAuthority) {
    const bound = this.deps.store.bind(scope, request, authorised);
    const retained = bound.outcome();
    if (retained) return retained;
    const admitted = bound.observe();
    if (!admitted?.runtime || admitted.stopRequested) return null;
    const identity = admitted.runtime;
    const owner = this.exact(identity);
    if (
      owner.state !== 'running' ||
      owner.active_session_id !== admitted.sessionId ||
      this.deps.runtimes.stopRequested(identity.runtime_id)
    )
      return null;
    const client = this.deps.connections.get(identity.runtime_id);
    if (
      !client?.state ||
      canonicalHuddleJson(client.state.identity) !== canonicalHuddleJson(identity) ||
      client.state.binding?.session_id !== admitted.sessionId ||
      client.state.binding.segment_id !== owner.active_segment_id
    )
      return null;
    try {
      const current = this.deps.turns.inspect(identity.runtime_id);
      if (
        !current?.ready ||
        current.handle.runtime_id !== identity.runtime_id ||
        current.handle.session_id !== admitted.sessionId
      )
        return null;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'agent_not_live') return null;
      throw error;
    }
    return bound.ready(identity);
  }

  /** Only an attempted call that has ended may turn this absence into a definite refusal. */
  unused(scope: HuddleSpawnScope, request: HuddleSpawnRequest, authorised: HuddleSpawnAuthority) {
    const bound = this.deps.store.bind(scope, request, authorised);
    const admitted = bound.observe();
    const pending = this.pending.get(this.key(scope));
    if (pending && pending.intent !== bound.caller.identity)
      throw new Error('Pending huddle spawn intent changed');
    return !pending && !admitted;
  }

  /**
   * The cleanup of a finished run under `stop-completed` (A8). The agent's
   * idle notification goes out first, bounded at 30 s. Then, with nothing
   * awaited before the stop is requested, an agent the owner took over or
   * that automatic continue still has to continue is released, live.
   * Anything else is stopped exactly as `cancel` stops it.
   */
  async finishCompleted(
    scope: HuddleSpawnScope,
    request: HuddleSpawnRequest,
    authorised: HuddleSpawnAuthority,
    current: () => boolean,
  ) {
    const completed = this.deps.completed;
    if (!completed) throw new Error('This daemon cannot finish completed huddle spawns');
    const deps = { ...completed, runtimes: this.deps.runtimes, profiles: this.deps.profiles };
    const bound = this.deps.store.bind(scope, request, authorised);
    const admitted = bound.observe();
    // A stop already asked for, or no runtime to stop, is only observed.
    if (admitted?.runtime && !admitted.stopRequested && !this.pending.has(this.key(scope))) {
      const identity = admitted.runtime;
      if (!(await awaitCompletedNotification(deps, identity.runtime_id, current)))
        return { state: 'pending' as const };
      const now = bound.observe(); // Recheck authority after the wait.
      if (
        !now?.stopRequested &&
        now?.runtime?.runtime_id === identity.runtime_id &&
        !!this.exact(identity) &&
        completedCleanupHolds(deps, identity, now.sessionId)
      )
        return { state: 'released' as const };
    }
    return this.cancel(scope, request, authorised, true);
  }

  /** Fence creation first; one queued exact-owner stop attempt, then observation only. */
  async cancel(
    scope: HuddleSpawnScope,
    request: HuddleSpawnRequest,
    authorised: HuddleSpawnAuthority,
    /** A finished run's cleanup (A8): its stop leaves a second decision standing. */
    completed = false,
  ) {
    const bound = this.deps.store.bind(scope, request, authorised);
    const admitted = bound.observe(); // Require current private observation authority before cancellation.
    const pending = this.pending.get(this.key(scope));
    if (pending) {
      if (pending.intent !== bound.caller.identity)
        throw new Error('Pending huddle spawn intent changed');
      pending.abort.abort(new Error('Huddle spawn cancelled'));
    }
    if (!admitted) return { state: pending ? ('pending' as const) : ('unadmitted' as const) };
    bound.requestStop(completed);
    if (!admitted.runtime) return { state: 'unlaunched' as const };
    const identity = admitted.runtime;
    const owner = this.exact(identity);
    if (owner.state === 'exited') return { state: 'stopped' as const };
    if (!['prepared', 'running'].includes(owner.state))
      throw new Error('Spawned runtime cleanup is unconfirmed');
    const sessionId = owner.active_session_id;
    await this.deps.controls.stop(
      sessionId,
      () => {
        try {
          if (!authorised('observe')) return false;
          const current = bound.observe();
          return (
            !!current?.stopRequested &&
            current.runtime?.runtime_id === identity.runtime_id &&
            this.exact(identity).active_session_id === sessionId &&
            this.deps.runtimes.ownerOf(sessionId)?.runtime_id === identity.runtime_id
          );
        } catch {
          return false;
        }
      },
      () => bound.claimStop(),
    );
    bound.observe(); // Recheck private authority after the asynchronous stop observation.
    if (this.exact(identity).state !== 'exited')
      throw new Error('Spawned runtime clean shutdown is not confirmed');
    return { state: 'stopped' as const };
  }

  /**
   * Folder trust at spawn time (artifacts and schedules A5, roadmap 3.9): only
   * the spawn account's own recorded answer is read, within the capped read,
   * and nothing is carried, so no agent file is written while nobody is
   * present. Start and Apply carry trust when the owner is there. Anything but
   * an accepted answer fails the run before any session or mapping exists,
   * where a trust question would otherwise hold readiness until its deadline.
   */
  private assertFolderTrusted(adapter: AgentAdapter, request: HuddleSpawnRequest) {
    // A headless launch of an agent that does not ask there needs no answer.
    if (!folderTrustAsks(adapter, request.mode)) return;
    const account = this.deps.accounts.get(request.accountId);
    if (ownFolderTrust(this.deps, adapter, account, request.worktree).state !== 'trusted')
      throw new Error(
        `Folder trust for ${account.label} is missing. Open the schedule and press Resume to record it.`,
      );
  }

  /**
   * Skip permissions at spawn time (artifacts and schedules A6): Start or
   * Apply checked the node's account, and the gates may have closed since.
   * Checked here, before the sign-in check `create` runs, so such a run fails
   * before any session or mapping exists. `create` applies the same rule
   * again and refuses a denied request outright.
   */
  private assertSkipPermitted(adapter: AgentAdapter, request: HuddleSpawnRequest, profile: string) {
    if (!request.skipPermissions) return;
    const account = this.deps.accounts.get(request.accountId);
    if (
      !this.deps.profiles ||
      !skipPermitted(adapter, this.deps.profiles.getSettings(profile), account)
    )
      throw new Error(
        `Skipping permission questions is no longer allowed for ${account.label}. ` +
          'Open the huddle and apply it again to review the setting.',
      );
  }

  private exact(identity: RuntimeIdentity) {
    const owner = this.deps.runtimes.get(identity.runtime_id);
    if (
      !owner ||
      owner.role !== 'session' ||
      canonicalHuddleJson(runtimeBindingIdentity(owner)) !== canonicalHuddleJson(identity)
    )
      throw new Error('Spawned runtime identity changed');
    return owner;
  }
  private key(scope: HuddleSpawnScope) {
    return scope.owner.runtime_id + ':' + scope.operationId;
  }
}

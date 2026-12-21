import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HUDDLE_RUNTIME_CAPABILITIES,
  RUNTIME_PROTOCOL_VERSION,
  type AgentNotification,
  type HuddleSpawnOperation,
  type MigrationPreflight,
  type RuntimeAttention,
  type RuntimeLimit,
} from '@puddle/shared';
import { spawnMailboxFixture } from '../../../helpers/huddle/spawn-mailbox.js';
import { spawnDispatcherFixture } from '../../../helpers/huddle/spawn-dispatch.js';
import { huddleTurnScope } from '../../../helpers/huddle/agent-turns.js';
import { runtimeDatabase } from '../../../helpers/runtime-database.js';
import { huddleSpawnReceipt } from '../../../../src/huddle/operations/spawns/receipt.js';
import { HuddleScheduler } from '../../../../src/runtime/huddle/execution/scheduler.js';
import { requireHuddleFeatures } from '../../../../src/runtime/huddle/triggers/definitions.js';
import { HuddleSpawnStore } from '../../../../src/huddle/operations/spawns/store.js';
import { HuddleAgentSpawns } from '../../../../src/huddle/operations/spawns/service.js';
import { COMPLETED_NOTIFICATION_WAIT_MS } from '../../../../src/huddle/operations/spawns/completed.js';
import { cleanupHuddleSpawn } from '../../../../src/huddle/operations/dispatch/cleanup.js';
import { AccountStore } from '../../../../src/db/stores/accounts.js';
import { AutoContinueStore } from '../../../../src/db/stores/auto-continue.js';
import {
  AutoContinue,
  type AutoContinueDeps,
} from '../../../../src/sessions/migration/auto-continue.js';
import { WITHDRAWN_TITLE } from '../../../../src/sessions/migration/auto-continue-text.js';
import { OwnerActivity } from '../../../../src/sessions/migration/owner-activity.js';
import { REDECIDE_MARGIN_MS } from '../../../../src/sessions/migration/redecision.js';
import type { ContinueCandidate } from '../../../../src/sessions/migration/target.js';
import type { NoticeEvent } from '../../../../src/sessions/service.js';
import { RuntimeNotifications } from '../../../../src/runtime/controller/notifications.js';

/**
 * `stop-completed` cleanup (artifacts and schedules A8). A finished run stops
 * the agents it spawned. A failed, timed out, interrupted or stopped run
 * leaves them live. The host waits for the agent's idle notification before
 * the stop, and leaves live an agent the owner took over or that automatic
 * continue still has a limit of to continue. A stored second decision for a
 * capacity refusal survives the stop and relaunches the exited chat.
 */

const closers: Array<() => unknown> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

const stopCompleted = (snapshot: { definition: { execution: { cleanup: string } } }) => {
  snapshot.definition.execution.cleanup = 'stop-completed';
};

describe('owner: which runs request a stop', () => {
  function owner(policy: 'stop-completed' | 'stop-owned' = 'stop-completed') {
    const f = spawnMailboxFixture(
      undefined,
      undefined,
      policy === 'stop-completed' ? stopCompleted : undefined,
    );
    closers.push(() => f.close());
    // Built once no worker runs: the scheduler refuses unfenced running invocations.
    const scheduler = () =>
      new HuddleScheduler(f.ledger, f.controller, {
        nodePath: process.execPath,
        entryPath: join(f.home, 'unused-runner.js'),
      });
    /** One spawn in `invocation`, settled ready, its node finished. */
    const spawned = async (invocation = f.invocation) => {
      const pending = f.begin(f.request(), invocation);
      const operation = f.spawns.claim(pending.message.id).operation;
      const agent = {
        runtimeId: randomUUID(),
        incarnation: randomUUID(),
        sessionId: randomUUID(),
        projectId: operation.request.projectId,
        worktree: operation.request.worktree,
      };
      f.spawns.settle(operation.scope, {
        agent,
        receipt: huddleSpawnReceipt(operation.scope, operation.request, agent),
      });
      await pending.waiting;
      f.ledger.invocations.complete(operation.scope.invocationId, {});
      return operation;
    };
    return { f, scheduler, spawned };
  }

  it('requests an exact stop when the run completes, marked with its policy', async () => {
    const { f, scheduler, spawned } = owner();
    const operation = await spawned();
    await scheduler().drain();
    expect(f.ledger.executions.get(operation.scope.executionId).state).toBe('completed');
    expect(f.spawns.describe(operation.scope.operationId)).toMatchObject({
      policy: 'stop-completed',
      cleanup: { state: 'pending' },
    });
    expect(f.spawns.cleanupPending).toBe(true);
    // A reopened ledger keeps the request: it was written with the completion.
    f.reopen();
    expect(f.spawns.describe(operation.scope.operationId).cleanup).toEqual({ state: 'pending' });
  });

  it('keeps the existing policies unmarked and their agents retained on success', async () => {
    const { f, scheduler, spawned } = owner('stop-owned');
    const operation = await spawned();
    await scheduler().drain();
    const described = f.spawns.describe(operation.scope.operationId);
    expect(described.cleanup).toEqual({ state: 'retained' });
    expect(described).not.toHaveProperty('policy');
  });

  for (const [name, state, reason] of [
    ['failure', 'failed', 'Script failed'],
    ['timeout', 'failed', 'Huddle execution deadline exceeded'],
    ['interrupt', 'interrupted', 'Interrupted by the owner'],
  ] as const)
    it(`releases the agent on ${name}`, async () => {
      const { f, spawned } = owner();
      const operation = await spawned();
      f.ledger.interrupt(operation.scope.executionId, state, reason);
      expect(f.spawns.describe(operation.scope.operationId)).toMatchObject({
        policy: 'stop-completed',
        cleanup: { state: 'released' },
      });
      expect(f.spawns.cleanupPending).toBe(false);
    });

  it('releases every execution on halt', async () => {
    const { f, scheduler, spawned } = owner();
    const first = await spawned();
    const second = await spawned(f.invoke(f.execution().id));
    await scheduler().halt('stopped', 'Stopped by the owner');
    for (const operation of [first, second]) {
      expect(f.ledger.executions.get(operation.scope.executionId).state).toBe('interrupted');
      expect(f.spawns.describe(operation.scope.operationId).cleanup).toEqual({
        state: 'released',
      });
    }
    expect(f.spawns.cleanupPending).toBe(false);
  });

  it('lets the host release only a completed run under stop-completed', async () => {
    const { f, scheduler, spawned } = owner();
    const operation = await spawned();
    await scheduler().drain();
    let done = false;
    void f.spawns.waitForCleanup().then(() => (done = true));
    f.spawns.cleanupRelease(operation.scope);
    await Promise.resolve();
    expect(done).toBe(true);
    expect(f.spawns.describe(operation.scope.operationId).cleanup).toEqual({ state: 'released' });
    // Repeating it changes nothing, and a reopened ledger keeps it.
    f.spawns.cleanupRelease(operation.scope);
    f.reopen();
    expect(f.spawns.describe(operation.scope.operationId).cleanup).toEqual({ state: 'released' });
    expect(() => f.spawns.cleanupSettle(operation.scope, 'stopped')).toThrow('not pending');

    const other = owner('stop-owned');
    const kept = await other.spawned();
    other.f.ledger.interrupt(kept.scope.executionId, 'failed', 'Script failed');
    expect(other.f.spawns.describe(kept.scope.operationId).cleanup).toEqual({ state: 'pending' });
    expect(() => other.f.spawns.cleanupRelease(kept.scope)).toThrow('stop-completed');
  });

  it('needs an owner that advertises completed cleanup', () => {
    const { f } = owner();
    const { completedCleanup: _, ...older } = HUDDLE_RUNTIME_CAPABILITIES;
    expect(() => requireHuddleFeatures(f.snapshot, older)).toThrow(
      'This runtime does not support huddle completed cleanup',
    );
    expect(() => requireHuddleFeatures(f.snapshot, HUDDLE_RUNTIME_CAPABILITIES)).not.toThrow();
  });
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const nothing = (): MigrationPreflight => ({
  busy: false,
  processes: [],
  omitted: 0,
  reason: null,
  fingerprint: 'f'.repeat(64),
});
const candidate = (
  account_id: number,
  outcome: ContinueCandidate['outcome'],
  remaining: number | null = 0,
): ContinueCandidate => ({
  account_id,
  outcome,
  remaining_percentage: remaining,
  usage_source: remaining === null ? null : 'usage',
});

/**
 * A huddle owner, an agent it spawned in a chat of its own, running and
 * waiting for input, and the host's cleanup over a real database. The stop
 * is a fake of the runtime controls: it checks its authority, claims the
 * attempt, and ends the agent as the reconciler records an exit.
 */
function host() {
  const f = runtimeDatabase('interactive');
  closers.push(async () => {
    await f.reconciler.close();
    f.db.close();
  });
  const accounts = new AccountStore(f.db);
  accounts.setLoggedIn(f.account!.id, true);
  f.profiles.patchSettings(f.profile.id, { autoContinue: true });
  const { target: _, ...scope } = huddleTurnScope(f);
  const request = {
    projectId: f.project.id,
    worktree: f.launch.identity.canonical_worktree_path,
    accountId: f.account!.id,
    agent: 'runtime-test',
    mode: 'interactive' as const,
    title: 'Spawned agent',
  };
  const store = new HuddleSpawnStore(f.db);
  const authority = () => true;
  const bound = store.bind(scope, request, authority);
  const sessionId = randomUUID();
  f.sessions.create(
    {
      id: sessionId,
      project_id: request.projectId,
      account_id: request.accountId,
      worktree_path: request.worktree,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: request.agent,
      agent_mode: request.mode,
      title: request.title,
      skip_permissions: false,
      unattended: true,
    },
    undefined,
    bound.caller,
  );
  const identity = {
    ...f.launch.identity,
    session_id: sessionId,
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
  };
  f.runtimes.prepare({
    identity,
    build: 'runtime-test',
    protocol: RUNTIME_PROTOCOL_VERSION,
    releasePath: f.directory,
    creation: bound.caller,
  });
  f.db
    .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
    .run(identity.runtime_id);
  f.sessions.setAgentSessionRef(sessionId, 'exact-ref');
  f.sessions.setStatus(sessionId, 'waiting_input');
  const runtimeId = identity.runtime_id;
  const segmentId = f.runtimes.get(runtimeId)!.active_segment_id!;
  const order: string[] = [];
  let clock = Date.parse('2026-12-21T12:00:00.000Z');
  /** Run at each poll of the notification wait, in order. */
  const atPoll: Array<() => unknown> = [];
  const stop = vi.fn(
    async (
      id: string,
      authorised: () => boolean,
      review?: (state: never, askedAtMs: number) => void | Promise<void>,
    ) => {
      if (!authorised()) throw new Error('Stop is not authorised');
      await review?.({} as never, Date.now());
      if (!authorised()) throw new Error('Stop is not authorised');
      order.push('stop');
      const owner = f.runtimes.ownerOf(id)!;
      f.runtimes.requestStop(owner.runtime_id, id, owner.active_segment_id!);
      // The owner ends the chat's extra shell and then the agent.
      f.events.record(id, 'runtime_shell_exited', { term: 'shell', exit_code: 0 });
      f.runtimes.finish(owner.runtime_id, 'exited', () => f.sessions.setStatus(id, 'exited'));
      f.events.record(id, 'exited', { term: 'agent', exit_code: 0 });
    },
  );
  const autoStore = new AutoContinueStore(f.db);
  const spawns = new HuddleAgentSpawns({
    store,
    service: {} as never,
    adapters: {} as never,
    runtimes: f.runtimes,
    turns: { inspect: () => null } as never,
    connections: { get: () => undefined } as never,
    controls: { stop } as never,
    accounts,
    paths: f.paths,
    profiles: f.profiles,
    completed: {
      attention: f.reconciler.attention,
      limits: autoStore,
      sessions: f.sessions,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        await atPoll.shift()?.();
      },
    },
  });
  const started = clock;
  const finish = () => spawns.finishCompleted(scope, request, authority, () => true);
  const mapping = () =>
    f.db
      .prepare(
        'SELECT stop_requested, stop_attempted, completed_stop FROM huddle_runtime_spawns WHERE session_id = ?',
      )
      .get(sessionId);
  let cursor = 0;
  const attention = (): RuntimeAttention => {
    const value: RuntimeAttention = {
      id: randomUUID(),
      segment_id: segmentId,
      reason: 'waiting_input',
      created_at: new Date().toISOString(),
    };
    f.reconciler.attention.observe(runtimeId, ++cursor, sessionId, value);
    return value;
  };
  const limit = (): RuntimeLimit => {
    const value = {
      id: randomUUID(),
      segment_id: segmentId,
      observed_at: new Date(clock).toISOString(),
      source: 'hook' as const,
    };
    f.reconciler.limits.observe(runtimeId, sessionId, value);
    return value;
  };

  // Automatic continue, as the redecision tests wire it: real store, faked acts.
  const directory = join(f.home, 'target');
  mkdirSync(directory);
  const target = accounts.create({
    profile_id: f.profile.id,
    agent_type: 'runtime-test',
    label: 'target',
    config_dir: directory,
    skip_permissions_default: false,
  });
  const notices: NoticeEvent[] = [];
  const resets = new Map<number, number>();
  const timers: Array<{ ms: number; fire: () => void; cleared: boolean }> = [];
  const activity = new OwnerActivity({
    redecisions: autoStore.redecisions,
    events: f.events,
    now: () => clock,
  });
  closers.push(() => activity.close());
  const deps = {
    store: autoStore,
    sessions: f.sessions,
    accounts,
    profiles: f.profiles,
    reconciler: f.reconciler,
    ready: () => true,
    selectTarget: vi.fn<AutoContinueDeps['selectTarget']>(async () => ({
      target: null,
      reason: 'no_eligible' as const,
      candidates: [candidate(target.id, 'exhausted')],
    })),
    preflight: vi.fn(async () => nothing()),
    migrate: vi.fn<AutoContinueDeps['migrate']>(async () => {}),
    notice: (event: NoticeEvent) => notices.push(event),
    resetTime: vi.fn<NonNullable<AutoContinueDeps['resetTime']>>(
      (accountId) => resets.get(accountId) ?? null,
    ),
    sourceCapacity: vi.fn<NonNullable<AutoContinueDeps['sourceCapacity']>>(async (accountId) =>
      candidate(accountId, 'eligible', 100),
    ),
    continueSession: vi.fn<NonNullable<AutoContinueDeps['continueSession']>>(async () => {}),
    conversationActivity: vi.fn<NonNullable<AutoContinueDeps['conversationActivity']>>(
      async () => 'none',
    ),
    activity,
    timers: {
      setTimeout: (fire: () => void, ms: number) => {
        const timer = { ms, fire, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (handle: unknown) => {
        (handle as { cleared: boolean }).cleared = true;
      },
    },
    timeZone: 'UTC',
    now: () => clock,
    pollMs: 60_000,
  } satisfies AutoContinueDeps;
  const coordinator = () => {
    const made = new AutoContinue(deps);
    closers.push(() => made.close());
    activity.onWithdrawn = (id, cancelled, reason) => made.withdrawn(id, cancelled, reason);
    return made;
  };
  return {
    f,
    scope,
    request,
    bound,
    spawns,
    stop,
    order,
    atPoll,
    finish,
    mapping,
    attention,
    limit,
    sessionId,
    runtimeId,
    identity,
    target,
    notices,
    resets,
    timers,
    deps,
    coordinator,
    autoStore,
    waited: () => clock - started,
    tick: (ms: number) => {
      clock += ms;
    },
    withdrawals: () => notices.filter((notice) => notice.title === WITHDRAWN_TITLE),
  };
}

describe("host: finishing a completed run's agent", () => {
  it('requests one exact stop once the notification wait is over', async () => {
    const t = host();
    expect(await t.finish()).toEqual({ state: 'stopped' });
    expect(t.stop).toHaveBeenCalledOnce();
    expect(t.stop.mock.calls[0]![0]).toBe(t.sessionId);
    // No notification was due: the wait ran to its bound and no further.
    expect(t.waited()).toBe(COMPLETED_NOTIFICATION_WAIT_MS);
    expect(t.f.runtimes.get(t.runtimeId)?.state).toBe('exited');
    expect(t.mapping()).toEqual({ stop_requested: 1, stop_attempted: 1, completed_stop: 1 });
    // A second look only observes the exit.
    expect(await t.finish()).toEqual({ state: 'stopped' });
    expect(t.stop).toHaveBeenCalledOnce();
  });

  it('waits for the idle notification claim, so the notification is delivered before the stop', async () => {
    const t = host();
    const emitted: AgentNotification[] = [];
    const notifier = new RuntimeNotifications({
      store: t.f.reconciler.attention,
      runtimes: t.f.runtimes,
      sessions: t.f.sessions,
      accounts: new AccountStore(t.f.db),
      reconciler: t.f.reconciler,
      ready: () => true,
      content: async (session) => ({
        title: 'Finished',
        body: 'Done',
        project: session.project_id,
        session: session.id,
      }),
      emit: (event) => {
        t.order.push('notified');
        emitted.push(event);
      },
    });
    closers.push(() => notifier.close());
    const attention = t.attention();
    // The notifier delivers on the third poll: the stop waits until then.
    t.atPoll.push(
      () => {},
      () => {},
      () => notifier.flush(),
    );
    expect(await t.finish()).toEqual({ state: 'stopped' });
    expect(t.order).toEqual(['notified', 'stop']);
    expect(emitted).toEqual([
      expect.objectContaining({ id: attention.id, session: t.sessionId, reason: 'waiting_input' }),
    ]);
    expect(t.waited()).toBeLessThan(COMPLETED_NOTIFICATION_WAIT_MS);
  });

  it('does not stop a replacement runtime of the chat', async () => {
    const t = host();
    t.f.runtimes.finish(t.runtimeId, 'exited', () => {});
    const replacement = t.f.runtimes.prepare({
      identity: {
        ...t.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
      },
      build: 'runtime-test',
      protocol: RUNTIME_PROTOCOL_VERSION,
      releasePath: t.f.directory,
    });
    t.f.db
      .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
      .run(replacement.runtime_id);
    expect(await t.finish()).toEqual({ state: 'stopped' });
    expect(t.stop).not.toHaveBeenCalled();
    expect(t.f.runtimes.get(replacement.runtime_id)?.state).toBe('running');
    expect(t.f.runtimes.stopRequested(replacement.runtime_id)).toBe(false);
  });

  it('leaves a chat the owner took over live', async () => {
    const t = host();
    t.f.sessions.clearUnattended(t.sessionId);
    expect(await t.finish()).toEqual({ state: 'released' });
    expect(t.stop).not.toHaveBeenCalled();
    expect(t.mapping()).toEqual({ stop_requested: 0, stop_attempted: 0, completed_stop: 0 });
  });

  it('skips the stop for an undecided limit, and the chat is continued on the other account', async () => {
    const t = host();
    const limit = t.limit();
    expect(await t.finish()).toEqual({ state: 'released' });
    expect(t.stop).not.toHaveBeenCalled();
    expect(t.mapping()).toEqual({ stop_requested: 0, stop_attempted: 0, completed_stop: 0 });
    t.deps.selectTarget.mockResolvedValue({
      target: candidate(t.target.id, 'selected', 80),
      reason: 'selected',
      candidates: [],
    });
    t.deps.migrate.mockImplementation(async (_id, _target, _authorised, options) => {
      options.committed();
    });
    await t.coordinator().flush();
    expect(t.deps.migrate).toHaveBeenCalledOnce();
    expect(t.deps.migrate.mock.calls[0]![0]).toBe(t.sessionId);
    expect(t.deps.migrate.mock.calls[0]![1]).toBe(t.target.id);
    expect(t.autoStore.outcome({ runtimeId: t.runtimeId, limitId: limit.id })).toEqual({
      outcome: 'switched',
      target_account_id: t.target.id,
    });
  });

  // A stop never races a switch (D25). The mapping's stop request is committed
  // before the runtime's own stop request exists, so automatic continue reads
  // the mapping. This holds for every cleanup policy, `stop-owned` included.
  for (const completed of [true, false])
    it(`never continues a limit seen after a ${completed ? 'stop-completed' : 'stop-owned'} stop request`, async () => {
      const t = host();
      t.bound.requestStop(completed);
      expect(t.f.runtimes.stopRequested(t.runtimeId)).toBe(false);
      expect(t.mapping()).toEqual({
        stop_requested: 1,
        stop_attempted: 0,
        completed_stop: completed ? 1 : 0,
      });
      const limit = t.limit();
      expect(t.autoStore.pending()).toEqual([]);
      expect(t.autoStore.isPending({ runtimeId: t.runtimeId, limitId: limit.id })).toBe(false);
      expect(t.autoStore.cleanupHold(t.runtimeId)).toBe(false);
      t.deps.selectTarget.mockResolvedValue({
        target: candidate(t.target.id, 'selected', 80),
        reason: 'selected',
        candidates: [],
      });
      await t.coordinator().flush();
      expect(t.deps.selectTarget).not.toHaveBeenCalled();
      expect(t.deps.migrate).not.toHaveBeenCalled();
      expect(t.autoStore.outcome({ runtimeId: t.runtimeId, limitId: limit.id })).toBeNull();
    });

  it('stops a limited chat when automatic continue is off, and its limit still shows', async () => {
    const t = host();
    t.f.profiles.patchSettings(t.f.profile.id, { autoContinue: false });
    const limit = t.limit();
    expect(await t.finish()).toEqual({ state: 'stopped' });
    expect(t.stop).toHaveBeenCalledOnce();
    expect(t.f.runtimes.get(t.runtimeId)?.state).toBe('exited');
    expect(t.mapping()).toEqual({ stop_requested: 1, stop_attempted: 1, completed_stop: 1 });
    // The banner and its "Continue on" stay: the cleanup stop does not hide the limit.
    expect(t.f.sessions.get(t.sessionId).limit_reached_at).toBe(limit.observed_at);
  });

  it('stops a chat whose capacity refusal holds a second decision, which relaunches it at the reset', async () => {
    const t = host();
    const limit = t.limit();
    const now = t.waited() + Date.parse('2026-12-21T12:00:00.000Z');
    t.resets.set(t.f.account!.id, now + HOUR);
    const coordinator = t.coordinator();
    await coordinator.flush();
    const key = { runtimeId: t.runtimeId, limitId: limit.id };
    expect(t.autoStore.outcome(key)?.outcome).toBe('no_target');
    expect(t.autoStore.redecisions.get(key)?.state).toBe('pending');
    expect(t.notices).toHaveLength(1);

    expect(await t.finish()).toEqual({ state: 'stopped' });
    expect(t.stop).toHaveBeenCalledOnce();
    expect(t.f.runtimes.get(t.runtimeId)?.state).toBe('exited');
    expect(t.mapping()).toEqual({ stop_requested: 1, stop_attempted: 1, completed_stop: 1 });
    // The stop withdrew nothing: the entry is pending, and the limit still shows.
    await Promise.resolve();
    expect(t.autoStore.redecisions.get(key)?.state).toBe('pending');
    expect(t.withdrawals()).toHaveLength(0);
    expect(t.f.sessions.get(t.sessionId).limit_reached_at).not.toBeNull();

    // At the reset the second decision relaunches the exited chat, once.
    t.tick(HOUR + REDECIDE_MARGIN_MS);
    const timer = t.timers.filter((timer) => !timer.cleared).at(-1)!;
    timer.cleared = true;
    timer.fire();
    await coordinator.flush();
    expect(t.deps.continueSession).toHaveBeenCalledOnce();
    expect(t.deps.continueSession.mock.calls[0]![0]).toBe(t.sessionId);
    expect(t.autoStore.redecisions.get(key)).toMatchObject({
      state: 'consumed',
      action: 'source',
    });
    expect(t.withdrawals()).toHaveLength(0);
  });

  it('keeps a second decision waiting while the stop is still under way', async () => {
    const t = host();
    const limit = t.limit();
    const now = t.waited() + Date.parse('2026-12-21T12:00:00.000Z');
    t.resets.set(t.f.account!.id, now + HOUR);
    const coordinator = t.coordinator();
    await coordinator.flush();
    // The stop is asked for but the agent has not exited yet.
    t.stop.mockImplementationOnce(async (id, authorised, review) => {
      if (!authorised()) throw new Error('Stop is not authorised');
      await review?.({} as never, Date.now());
      const owner = t.f.runtimes.ownerOf(id)!;
      t.f.runtimes.requestStop(owner.runtime_id, id, owner.active_segment_id!);
    });
    await expect(t.finish()).rejects.toThrow('clean shutdown is not confirmed');
    t.tick(HOUR + REDECIDE_MARGIN_MS);
    const timer = t.timers.filter((timer) => !timer.cleared).at(-1)!;
    timer.cleared = true;
    timer.fire();
    await coordinator.flush();
    const key = { runtimeId: t.runtimeId, limitId: limit.id };
    expect(t.autoStore.redecisions.get(key)?.state).toBe('pending');
    expect(t.deps.continueSession).not.toHaveBeenCalled();
    expect(t.deps.preflight).toHaveBeenCalledOnce();
    expect(t.withdrawals()).toHaveLength(0);
  });

  it('sends the release to the owner in place of a settled stop', async () => {
    const t = host();
    t.f.sessions.clearUnattended(t.sessionId);
    const requests: Array<{ t: string }> = [];
    const client = {
      request: vi.fn(async (message: { t: string; id?: string }) => {
        requests.push(message);
        return { t: 'spawn-released', id: randomUUID(), operationId: t.scope.operationId };
      }),
    };
    const operation = {
      scope: t.scope,
      request: t.request,
      cleanup: { state: 'pending' },
      policy: 'stop-completed',
    } as unknown as HuddleSpawnOperation;
    const changed = vi.fn();
    await cleanupHuddleSpawn(
      {
        task: { operation, abort: new AbortController() },
        client: client as never,
        current: () => true,
        authority: () => true,
        canCancel: () => true,
        changed,
      },
      t.spawns,
    );
    expect(requests).toEqual([
      expect.objectContaining({ t: 'spawn-cleanup-release', scope: t.scope }),
    ]);
    expect(changed).not.toHaveBeenCalled();
    expect(t.stop).not.toHaveBeenCalled();
  });
});

// Huddle owners are refused on Windows until A19, so the end-to-end checks
// with a real owner, worker and agent run on Linux and macOS only.
describe.skipIf(process.platform === 'win32')('a real owner (A8)', () => {
  it('stops the agent of a completed run and confirms it', async () => {
    const f = await spawnDispatcherFixture(stopCompleted as never);
    closers.push(() => f.close());
    await f.run();
    await expect.poll(() => f.outcome(), { timeout: 15000 }).toEqual(['completed']);
    await expect
      .poll(async () => (await f.spawnRecord())?.cleanup, { timeout: 15000 })
      .toEqual({ state: 'confirmed', outcome: 'stopped' });
    const operation = await f.spawnRecord();
    if (!operation?.result || !('agent' in operation.result)) throw new Error('No retained agent');
    expect(operation.policy).toBe('stop-completed');
    expect(f.runtimes.get(operation.result.agent.runtimeId)?.state).toBe('exited');
    expect(
      f.db
        .prepare('SELECT stop_requested, stop_attempted, completed_stop FROM huddle_runtime_spawns')
        .get(),
    ).toEqual({ stop_requested: 1, stop_attempted: 1, completed_stop: 1 });
  });

  it('leaves the agent of a timed out run live', async () => {
    const f = await spawnDispatcherFixture(((snapshot: {
      definition: { execution: { cleanup: string; timeoutMs: number } };
      files: Record<string, string>;
    }) => {
      snapshot.definition.execution.cleanup = 'stop-completed';
      snapshot.definition.execution.timeoutMs = 6000;
      snapshot.files['nodes/example/run.ts'] = snapshot.files['nodes/example/run.ts']!.replace(
        "return {completed: await agent.ask('Review the graph')};",
        'await new Promise(() => {}); return {completed: null};',
      );
    }) as never);
    closers.push(() => f.close());
    await f.run();
    await expect.poll(() => f.outcome(), { timeout: 15000 }).toEqual(['failed']);
    await expect
      .poll(async () => (await f.spawnRecord())?.cleanup, { timeout: 15000 })
      .toEqual({ state: 'released' });
    const operation = await f.spawnRecord();
    if (!operation?.result || !('agent' in operation.result)) throw new Error('No retained agent');
    expect(f.runtimes.get(operation.result.agent.runtimeId)?.state).toBe('running');
    expect(f.db.prepare('SELECT stop_requested FROM huddle_runtime_spawns').get()).toEqual({
      stop_requested: 0,
    });
  });
});

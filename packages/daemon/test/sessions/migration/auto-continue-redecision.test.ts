import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MigrationPreflight, RuntimeLimit } from '@puddle/shared';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { AutoContinueStore } from '../../../src/db/stores/auto-continue.js';
import { REDECISIONS_MAX } from '../../../src/db/stores/auto-continue-redecisions.js';
import { ApiError } from '../../../src/http/errors.js';
import {
  AutoContinue,
  type AutoContinueDeps,
} from '../../../src/sessions/migration/auto-continue.js';
import {
  WITHDRAWN_TITLE,
  withdrawn,
  type WithdrawnReason,
} from '../../../src/sessions/migration/auto-continue-text.js';
import { OwnerActivity } from '../../../src/sessions/migration/owner-activity.js';
import {
  REDECIDE_LATE_MS,
  REDECIDE_MARGIN_MS,
  REDECIDE_MAX_AHEAD_MS,
} from '../../../src/sessions/migration/redecision.js';
import type {
  ContinueCandidate,
  ContinueTargetSelection,
} from '../../../src/sessions/migration/target.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import { runBootPass } from '../../../src/sessions/restart/boot-pass.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * A limit with no account free is decided once more at the first reset (SPEC
 * §5, "Auto-continue"; continuity fix F17, K13). The coordinator runs against
 * a real database, as in `auto-continue-coordinator.test.ts`. Target
 * selection, the source's capacity, the reset readers, the preflight and both
 * ways of acting are injected, and so are the clock and the one host timer.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-12-05T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

type Fixture = ReturnType<typeof setup>;
const open: Fixture[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) {
    f.coordinator?.close();
    f.activity.close();
    await f.reconciler.close();
    f.db.close();
  }
});

const nothing = (change: Partial<MigrationPreflight> = {}): MigrationPreflight => ({
  busy: false,
  processes: [],
  omitted: 0,
  reason: null,
  fingerprint: 'f'.repeat(64),
  ...change,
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

function setup(settings: Record<string, unknown> = { autoContinue: true }) {
  const f = runtimeDatabase('interactive');
  const accounts = new AccountStore(f.db);
  const directory = join(f.home, 'target');
  mkdirSync(directory);
  const target = accounts.create({
    profile_id: f.profile.id,
    agent_type: 'runtime-test',
    label: 'target',
    config_dir: directory,
    skip_permissions_default: false,
  });
  f.profiles.patchSettings(f.profile.id, settings);
  f.db
    .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
    .run(f.binding.runtime_id);
  f.sessions.setAgentSessionRef(f.session.id, 'exact-ref');
  f.sessions.setStatus(f.session.id, 'waiting_input');
  const store = new AutoContinueStore(f.db);
  let clock = NOW;
  const activity = new OwnerActivity({
    redecisions: store.redecisions,
    events: f.events,
    now: () => clock,
  });
  const notices: NoticeEvent[] = [];
  /** Reset times the readers know, by account. */
  const resets = new Map<number, number>();
  /** The one host timer: its delay and callback, while armed. */
  const timers: Array<{ ms: number; fire: () => void; cleared: boolean }> = [];
  const noCapacity: ContinueTargetSelection = {
    target: null,
    reason: 'no_eligible',
    candidates: [candidate(target.id, 'exhausted')],
  };
  const selected: ContinueTargetSelection = {
    target: candidate(target.id, 'selected', 80),
    reason: 'selected',
    candidates: [],
  };
  const deps = {
    store,
    sessions: f.sessions,
    accounts,
    profiles: f.profiles,
    reconciler: f.reconciler,
    ready: vi.fn((_id: string) => true),
    selectTarget: vi.fn<AutoContinueDeps['selectTarget']>(async () => noCapacity),
    preflight: vi.fn(async (_id: string) => nothing()),
    migrate: vi.fn<AutoContinueDeps['migrate']>(async () => {}),
    notice: (event: NoticeEvent) => notices.push(event),
    explain: vi.fn<NonNullable<AutoContinueDeps['explain']>>(),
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
  const fixture = {
    ...f,
    accounts,
    target,
    store,
    activity,
    notices,
    resets,
    selected,
    noCapacity,
    deps,
    coordinator: null as AutoContinue | null,
    tick: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    limit(source: RuntimeLimit['source'] = 'hook', ageMs = 0): RuntimeLimit {
      const limit = {
        id: randomUUID(),
        segment_id: f.binding.active_segment_id!,
        observed_at: new Date(clock - ageMs).toISOString(),
        source,
      };
      f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, limit);
      return limit;
    },
    /** Wired as the daemon wires them: the owner's use and the setting withdraw entries. */
    start(overrides: Partial<AutoContinueDeps> = {}) {
      const coordinator = new AutoContinue({ ...deps, ...overrides });
      fixture.coordinator = coordinator;
      activity.onWithdrawn = (id, cancelled, reason) =>
        coordinator.withdrawn(id, cancelled, reason);
      f.profiles.onAutoContinueOff = (id) => coordinator.turnedOff(id);
      return coordinator;
    },
    decision: (limit: RuntimeLimit) =>
      store.outcome({ runtimeId: f.binding.runtime_id, limitId: limit.id }),
    entry: (limit: RuntimeLimit) =>
      store.redecisions.get({ runtimeId: f.binding.runtime_id, limitId: limit.id }),
    /** The armed timer, or undefined when none is. */
    armed: () => timers.filter((timer) => !timer.cleared).at(-1),
    /** Fires the armed timer and waits for the pass it starts. */
    async fire() {
      const timer = fixture.armed();
      expect(timer, 'a timer is armed').toBeDefined();
      timer!.cleared = true;
      timer!.fire();
      await fixture.coordinator!.flush();
    },
    pendingCount: () =>
      (
        f.db
          .prepare("SELECT COUNT(*) AS n FROM auto_continue_redecisions WHERE state = 'pending'")
          .get() as { n: number }
      ).n,
  };
  open.push(fixture);
  return fixture;
}

/** A limit refused for capacity, with the source resetting in an hour. */
async function held(f: Fixture, resetInMs = HOUR) {
  const limit = f.limit();
  f.resets.set(f.account!.id, NOW + resetInMs);
  const coordinator = f.start();
  await coordinator.flush();
  return { limit, coordinator };
}

/**
 * Polls a waiting entry past its late bound, as the wait poll does: a gap
 * between passes longer than the bound would read as the host asleep.
 */
async function waitOut(f: Fixture) {
  f.tick(REDECIDE_LATE_MS - MINUTE);
  await f.coordinator!.flush();
  f.tick(MINUTE + 1);
  await f.coordinator!.flush();
}

describe('a second decision at the first reset (K13)', () => {
  it('stores the earliest reset when no account has capacity, and says when it tries again', async () => {
    const f = setup();
    const limit = f.limit();
    f.resets.set(f.account!.id, NOW + 2 * HOUR);
    f.resets.set(f.target.id, NOW + HOUR);
    await f.start().flush();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.entry(limit)).toMatchObject({
      state: 'pending',
      session_id: f.session.id,
      account_id: f.account!.id,
      agent_session_ref: 'exact-ref',
      reset_at: iso(NOW + HOUR),
      due_at: iso(NOW + HOUR + REDECIDE_MARGIN_MS),
    });
    const detail =
      'No other account is signed in with capacity left. Puddle will try again after the reset at 13:00 UTC.';
    // The held limit notification and the notice both say it.
    expect(f.deps.explain).toHaveBeenCalledWith(
      expect.objectContaining({ limitId: limit.id }),
      detail,
      undefined,
    );
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]!.detail).toBe(`${detail} Choose Continue on… to move it yourself.`);
    expect(f.notices[0]!.auto_continue_reason).toBe(detail);
    // One timer, for the due time, and nothing acts before it.
    expect(f.armed()?.ms).toBe(HOUR + REDECIDE_MARGIN_MS);
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.deps.sourceCapacity).not.toHaveBeenCalled();
  });

  it('reads resets only for the source and accounts refused for capacity, by the model rule (K19)', async () => {
    const f = setup();
    f.sessions.setLaunchOptions(f.session.id, { model: 'fable', effort: null });
    const directory = join(f.home, 'third');
    mkdirSync(directory);
    const third = f.accounts.create({
      profile_id: f.profile.id,
      agent_type: 'runtime-test',
      label: 'third',
      config_dir: directory,
      skip_permissions_default: false,
    });
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_eligible',
      model: 'Fable',
      candidates: [
        candidate(f.target.id, 'recently_limited', 5),
        candidate(third.id, 'logged_out', null),
      ],
    });
    // The logged out account's reset would be earliest, but a reset cannot sign it in.
    f.resets.set(third.id, NOW + MINUTE);
    f.resets.set(f.target.id, NOW + 3 * HOUR);
    const limit = f.limit();
    await f.start({ limitModel: async () => 'Fable' }).flush();
    expect(f.deps.resetTime.mock.calls.map(([id]) => id).sort()).toEqual(
      [f.account!.id, f.target.id].sort(),
    );
    for (const [, scope] of f.deps.resetTime.mock.calls)
      expect(scope).toEqual({ model: 'fable', limitModel: 'Fable' });
    expect(f.entry(limit)).toMatchObject({
      reset_at: iso(NOW + 3 * HOUR),
      agent_model: 'fable',
      limit_model: 'Fable',
    });
  });

  it('stores nothing when no reset is known, and promises nothing', async () => {
    const f = setup();
    const limit = f.limit();
    await f.start().flush();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.entry(limit)).toBeNull();
    expect(f.notices[0]!.detail).toBe(
      'No other account is signed in with capacity left. Choose Continue on… to move it yourself.',
    );
    expect(f.armed()).toBeUndefined();
  });

  it('stores nothing for a refusal that a reset would not change', async () => {
    const f = setup();
    f.resets.set(f.account!.id, NOW + HOUR);
    f.limit();
    f.deps.preflight.mockResolvedValue(
      nothing({
        processes: [
          {
            pid: 42,
            kind: 'process',
            command: 'npm run dev',
            started_at: new Date(NOW - 10 * MINUTE).toISOString(),
            age_seconds: 600,
            terminal: 'agent',
          },
        ],
      }),
    );
    await f.start().flush();
    expect(f.pendingCount()).toBe(0);

    // Every other account would ask to trust the folder: no capacity question.
    const g = setup();
    g.resets.set(g.account!.id, NOW + HOUR);
    const limit = g.limit();
    g.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_trusted',
      candidates: [candidate(g.target.id, 'folder_trust', null)],
    });
    await g.start().flush();
    expect(g.decision(limit)?.outcome).toBe('no_target');
    expect(g.pendingCount()).toBe(0);
  });

  it('stores nothing with automatic continue off', async () => {
    const f = setup({});
    f.resets.set(f.account!.id, NOW + HOUR);
    const limit = f.limit();
    await f.start().flush();
    expect(f.decision(limit)?.outcome).toBe('disabled');
    expect(f.entry(limit)).toBeNull();
    expect(f.deps.resetTime).not.toHaveBeenCalled();
  });

  it('stores nothing for a reset past the weekly window or already passed', async () => {
    const f = setup();
    const { limit } = await held(f, REDECIDE_MAX_AHEAD_MS + MINUTE);
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.entry(limit)).toBeNull();
    expect(f.notices[0]!.detail).not.toMatch(/try again/);

    const g = setup();
    const passed = await held(g, -MINUTE);
    expect(g.entry(passed.limit)).toBeNull();

    // Exactly at the bound is still stored.
    const h = setup();
    const bound = await held(h, REDECIDE_MAX_AHEAD_MS);
    expect(h.entry(bound.limit)?.state).toBe('pending');
  });

  it('stores nothing once the bound of kept entries is reached', async () => {
    const f = setup();
    for (let i = 0; i < REDECISIONS_MAX; i++)
      expect(
        f.store.redecisions.insert(
          {
            runtimeId: `other-${i}`,
            limitId: randomUUID(),
            sessionId: f.session.id,
            accountId: f.account!.id,
            segmentId: 'segment',
            conversationId: null,
            agentSessionRef: null,
            agentModel: null,
            limitModel: null,
            eventMark: 0,
            resetAt: iso(NOW + HOUR),
            dueAt: iso(NOW + 2 * HOUR),
          },
          new Date(NOW),
        ),
      ).toBe(true);
    const { limit } = await held(f);
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.entry(limit)).toBeNull();
    expect(f.notices[0]!.detail).not.toMatch(/try again/);
  });

  it('names a reset on another day with its date', async () => {
    const f = setup();
    await held(f, 14 * HOUR);
    expect(f.notices[0]!.auto_continue_reason).toBe(
      'No other account is signed in with capacity left. Puddle will try again after the reset on 6 Dec at 02:00 UTC.',
    );
  });

  it('continues on the source once at the reset, without a switch or a notice', async () => {
    const f = setup();
    const { limit, coordinator } = await held(f);
    f.deps.continueSession.mockImplementation(async () => {
      // Consumed before anything acts.
      expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'source' });
    });
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.deps.sourceCapacity).toHaveBeenCalledTimes(1);
    // Usage kept from before the reset is read again (K13 review).
    expect(f.deps.sourceCapacity).toHaveBeenCalledWith(
      f.account!.id,
      { model: null, limitModel: null },
      NOW + HOUR,
    );
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    const [id, authorised, options] = f.deps.continueSession.mock.calls[0]!;
    expect(id).toBe(f.session.id);
    expect(authorised()).toBe(true);
    expect(options).toEqual({
      expectedPreflight: 'f'.repeat(64),
      prompt: 'Continue.',
      expectedAccount: f.account!.id,
      expectedRef: 'exact-ref',
      expectedModel: null,
    });
    expect(f.deps.migrate).not.toHaveBeenCalled();
    // The first decision's selection only: the source had reset.
    expect(f.deps.selectTarget).toHaveBeenCalledTimes(1);
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.notices).toHaveLength(1);

    // Never a second time, whatever wakes the coordinator.
    await coordinator.flush();
    f.tick(HOUR);
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.armed()).toBeUndefined();
  });

  it('switches when another account freed first, recorded as a switch that ran', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.deps.sourceCapacity.mockResolvedValue(candidate(f.account!.id, 'exhausted'));
    f.deps.selectTarget.mockResolvedValue(f.selected);
    f.deps.migrate.mockImplementation(async (_id, _target, _authorised, options) => {
      expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'switch' });
      expect(f.decision(limit)).toEqual({ outcome: 'switching', target_account_id: f.target.id });
      options.committed();
    });
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.deps.migrate.mock.calls[0]![1]).toBe(f.target.id);
    // The target is chosen by usage read after the reset (K13 review).
    expect(f.deps.selectTarget.mock.calls.at(-1)![1]).toMatchObject({ freshAfter: NOW + HOUR });
    expect(f.decision(limit)?.outcome).toBe('switched');
    expect(f.store.switchesSince(f.session.id, new Date(f.now() - MINUTE))).toBe(1);
    expect(f.notices).toHaveLength(1);
  });

  it('refuses a second time with the normal notice and stores nothing more', async () => {
    const f = setup();
    const { limit, coordinator } = await held(f);
    f.deps.sourceCapacity.mockResolvedValue(candidate(f.account!.id, 'exhausted'));
    // The readers know another reset: it must not be scheduled again.
    f.resets.set(f.account!.id, NOW + 3 * HOUR);
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.entry(limit)).toMatchObject({ state: 'refused' });
    expect(f.pendingCount()).toBe(0);
    expect(f.notices).toHaveLength(2);
    expect(f.notices[1]!.detail).toBe(
      'No other account is signed in with capacity left. Choose Continue on… to move it yourself.',
    );
    expect(f.armed()).toBeUndefined();
    await coordinator.flush();
    expect(f.notices).toHaveLength(2);
  });

  it('checks the guards, the continue message and the preflight again at the reset', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.deps.preflight.mockResolvedValue(nothing({ busy: true }));
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.entry(limit)?.state).toBe('refused');
    expect(f.notices.at(-1)!.detail).toMatch(/^A turn is still in progress\./);
    expect(f.deps.continueSession).not.toHaveBeenCalled();

    // A message that starts with a dash, written after the first decision as an
    // older host could have.
    const g = setup();
    const second = await held(g);
    g.db
      .prepare('UPDATE profiles SET settings = json_set(settings, ?, ?) WHERE id = ?')
      .run('$.autoContinueTemplate', '-p hi', g.profile.id);
    g.tick(HOUR + REDECIDE_MARGIN_MS);
    await g.fire();
    expect(g.entry(second.limit)?.state).toBe('refused');
    expect(g.notices.at(-1)!.detail).toMatch(/starts with "-"/);
    expect(g.deps.continueSession).not.toHaveBeenCalled();
    expect(g.deps.preflight).toHaveBeenCalledTimes(1);
  });

  it('refuses at the reset when the 30 minute guard or the daily cap holds', async () => {
    const f = setup();
    const { limit } = await held(f, 10 * MINUTE);
    // A switch that ran 5 minutes before the reset, recorded for this session.
    f.store.claim(
      {
        runtimeId: 'earlier',
        limitId: randomUUID(),
        sessionId: f.session.id,
        accountId: f.account!.id,
        source: 'hook',
        observedAt: iso(NOW),
      },
      'switched',
      f.target.id,
      new Date(NOW + 6 * MINUTE),
    );
    f.tick(10 * MINUTE + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.entry(limit)?.state).toBe('refused');
    expect(f.notices.at(-1)!.detail).toMatch(/already moved to another account in the last 30/);
    expect(f.deps.continueSession).not.toHaveBeenCalled();
  });

  it('waits for settled observations at the reset, but not past its bound', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.deps.ready.mockReturnValue(false);
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.entry(limit)?.state).toBe('pending');
    // Waiting rides the existing wait poll: the due timer is not re-armed at once.
    expect(f.armed()).toBeUndefined();
    await waitOut(f);
    expect(f.entry(limit)?.state).toBe('refused');
    expect(f.notices.at(-1)!.detail).toBe(
      'Puddle could not check the session after the reset, so it did not continue it. Choose Continue on… to move it yourself.',
    );
    expect(f.deps.continueSession).not.toHaveBeenCalled();
  });
});

describe('owner activity cancels a second decision (K13)', () => {
  async function cancelledAtFire(f: Fixture, limit: RuntimeLimit) {
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.coordinator!.flush();
    expect(f.entry(limit)?.state).toBe('cancelled');
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.deps.sourceCapacity).not.toHaveBeenCalled();
    expect(f.deps.preflight).toHaveBeenCalledTimes(1);
  }

  /** The notices that took back the promised retry (K13 review). */
  const withdrawals = (f: Fixture) =>
    f.notices.filter((notice) => notice.title === WITHDRAWN_TITLE);

  /** The one notice that took back the promise, for `reason`, with the manual action offered. */
  function saidWithdrawn(f: Fixture, reason: WithdrawnReason) {
    expect(withdrawals(f)).toHaveLength(1);
    expect(withdrawals(f)[0]).toMatchObject({
      level: 'warning',
      session: f.session.id,
      detail: `${withdrawn(reason)} Choose Continue on… to move it yourself.`,
      // The chat's limit banner shows this instead of the promise.
      auto_continue_reason: withdrawn(reason),
    });
    expect(withdrawn(reason)).not.toMatch(/will try again/);
  }

  it('cancels at once, durably, on typing in any of its terminals, and says so', async () => {
    const f = setup();
    const { limit } = await held(f);
    // Focus reports and device replies are not typing.
    f.activity.input(f.session.id, '\x1b[I');
    f.activity.input(f.session.id, '\x1b[O');
    f.activity.input(f.session.id, '\x1b[12;40R');
    expect(f.entry(limit)?.state).toBe('pending');
    expect(withdrawals(f)).toHaveLength(0);
    // `git status` in the session's extra shell tab: the limit still shows.
    f.activity.input(f.session.id, 'git status\r');
    expect(f.entry(limit)).toMatchObject({ state: 'cancelled', reason: 'input' });
    saidWithdrawn(f, 'input');
    // Said once: later typing finds nothing pending.
    f.activity.input(f.session.id, 'y');
    expect(f.notices).toHaveLength(2);
    // A restart forgets nothing: the row says it.
    f.coordinator!.close();
    f.start();
    await cancelledAtFire(f, limit);
    expect(f.notices).toHaveLength(2);
  });

  it('cancels on a resume, a stop, an archive or a switch by hand, even recorded while it was not listening', async () => {
    for (const [use, said] of [
      [(f: Fixture) => f.events.record(f.session.id, 'resumed', { was_interrupted: false }), true],
      [
        (f: Fixture) => {
          f.runtimes.requestStop(f.binding.runtime_id, f.session.id, f.binding.active_segment_id!);
          f.events.record(f.session.id, 'killed');
        },
        // A stop request hides the limit: the banner shows no promise.
        false,
      ],
      [(f: Fixture) => f.events.record(f.session.id, 'killed'), true],
      [
        (f: Fixture) => {
          f.sessions.setStatus(f.session.id, 'archived');
          f.events.record(f.session.id, 'archived');
        },
        false,
      ],
      [
        (f: Fixture) =>
          f.events.record(f.session.id, 'migrated', { from_account: 1, to_account: 2 }),
        true,
      ],
    ] as const) {
      const f = setup();
      const { limit } = await held(f);
      // The listener is gone, as across a restart: the durable check still holds.
      f.activity.close();
      use(f);
      expect(f.entry(limit)?.state).toBe('pending');
      await cancelledAtFire(f, limit);
      if (said) saidWithdrawn(f, 'changed');
      else expect(withdrawals(f)).toHaveLength(0);
    }
  });

  it('cancels a pending entry as soon as such an event is recorded, and says so', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.events.record(f.session.id, 'resumed', { was_interrupted: false });
    await Promise.resolve();
    expect(f.entry(limit)).toMatchObject({ state: 'cancelled', reason: 'event' });
    saidWithdrawn(f, 'event');
  });

  it('says nothing more when the limit no longer shows', async () => {
    const f = setup();
    const { limit } = await held(f);
    // A new turn cleared the limit: the banner, and its promise, are gone.
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
    f.activity.input(f.session.id, 'y');
    await cancelledAtFire(f, limit);
    expect(f.notices).toHaveLength(1);
  });

  it('says so when a session it cannot read is refused at the late bound', async () => {
    const f = setup();
    const { limit } = await held(f);
    const settings = vi.spyOn(f.profiles, 'getSettings').mockImplementation(() => {
      throw new Error('unreadable');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.entry(limit)?.state).toBe('pending');
    await waitOut(f);
    expect(f.entry(limit)).toMatchObject({ state: 'refused', reason: 'unreadable' });
    saidWithdrawn(f, 'unreadable');
    settings.mockRestore();
    warn.mockRestore();
  });

  it('is not cancelled by what happens without the owner', async () => {
    const f = setup();
    const { limit } = await held(f);
    // The agent ends by itself at its limit.
    f.events.record(f.session.id, 'exited');
    f.sessions.setStatus(f.session.id, 'exited');
    f.db
      .prepare("UPDATE runtime_bindings SET state = 'exited' WHERE runtime_id = ?")
      .run(f.binding.runtime_id);
    await Promise.resolve();
    expect(f.entry(limit)?.state).toBe('pending');
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('cancels on a new turn, a changed conversation, model or status', async () => {
    for (const [use, said] of [
      // A new turn clears the limit, and with it the banner's promise.
      [
        (f: Fixture) => f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null),
        false,
      ],
      [(f: Fixture) => f.sessions.setAgentSessionRef(f.session.id, 'another-ref'), true],
      [
        (f: Fixture) => f.sessions.setLaunchOptions(f.session.id, { model: 'haiku', effort: null }),
        true,
      ],
      [(f: Fixture) => f.sessions.setStatus(f.session.id, 'running'), true],
    ] as const) {
      const f = setup();
      const { limit } = await held(f);
      use(f);
      await cancelledAtFire(f, limit);
      if (said) saidWithdrawn(f, 'changed');
      else expect(withdrawals(f)).toHaveLength(0);
    }
  });

  it('cancels at the reset on a turn added to the conversation outside Puddle, and says so (K13 review)', async () => {
    const f = setup();
    const { limit } = await held(f);
    const storedAt = Date.parse(f.entry(limit)!.stored_at);
    // The owner went on with `claude --resume` in his own terminal.
    f.deps.conversationActivity.mockResolvedValue('new');
    await cancelledAtFire(f, limit);
    expect(f.entry(limit)?.reason).toBe('conversation');
    expect(f.deps.conversationActivity).toHaveBeenCalledTimes(1);
    expect(f.deps.conversationActivity).toHaveBeenCalledWith(f.session.id, storedAt);
    saidWithdrawn(f, 'conversation');
  });

  it('goes on at the reset when the conversation says nothing new or cannot say (K13 review)', async () => {
    for (const read of [
      async () => 'none' as const,
      async () => 'unknown' as const,
      async () => {
        throw new Error('unreadable');
      },
    ]) {
      const f = setup();
      const { limit } = await held(f);
      f.deps.conversationActivity.mockImplementation(read);
      f.tick(HOUR + REDECIDE_MARGIN_MS);
      await f.fire();
      expect(f.deps.conversationActivity).toHaveBeenCalledTimes(1);
      expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
      expect(f.entry(limit)?.state).toBe('consumed');
    }
  });

  it('cancels when automatic continue is turned off, says so, and turning it on again revives nothing', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.profiles.patchSettings(f.profile.id, { autoContinue: false });
    expect(f.entry(limit)).toMatchObject({ state: 'cancelled', reason: 'disabled' });
    saidWithdrawn(f, 'disabled');
    f.profiles.patchSettings(f.profile.id, { autoContinue: true });
    await cancelledAtFire(f, limit);
    expect(f.notices).toHaveLength(2);

    // A setting changed without the hook (another writer) is read at the reset.
    const g = setup();
    const second = await held(g);
    g.db
      .prepare('UPDATE profiles SET settings = json_set(settings, ?, json(?)) WHERE id = ?')
      .run('$.autoContinue', 'false', g.profile.id);
    await cancelledAtFire(g, second.limit);
    saidWithdrawn(g, 'disabled');
  });

  it("keeps its authority through the act's own events, and loses it to the owner's typing", async () => {
    const f = setup();
    await held(f);
    const seen: boolean[] = [];
    f.deps.continueSession.mockImplementation(async (id, authorised) => {
      // The stop and the resume record events, as the real continue does.
      f.events.record(id, 'killed');
      await Promise.resolve();
      seen.push(authorised());
      f.events.record(id, 'resumed', { was_interrupted: false });
      await Promise.resolve();
      seen.push(authorised());
      f.activity.input(id, 'x');
      seen.push(authorised());
    });
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(seen).toEqual([true, true, false]);
    // After the act, the session's events are the owner's again.
    f.tick(MINUTE);
    f.events.record(f.session.id, 'killed');
    expect(f.activity.since(f.session.id, f.now())).toBe(true);
  });

  it('withdraws authority from the act when the owner types after it was consumed', async () => {
    const f = setup();
    await held(f);
    let authorisedAfterTyping: boolean | undefined;
    f.deps.continueSession.mockImplementation(async (id, authorised) => {
      f.activity.input(id, 'h');
      authorisedAfterTyping = authorised();
      throw new Error('upstream_expired');
    });
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(authorisedAfterTyping).toBe(false);
    // The owner took over: no notice about it.
    expect(f.notices).toHaveLength(1);
  });

  it('stores nothing when the owner typed after the limit, before the decision', async () => {
    const f = setup();
    f.resets.set(f.account!.id, NOW + HOUR);
    const limit = f.limit('hook', MINUTE);
    f.activity.input(f.session.id, 'draft');
    await f.start().flush();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.entry(limit)).toBeNull();
  });
});

describe('a second decision across restarts and maintenance (K13)', () => {
  it('fires once after a restart before its due time', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.coordinator!.close();
    expect(f.armed()).toBeUndefined();
    f.tick(10 * MINUTE);
    await f.start().flush();
    expect(f.armed()?.ms).toBe(50 * MINUTE + REDECIDE_MARGIN_MS);
    f.tick(50 * MINUTE + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.entry(limit)?.state).toBe('consumed');
  });

  it('fires once after a restart past its due time', async () => {
    const f = setup();
    await held(f);
    f.coordinator!.close();
    f.tick(3 * HOUR);
    const restarted = f.start();
    await restarted.flush();
    await restarted.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('waits for settled observations after a restart long past the reset, up to its bound (K13 review)', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.coordinator!.close();
    // Back three hours later, while the reconciler's first refresh still runs.
    f.tick(3 * HOUR);
    f.deps.ready.mockReturnValue(false);
    const restarted = f.start();
    await restarted.flush();
    expect(f.entry(limit)?.state).toBe('pending');
    f.tick(REDECIDE_LATE_MS - MINUTE);
    await restarted.flush();
    expect(f.entry(limit)?.state).toBe('pending');
    // Settled within the bound counted from this boot: it continues once.
    f.deps.ready.mockReturnValue(true);
    await restarted.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.entry(limit)?.state).toBe('consumed');
  });

  it('refuses after a restart long past the reset once the bound from this boot passes (K13 review)', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.coordinator!.close();
    f.tick(3 * HOUR);
    f.deps.ready.mockReturnValue(false);
    await f.start().flush();
    await waitOut(f);
    expect(f.entry(limit)?.state).toBe('refused');
    expect(f.deps.continueSession).not.toHaveBeenCalled();
  });

  it('waits again after the host slept through the wait (K13 review)', async () => {
    const f = setup();
    const { limit, coordinator } = await held(f);
    f.deps.ready.mockReturnValue(false);
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    f.tick(MINUTE);
    await coordinator.flush();
    expect(f.entry(limit)?.state).toBe('pending');
    // Asleep for two hours: no pass ran, so nothing could settle meanwhile.
    f.tick(2 * HOUR);
    await coordinator.flush();
    expect(f.entry(limit)?.state).toBe('pending');
    f.deps.ready.mockReturnValue(true);
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('never fires a consumed entry again after a restart, whatever its reply', async () => {
    const f = setup();
    const { limit } = await held(f);
    // The daemon dies during the act: the call never settles.
    f.deps.continueSession.mockImplementation(() => new Promise(() => {}));
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    const timer = f.armed()!;
    timer.cleared = true;
    timer.fire();
    await vi.waitFor(() => expect(f.deps.continueSession).toHaveBeenCalledTimes(1));
    f.coordinator!.close();
    const restarted = f.start();
    await restarted.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.entry(limit)?.state).toBe('consumed');
    expect(f.armed()).toBeUndefined();
  });

  it('keeps no timer while paused or closed, and arms it again on release', async () => {
    const f = setup();
    const { coordinator } = await held(f);
    expect(f.armed()).toBeDefined();
    const hold = coordinator.pause();
    await hold.drain(1_000);
    expect(f.armed()).toBeUndefined();
    hold.release();
    await coordinator.flush();
    expect(f.armed()?.ms).toBe(HOUR + REDECIDE_MARGIN_MS);
    coordinator.close();
    expect(f.armed()).toBeUndefined();
  });

  it('keeps the refusal its second decision checks when older claims are pruned', async () => {
    const f = setup();
    const { limit } = await held(f, 3 * 24 * HOUR);
    // A claim decided two and a half days later prunes claims older than two days.
    f.store.claim(
      {
        runtimeId: 'later',
        limitId: randomUUID(),
        sessionId: f.session.id,
        accountId: f.account!.id,
        source: 'hook',
        observedAt: iso(NOW),
      },
      'expired',
      null,
      new Date(NOW + 60 * HOUR),
    );
    expect(f.decision(limit)?.outcome).toBe('no_target');
    f.tick(3 * 24 * HOUR + REDECIDE_MARGIN_MS);
    await f.fire();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('arms the timer again for an entry that falls due while a pass runs', async () => {
    const f = setup();
    const { limit } = await held(f);
    // The host timer fires a millisecond early by the wall clock, and the clock
    // passes the due time while the pass it started is still running.
    const pending = f.store.pending.bind(f.store);
    const late = vi.spyOn(f.store, 'pending').mockImplementation((after) => {
      f.tick(2);
      return pending(after);
    });
    f.tick(HOUR + REDECIDE_MARGIN_MS - 1);
    await f.fire();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.entry(limit)?.state).toBe('pending');
    // Due now: the timer is armed again at once, so the retry is not missed.
    expect(f.armed()?.ms).toBe(0);
    late.mockRestore();
    await f.fire();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.entry(limit)?.state).toBe('consumed');
  });

  it('keeps one timer for the earliest entry, not one per entry', async () => {
    const f = setup();
    const { coordinator } = await held(f, 2 * HOUR);
    f.store.redecisions.insert(
      {
        runtimeId: 'other',
        limitId: randomUUID(),
        sessionId: f.session.id,
        accountId: f.account!.id,
        segmentId: 'segment',
        conversationId: null,
        agentSessionRef: null,
        agentModel: null,
        limitModel: null,
        eventMark: 0,
        resetAt: iso(NOW + 30 * MINUTE),
        dueAt: iso(NOW + 30 * MINUTE),
      },
      new Date(NOW),
    );
    await coordinator.flush();
    expect(f.armed()?.ms).toBe(30 * MINUTE);
  });
});

/**
 * A second decision whose owner a reboot took (account switching K26.9, R2).
 * The reconciler's reboot mark is the proof that the agent's processes ended.
 * A new coordinator on the same database stands for the restarted daemon.
 */
describe('a second decision across a restart (K26.9)', () => {
  function reboot(f: Fixture, how: { mark?: boolean; signal?: boolean } = {}) {
    f.db
      .prepare(
        'UPDATE runtime_bindings SET state = ?, reboot_resume_boot_id = ? WHERE runtime_id = ?',
      )
      .run(
        how.signal ? 'exited' : 'interrupted',
        how.mark === false ? null : 'old-boot',
        f.binding.runtime_id,
      );
    f.sessions.setStatus(f.session.id, 'interrupted');
    if (!how.signal) f.events.record(f.session.id, 'interrupted', { reason: 'runtime_owner_lost' });
  }

  function restart(f: Fixture) {
    f.coordinator?.close();
    return f.start();
  }

  const mark = (f: Fixture) =>
    (
      f.db
        .prepare('SELECT reboot_resume_boot_id AS mark FROM runtime_bindings WHERE runtime_id = ?')
        .get(f.binding.runtime_id) as { mark: string | null }
    ).mark;

  it('continues a held chat once at boot when its reset passed while the computer was off', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    const coordinator = restart(f);
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.deps.continueSession.mock.calls[0]![2]).toMatchObject({
      expectedAccount: f.account!.id,
      expectedRef: 'exact-ref',
      prompt: 'Continue.',
    });
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'source' });
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('keeps holding a chat whose reset is still ahead, then acts at the reset', async () => {
    const f = setup();
    const { limit } = await held(f, 3 * HOUR);
    reboot(f);
    f.tick(HOUR);
    const coordinator = restart(f);
    await coordinator.flush();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.entry(limit)?.state).toBe('pending');
    expect(mark(f)).toBe('old-boot');
    f.tick(2 * HOUR + REDECIDE_MARGIN_MS);
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('moves a held chat at boot to an account that gained capacity', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    f.deps.sourceCapacity.mockResolvedValue(candidate(f.account!.id, 'exhausted'));
    f.deps.selectTarget.mockResolvedValue(f.selected);
    await restart(f).flush();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.deps.migrate.mock.calls[0]![1]).toBe(f.target.id);
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'switch' });
  });

  // Second check, restarts finding 1: a consumed entry whose act is refused
  // before any launch leaves the chat stopped for the owner's Resume. Its
  // reboot mark goes with it, so neither this boot's mark loop nor a later
  // boot resumes the chat into the account at its limit (K26.9, K26.24).
  it('clears the reboot mark when a consumed continue on the source launches nothing', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    f.deps.continueSession.mockRejectedValueOnce(
      ApiError.conflict('migration_review_changed', 'The review changed.'),
    );
    await restart(f).flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'source' });
    expect(mark(f)).toBeNull();
  });

  it('clears the reboot mark when a consumed move is refused before it launches', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    f.deps.sourceCapacity.mockResolvedValue(candidate(f.account!.id, 'exhausted'));
    f.deps.selectTarget.mockResolvedValue(f.selected);
    f.deps.migrate.mockRejectedValueOnce(
      ApiError.conflict('migration_review_changed', 'The review changed.'),
    );
    await restart(f).flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'switch' });
    expect(mark(f)).toBeNull();
  });

  it('keeps the reboot mark when the daemon closes during the act', async () => {
    const f = setup();
    await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    const coordinator = restart(f);
    f.deps.continueSession.mockImplementationOnce(async () => {
      coordinator.close();
      throw new ApiError(503, 'host_maintenance', 'Runtime launcher is closing');
    });
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(mark(f)).toBe('old-boot');
  });

  // Final check, finding 1: a daemon closing while a consumed act runs, before
  // it wrote a switch record or launched anything, leaves nothing for the next
  // boot to finish. The entry goes back to pending, with the refusal it checks,
  // so the next boot holds the chat and decides once more under every check,
  // and never resumes it with the restart note (K26.30).
  async function nextBoot(f: Fixture) {
    const coordinator = restart(f);
    const resumes: Array<{ id: string; options: unknown }> = [];
    await runBootPass({
      runtimes: f.runtimes,
      service: {
        resume: (async (id: string, options?: unknown) => {
          resumes.push({ id, options });
          return {};
        }) as never,
      },
      hostBootId: 'new-boot',
      autoResume: true,
      interrupted: [],
      autoResumeIds: () =>
        f.sessions.get(f.session.id).status === 'interrupted' ? [f.session.id] : [],
      decide: () => coordinator.decideAtBoot(0),
      held: (id) => f.store.redecisions.hasPending(id),
      warn: () => {},
    });
    return resumes;
  }

  it('decides again at the next boot when the daemon closes before a continue on the source records anything', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    const coordinator = restart(f);
    f.deps.continueSession.mockImplementationOnce(async () => {
      coordinator.close();
      throw new ApiError(503, 'upstream_expired', 'The daemon is closing');
    });
    await coordinator.flush();
    expect(f.entry(limit)?.state).toBe('pending');
    expect(mark(f)).toBe('old-boot');
    f.deps.continueSession.mockImplementationOnce(async (id) => {
      f.sessions.setStatus(id, 'running');
    });
    const resumes = await nextBoot(f);
    expect(resumes).toEqual([]);
    expect(f.deps.continueSession).toHaveBeenCalledTimes(2);
    expect(f.deps.continueSession.mock.calls[1]![2]).toMatchObject({
      expectedAccount: f.account!.id,
      expectedRef: 'exact-ref',
      prompt: 'Continue.',
    });
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'source' });
  });

  it('decides again at the next boot when the daemon closes before a move records anything', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    f.deps.sourceCapacity.mockResolvedValue(candidate(f.account!.id, 'exhausted'));
    f.deps.selectTarget.mockResolvedValue(f.selected);
    const coordinator = restart(f);
    f.deps.migrate.mockImplementationOnce(async () => {
      coordinator.close();
      throw new ApiError(503, 'upstream_expired', 'The daemon is closing');
    });
    await coordinator.flush();
    expect(f.entry(limit)?.state).toBe('pending');
    expect(f.decision(limit)).toMatchObject({ outcome: 'no_target' });
    expect(mark(f)).toBe('old-boot');
    f.deps.migrate.mockImplementationOnce(async (id) => {
      f.sessions.setStatus(id, 'running');
    });
    const resumes = await nextBoot(f);
    expect(resumes).toEqual([]);
    expect(f.deps.migrate).toHaveBeenCalledTimes(2);
    expect(f.deps.migrate.mock.calls[1]![1]).toBe(f.target.id);
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'switch' });
    expect(f.decision(limit)).toMatchObject({ outcome: 'switched' });
  });

  it('keeps a consumed entry consumed when its act recorded a switch before the daemon closed', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    const coordinator = restart(f);
    f.deps.continueSession.mockImplementationOnce(async (id) => {
      f.sessions.recordSwitch(
        id,
        JSON.stringify({
          runtime: f.binding.runtime_id,
          ref: 'exact-ref',
          from: f.account!.id,
          to: f.account!.id,
          mark: 0,
          at: new Date(f.now()).toISOString(),
        }),
        'Continue.',
      );
      coordinator.close();
      throw new ApiError(503, 'upstream_expired', 'The daemon is closing');
    });
    await coordinator.flush();
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'source' });
  });

  it('keeps a consumed entry consumed when Shut down closes the daemon during its act', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    const coordinator = restart(f);
    f.deps.continueSession.mockImplementationOnce(async () => {
      coordinator.shutDown();
      coordinator.close();
      throw new ApiError(503, 'upstream_expired', 'The daemon is closing');
    });
    await coordinator.flush();
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'source' });
    // Sessions stay stopped after Shut down (K26.16, K26.32): the hold's
    // reboot mark goes too, so the next start's mark loop resumes nothing.
    expect(mark(f)).toBeNull();
    expect(f.runtimes.rebootResumeCandidates('new-boot')).toEqual([]);
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('continues a held chat whose owner stopped for a signal with an extra shell open', async () => {
    const f = setup();
    await held(f);
    reboot(f, { signal: true });
    // The owner's final journal ends each shell, recorded at boot.
    f.events.record(f.session.id, 'runtime_shell_exited', { term: 'shell-1' });
    f.tick(2 * HOUR);
    await restart(f).flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  // Check finding 5: the reconciler records the final journal's shell exits
  // before it writes the reboot mark, in one transaction. The exit is read
  // again after that commit, so it is not taken for the owner's use.
  it('keeps a held chat whose shell exit was recorded before its reboot mark', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.db.transaction(() => {
      f.events.record(f.session.id, 'runtime_shell_exited', { term: 'shell-1' });
      reboot(f, { signal: true });
    })();
    await Promise.resolve();
    expect(f.entry(limit)?.state).toBe('pending');
    f.tick(2 * HOUR);
    await restart(f).flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  // Check finding 7 (K26.18): nothing acts on an owner that stopped for a
  // signal this boot, while the computer shuts down.
  it('waits at the reset while its owner stopped for a signal this boot', async () => {
    const f = setup();
    const { limit } = await held(f);
    f.db
      .prepare("UPDATE runtime_bindings SET state = 'exited' WHERE runtime_id = ?")
      .run(f.binding.runtime_id);
    f.sessions.setStatus(f.session.id, 'exited');
    f.tick(HOUR + REDECIDE_MARGIN_MS);
    f.coordinator?.close();
    const waiting = f.start({ signalShutdown: () => true });
    await waiting.flush();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.entry(limit)?.state).toBe('pending');
  });

  it('withdraws a held chat the owner resumed across the restart', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.events.record(f.session.id, 'resumed', { was_interrupted: true });
    f.tick(2 * HOUR);
    await restart(f).flush();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.entry(limit)?.state).toBe('cancelled');
  });

  it('cancels, as before, a held chat whose owner crashed without a reboot', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f, { mark: false });
    f.tick(2 * HOUR);
    await restart(f).flush();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.entry(limit)).toMatchObject({ state: 'cancelled', reason: 'changed' });
  });

  // Check finding 3 (R3): a limit a reboot left, with no account free and the
  // source's reset passed while the computer was off, continues on the source
  // with the continue message, under the second decision's checks.
  it('continues a rebooted limit on the source once when its reset passed while off', async () => {
    const f = setup();
    const limit = f.limit('hook', MINUTE);
    f.resets.set(f.account!.id, NOW + 30 * MINUTE);
    reboot(f);
    f.tick(2 * HOUR);
    const coordinator = f.start();
    await coordinator.flush();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.entry(limit)).toMatchObject({
      state: 'pending',
      reset_at: iso(NOW + 30 * MINUTE),
      due_at: iso(NOW + 2 * HOUR),
    });
    expect(f.notices.at(-1)!.detail).toContain('passed');
    expect(mark(f)).toBe('old-boot');
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
    expect(f.deps.continueSession.mock.calls[0]![2]).toMatchObject({
      expectedAccount: f.account!.id,
      expectedRef: 'exact-ref',
      prompt: 'Continue.',
    });
    expect(f.entry(limit)).toMatchObject({ state: 'consumed', action: 'source' });
    await coordinator.flush();
    expect(f.deps.continueSession).toHaveBeenCalledTimes(1);
  });

  it('stores nothing due at once for a live owner whose source reset has passed', async () => {
    const f = setup();
    const limit = f.limit('hook');
    f.resets.set(f.account!.id, NOW - MINUTE);
    await f.start().flush();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.entry(limit)).toBeNull();
  });

  // Check finding 4: Shut down keeps sessions stopped, so it withdraws a held
  // decision durably, with its notice, and the next start continues nothing.
  it('withdraws a reboot-held decision at Shut down, so the next start does not continue it', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    const coordinator = restart(f);
    await coordinator.flush();
    const before = f.notices.length;
    coordinator.shutDown();
    expect(f.entry(limit)).toMatchObject({ state: 'cancelled', reason: 'shutdown' });
    expect(f.notices.slice(before)).toMatchObject([
      { title: WITHDRAWN_TITLE, auto_continue_reason: withdrawn('shutdown') },
    ]);
    expect(mark(f)).toBeNull();
    f.tick(2 * HOUR);
    await restart(f).flush();
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.deps.migrate).not.toHaveBeenCalled();
  });

  // The notice is read before the hold's mark is cleared, so a reboot-held
  // entry the setting withdraws still says so (check finding 2's notice).
  it('tells a reboot-held session when turning automatic continue off withdraws it', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    restart(f);
    const before = f.notices.length;
    f.profiles.patchSettings(f.profile.id, { autoContinue: false });
    expect(f.entry(limit)?.state).toBe('cancelled');
    expect(f.notices.slice(before)).toMatchObject([
      { auto_continue_reason: withdrawn('disabled') },
    ]);
  });

  it('clears the reboot mark when the held decision ends without a launch', async () => {
    const f = setup();
    const { limit } = await held(f);
    reboot(f);
    f.tick(2 * HOUR);
    f.deps.sourceCapacity.mockResolvedValue(candidate(f.account!.id, 'exhausted'));
    await restart(f).flush();
    expect(f.entry(limit)?.state).toBe('refused');
    expect(f.deps.continueSession).not.toHaveBeenCalled();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    // No later boot resumes it into the account at its limit.
    expect(mark(f)).toBeNull();
  });
});

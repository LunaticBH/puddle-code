import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MigrationPreflight, RuntimeLimit, RuntimeState } from '@puddle/shared';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { AutoContinueStore } from '../../../src/db/stores/auto-continue.js';
import { ApiError } from '../../../src/http/errors.js';
import {
  AutoContinue,
  LIMIT_MAX_AGE_MS,
  type AutoContinueDeps,
} from '../../../src/sessions/migration/auto-continue.js';
import { computeMigrationPreflight } from '../../../src/sessions/migration/preflight.js';
import { resumeOnSource } from '../../../src/sessions/migration/stay.js';
import { windowsContinueRefusal } from '../../../src/sessions/migration/windows-continue.js';
import { windowsProcessRows } from '../../../src/sessions/migration/windows-processes.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import type { ContinueTargetSelection } from '../../../src/sessions/migration/target.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * The auto-continue coordinator (SPEC §5, "Auto-continue") against a real
 * database: limits come from `runtime_limits` through the reconciler's store,
 * the claims are migration 054's table. Target selection, the preflight and the
 * migration are injected, since each has its own tests.
 */

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-05T12:00:00.000Z');

type Fixture = ReturnType<typeof setup>;
const open: Fixture[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) {
    f.coordinator?.close();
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
  f.sessions.setStatus(f.session.id, 'waiting_input');
  const store = new AutoContinueStore(f.db);
  const notices: NoticeEvent[] = [];
  let clock = NOW;
  const selected: ContinueTargetSelection = {
    target: {
      account_id: target.id,
      outcome: 'selected',
      remaining_percentage: 80,
      usage_source: 'usage',
    },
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
    selectTarget: vi.fn(async (_id: number, _options: { skipPermissions: boolean }) => selected),
    preflight: vi.fn(async (_id: string) => nothing()),
    migrate: vi.fn<AutoContinueDeps['migrate']>(async () => {}),
    notice: (event: NoticeEvent) => notices.push(event),
    now: () => clock,
    pollMs: 60_000,
  } satisfies AutoContinueDeps;
  const fixture = {
    ...f,
    accounts,
    target,
    store,
    notices,
    deps,
    coordinator: null as AutoContinue | null,
    tick: (ms: number) => {
      clock += ms;
    },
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
    start(overrides: Partial<AutoContinueDeps> = {}) {
      fixture.coordinator = new AutoContinue({ ...deps, ...overrides });
      return fixture.coordinator;
    },
    decision: (limit: RuntimeLimit) =>
      store.outcome({ runtimeId: f.binding.runtime_id, limitId: limit.id }),
  };
  open.push(fixture);
  return fixture;
}

describe('auto-continue coordinator', () => {
  it('is off by default and decides the limit without switching', async () => {
    const f = setup({});
    expect(f.profiles.getSettings(f.profile.id).autoContinue).toBe(false);
    const limit = f.limit();
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.deps.selectTarget).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('disabled');
    expect(f.notices).toEqual([]);
  });

  it('moves a limited session to the selected account with the continue message', async () => {
    const f = setup();
    const limit = f.limit();
    f.deps.migrate.mockImplementation(async () => {
      // The claim is durable before the migration starts.
      expect(f.decision(limit)).toEqual({ outcome: 'switching', target_account_id: f.target.id });
    });
    await f.start().flush();
    expect(f.deps.selectTarget).toHaveBeenCalledWith(f.account!.id, {
      skipPermissions: false,
      folder: f.session.worktree_path,
    });
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    const [id, target, authorised, options] = f.deps.migrate.mock.calls[0]!;
    expect(id).toBe(f.session.id);
    expect(target).toBe(f.target.id);
    expect(authorised()).toBe(true);
    expect(options).toEqual({
      expectedPreflight: 'f'.repeat(64),
      prompt: 'Continue.',
      refuseInterruption: true,
      keepPermissions: true,
      requireFolderTrust: true,
      // The model whose windows chose the target: none stored (K19 review).
      expectedModel: null,
      failed: expect.any(Function),
      // Marks the switch as one that ran, for the 30 minute guard (K13).
      committed: expect.any(Function),
    });
    expect(f.decision(limit)?.outcome).toBe('switched');
    expect(f.notices).toEqual([]);
  });

  it('sends the profile template, and no prompt when it is blank', async () => {
    const f = setup({ autoContinue: true, autoContinueTemplate: 'Keep going.' });
    f.limit();
    await f.start().flush();
    expect(f.deps.migrate.mock.calls[0]![3].prompt).toBe('Keep going.');

    const g = setup({ autoContinue: true, autoContinueTemplate: '  ' });
    g.limit();
    await g.start().flush();
    expect(g.deps.migrate.mock.calls[0]![3]).not.toHaveProperty('prompt');
  });

  it('sends the current default for a profile that stored the retired default text', async () => {
    // "Reset to default" saved the old default literally, as if it were the owner's own.
    const f = setup({
      autoContinue: true,
      autoContinueTemplate:
        'This session moved to another account because the previous one reached its usage limit. Continue from where you stopped.',
    });
    f.limit();
    await f.start().flush();
    expect(f.deps.migrate.mock.calls[0]![3].prompt).toBe('Continue.');
  });

  it('ignores a plain screen match and acts on stronger evidence that replaces it', async () => {
    const f = setup();
    f.limit('screen');
    const coordinator = f.start();
    await coordinator.flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.deps.preflight).not.toHaveBeenCalled();
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM auto_continue_attempts').get()).toEqual({
      n: 0,
    });

    const hook = f.limit('hook');
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.decision(hook)?.outcome).toBe('switched');
  });

  it('acts on a status row match', async () => {
    const f = setup();
    f.limit('status_row');
    await f.start().flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
  });

  it('waits while the limited turn is still running, then switches once it waits for input', async () => {
    const f = setup();
    f.sessions.setStatus(f.session.id, 'running');
    const limit = f.limit();
    const coordinator = f.start();
    await coordinator.flush();
    expect(f.deps.preflight).not.toHaveBeenCalled();
    expect(f.decision(limit)).toBeNull();

    f.sessions.setStatus(f.session.id, 'waiting_input');
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
  });

  it('also switches a session whose agent exited after the limit', async () => {
    const f = setup();
    f.sessions.setStatus(f.session.id, 'exited');
    f.db
      .prepare("UPDATE runtime_bindings SET state = 'exited' WHERE runtime_id = ?")
      .run(f.binding.runtime_id);
    f.limit();
    await f.start().flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
  });

  it('waits while the preflight still sees a turn running', async () => {
    const f = setup();
    const limit = f.limit();
    f.deps.preflight.mockResolvedValueOnce(nothing({ busy: true }));
    const coordinator = f.start();
    await coordinator.flush();
    expect(f.decision(limit)).toBeNull();
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
  });

  it('refuses when the preflight lists a background command, with one notice', async () => {
    const f = setup();
    const limit = f.limit();
    f.deps.preflight.mockResolvedValue(
      nothing({
        processes: [
          { pid: 7, term: 'main', command: 'sleep 600', kind: 'process', elapsed_seconds: 1 },
          { pid: 8, term: 'main', command: 'node', kind: 'mcp', elapsed_seconds: 90 },
          { pid: 9, term: 'shell-1', command: 'make', kind: 'process', elapsed_seconds: 400 },
        ],
      }),
    );
    const coordinator = f.start();
    await coordinator.flush();
    await coordinator.flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.deps.selectTarget).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('blocked');
    expect(f.notices).toEqual([
      {
        level: 'warning',
        title: 'Auto-continue did not switch',
        detail:
          '2 background commands are still running. Switching would end them. Choose Continue on… to move it yourself.',
        auto_continue_reason: '2 background commands are still running. Switching would end them.',
        session: f.session.id,
      },
    ]);
  });

  it.each([
    ['unsupported_platform', /cannot list background processes on this platform/],
    ['inspection_failed', /could not check for background processes/],
    ['runtime_unavailable', /could not check for background processes/],
  ] as const)('refuses when the preflight answers %s, with one notice', async (reason, text) => {
    const f = setup();
    const limit = f.limit();
    f.deps.preflight.mockResolvedValue(nothing({ processes: null, reason }));
    const coordinator = f.start();
    await coordinator.flush();
    await coordinator.flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('blocked');
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]!.detail).toMatch(text);
  });

  it('refuses entries past the list bound, whose kind is unknown', async () => {
    const f = setup();
    f.limit();
    f.deps.preflight.mockResolvedValue(nothing({ omitted: 3 }));
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.notices[0]!.detail).toMatch(/^3 background commands are still running/);
  });

  it('claims before acting, so a restart does not switch twice', async () => {
    const f = setup();
    const limit = f.limit();
    // The daemon dies during the migration: the call never settles.
    f.deps.migrate.mockImplementation(() => new Promise(() => {}));
    const first = f.start();
    void first.flush();
    await vi.waitFor(() => expect(f.deps.migrate).toHaveBeenCalledTimes(1));
    first.close();

    const restarted = f.start();
    await restarted.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.decision(limit)?.outcome).toBe('switching');
    expect(f.notices).toEqual([]);
  });

  it('allows one automatic switch per session per 30 minutes', async () => {
    const f = setup();
    f.limit();
    const coordinator = f.start();
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);

    f.tick(20 * MINUTE);
    const second = f.limit();
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.decision(second)?.outcome).toBe('guard_interval');
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]!.detail).toMatch(/already moved to another account in the last 30 minutes/);

    f.tick(11 * MINUTE);
    f.limit();
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(2);
  });

  it('counts toward the 30 minute guard only a switch that ran, never one refused before it stopped anything (K13)', async () => {
    const f = setup();
    const coordinator = f.start();
    // The migration refused before anything stopped: it never marked itself as run.
    f.deps.migrate.mockRejectedValueOnce(
      ApiError.conflict('migration_review_changed', 'What the switch would interrupt changed.'),
    );
    const first = f.limit();
    await coordinator.flush();
    expect(f.decision(first)?.outcome).toBe('failed');
    expect(f.store.switchesSince(f.session.id, new Date(0))).toBe(0);

    // Ten minutes later the next limit is not refused by the guard. This switch
    // stops the source and then fails: it ran.
    f.tick(10 * MINUTE);
    const second = f.limit();
    f.deps.migrate.mockImplementationOnce(async (_id, _target, _authorised, options) => {
      options.committed();
      throw ApiError.conflict(
        'session_changed',
        'The session or account changed during migration.',
      );
    });
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(2);
    expect(f.decision(second)?.outcome).toBe('failed');
    expect(f.store.switchesSince(f.session.id, new Date(0))).toBe(1);

    f.tick(10 * MINUTE);
    const third = f.limit();
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(2);
    expect(f.decision(third)?.outcome).toBe('guard_interval');
    // Refusals still count toward the daily cap, as before.
    expect(f.store.attemptsSince(f.session.id, new Date(0))).toBe(2);
  });

  it('allows at most three automatic switches per session in a day, failed ones included', async () => {
    const f = setup();
    const coordinator = f.start();
    f.deps.migrate.mockRejectedValueOnce(ApiError.conflict('session_changed', 'changed'));
    for (let i = 0; i < 3; i++) {
      f.limit();
      await coordinator.flush();
      f.tick(40 * MINUTE);
    }
    expect(f.deps.migrate).toHaveBeenCalledTimes(3);
    const fourth = f.limit();
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(3);
    expect(f.decision(fourth)?.outcome).toBe('guard_daily');
    expect(f.notices.at(-1)!.detail).toMatch(/already moved 3 times today/);

    // A day after the first attempt, one more is allowed.
    f.tick(23 * 60 * MINUTE);
    f.limit();
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(4);
  });

  it('does not switch back and forth when no account qualifies, with one notice', async () => {
    // The switch-back guard itself (an account limited in the last hour) is
    // part of target selection, tested in auto-continue.test.ts.
    const f = setup();
    const limit = f.limit();
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_eligible',
      candidates: [
        {
          account_id: f.target.id,
          outcome: 'recently_limited',
          remaining_percentage: 5,
          usage_source: 'usage',
        },
      ],
    });
    const coordinator = f.start();
    await coordinator.flush();
    await coordinator.flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]!.detail).toMatch(/No other account is signed in with capacity left/);
  });

  it('asks for a target with capacity for the stored model, the one the switch passes on (K19)', async () => {
    const f = setup();
    f.sessions.setLaunchOptions(f.session.id, { model: 'haiku', effort: null });
    f.limit();
    await f.start().flush();
    expect(f.deps.selectTarget).toHaveBeenCalledWith(f.account!.id, {
      skipPermissions: false,
      folder: f.session.worktree_path,
      model: 'haiku',
    });
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    // The switch refuses before anything stops if the stored model is no longer this one.
    expect(f.deps.migrate.mock.calls[0]![3]).toMatchObject({ expectedModel: 'haiku' });
  });

  it('binds the switch to the model read when the decision began, not a later one (K19 review)', async () => {
    const f = setup();
    f.sessions.setLaunchOptions(f.session.id, { model: 'haiku', effort: null });
    const limit = f.limit();
    // The chat's model picker stores Fable while the target is chosen by the Haiku windows.
    f.deps.selectTarget.mockImplementationOnce(async () => {
      f.sessions.setLaunchOptions(f.session.id, { model: 'fable', effort: null });
      return {
        target: {
          account_id: f.target.id,
          outcome: 'selected',
          remaining_percentage: 80,
          usage_source: 'usage',
        },
        reason: 'selected',
        candidates: [],
      };
    });
    const refused =
      "The session's model changed while Puddle chose the other account, so nothing was stopped.";
    f.deps.migrate.mockRejectedValueOnce(ApiError.conflict('migration_model_changed', refused));
    await f.start().flush();
    expect(f.deps.migrate.mock.calls[0]![3]).toMatchObject({ expectedModel: 'haiku' });
    expect(f.decision(limit)?.outcome).toBe('failed');
    expect(f.notices).toEqual([
      expect.objectContaining({
        title: 'Auto-continue could not move the session',
        auto_continue_reason: refused,
      }),
    ]);
  });

  it('names the model when no account has capacity left for it (K19)', async () => {
    const f = setup();
    f.sessions.setLaunchOptions(f.session.id, { model: 'fable', effort: null });
    const limit = f.limit();
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_eligible',
      model: 'Fable',
      candidates: [
        {
          account_id: f.target.id,
          outcome: 'exhausted',
          remaining_percentage: 0,
          usage_source: 'usage',
        },
      ],
    });
    const explain = vi.fn();
    const coordinator = f.start({ explain });
    await coordinator.flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(explain.mock.calls[0]![1]).toBe(
      'No other account is signed in with capacity left for Fable.',
    );
  });

  it('reads the model the limit names once and passes it with every reason (K19)', async () => {
    const f = setup();
    f.sessions.setLaunchOptions(f.session.id, { model: 'fable', effort: null });
    const limit = f.limit();
    const limitModel = vi.fn(async (_session: string, _observedAt: string) => 'Fable');
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_eligible',
      model: 'Fable',
      candidates: [],
    });
    const explain = vi.fn();
    const coordinator = f.start({ explain, limitModel });
    await coordinator.flush();
    expect(limitModel).toHaveBeenCalledTimes(1);
    expect(limitModel).toHaveBeenCalledWith(f.session.id, limit.observed_at);
    expect(f.deps.selectTarget).toHaveBeenCalledWith(f.account!.id, {
      skipPermissions: false,
      folder: f.session.worktree_path,
      model: 'fable',
      limitModel: 'Fable',
    });
    expect(explain).toHaveBeenCalledWith(
      expect.objectContaining({ limitId: limit.id }),
      'No other account is signed in with capacity left for Fable.',
      'Fable',
    );
  });

  it('passes the model the limit names to a failed move as well (K19)', async () => {
    const f = setup();
    f.limit();
    f.deps.migrate.mockRejectedValue(new Error('boom'));
    const explain = vi.fn();
    const coordinator = f.start({ explain, limitModel: async () => 'Fable' });
    await coordinator.flush();
    expect(explain).toHaveBeenCalledWith(expect.anything(), 'The move failed.', 'Fable');
  });

  // The held limit notification's reason, for both ways the switch watch fails a switch.
  it('tells the limit notification what the switch watch found, for each way it fails', async () => {
    for (const [reason, detail] of [
      ['exited_before_ready', 'The other account ended right after it started.'],
      // The chat runs on in a new conversation: it never ended.
      ['new_conversation', 'The chat continues on the other account in a new conversation.'],
    ] as const) {
      const f = setup();
      const limit = f.limit();
      f.deps.migrate.mockImplementationOnce(async (_id, _target, _authorised, options) => {
        options.committed();
        options.failed(reason);
      });
      const explain = vi.fn();
      await f.start({ explain }).flush();
      expect(explain, reason).toHaveBeenCalledWith(
        expect.objectContaining({ limitId: limit.id }),
        detail,
        undefined,
      );
      expect(f.decision(limit)?.outcome, reason).toBe('failed');
    }
  });

  it('decides as before when the limit names no model or its read fails (K19)', async () => {
    for (const limitModel of [
      async () => null,
      async (): Promise<string | null> => {
        throw new Error('transcript gone');
      },
    ]) {
      const f = setup();
      f.limit();
      const explain = vi.fn();
      f.deps.selectTarget.mockResolvedValue({
        target: null,
        reason: 'no_eligible',
        candidates: [],
      });
      const coordinator = f.start({ explain, limitModel });
      await coordinator.flush();
      expect(f.deps.selectTarget).toHaveBeenCalledWith(f.account!.id, {
        skipPermissions: false,
        folder: f.session.worktree_path,
      });
      expect(explain.mock.calls[0]).toEqual([
        expect.anything(),
        'No other account is signed in with capacity left.',
        undefined,
      ]);
    }
  });

  it('asks for a target without prompts when the session runs without them (K12)', async () => {
    const f = setup();
    f.sessions.setSkipPermissions(f.session.id, true);
    f.limit();
    await f.start().flush();
    expect(f.deps.selectTarget).toHaveBeenCalledWith(f.account!.id, {
      skipPermissions: true,
      folder: f.session.worktree_path,
    });
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.deps.migrate.mock.calls[0]![3]).toMatchObject({ keepPermissions: true });
  });

  it('refuses with its own reason when no account runs without prompts, with one notice (K12)', async () => {
    const f = setup();
    f.sessions.setSkipPermissions(f.session.id, true);
    const limit = f.limit();
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_unattended',
      candidates: [
        {
          account_id: f.target.id,
          outcome: 'prompts',
          remaining_percentage: null,
          usage_source: null,
        },
      ],
    });
    const explain = vi.fn();
    const coordinator = f.start({ explain });
    await coordinator.flush();
    await coordinator.flush();
    const reason =
      'This session runs without permission prompts, and no other account that does is signed in with capacity left.';
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(explain).toHaveBeenCalledTimes(1);
    expect(explain.mock.calls[0]![1]).toBe(reason);
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]).toMatchObject({
      title: 'Auto-continue did not switch',
      auto_continue_reason: reason,
    });
  });

  it('refuses with its own reason when every other account would ask to trust the folder, with one notice', async () => {
    const f = setup();
    const limit = f.limit();
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_trusted',
      candidates: [
        {
          account_id: f.target.id,
          outcome: 'folder_trust',
          remaining_percentage: null,
          usage_source: null,
        },
      ],
    });
    const explain = vi.fn();
    const coordinator = f.start({ explain });
    await coordinator.flush();
    await coordinator.flush();
    const reason =
      'Every other account would ask whether to trust this folder, and nobody is there to answer.';
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(explain).toHaveBeenCalledTimes(1);
    expect(explain.mock.calls[0]![1]).toBe(reason);
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]).toMatchObject({
      title: 'Auto-continue did not switch',
      auto_continue_reason: reason,
    });
  });

  it('names capacity too when only some other accounts would ask to trust the folder (K16 review)', async () => {
    const f = setup();
    const limit = f.limit();
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_trusted_capacity',
      candidates: [
        {
          account_id: f.target.id,
          outcome: 'folder_trust',
          remaining_percentage: null,
          usage_source: null,
        },
      ],
    });
    const explain = vi.fn();
    const coordinator = f.start({ explain });
    await coordinator.flush();
    await coordinator.flush();
    const reason =
      'No other account is signed in with capacity left and already trusts this folder, and nobody is there to answer its question.';
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('no_target');
    expect(explain).toHaveBeenCalledTimes(1);
    expect(explain.mock.calls[0]![1]).toBe(reason);
    expect(f.notices).toHaveLength(1);
  });

  it('reports a failed move once and leaves the session to its owner', async () => {
    const f = setup();
    const limit = f.limit();
    f.deps.migrate.mockRejectedValue(
      ApiError.conflict('migration_review_changed', 'What the switch would interrupt changed.'),
    );
    const coordinator = f.start();
    await coordinator.flush();
    await coordinator.flush();
    expect(f.decision(limit)?.outcome).toBe('failed');
    expect(f.notices).toEqual([
      {
        level: 'warning',
        title: 'Auto-continue could not move the session',
        detail:
          'Something started running before the switch, so nothing was stopped. Choose Continue on… to move it yourself.',
        auto_continue_reason:
          'Something started running before the switch, so nothing was stopped.',
        session: f.session.id,
      },
    ]);
  });

  it('records a target that could not start as failed, without a notice of its own or a retry (K2)', async () => {
    // The switch watch reports the target's failure, before or after the
    // migration returned, and raises the one notice itself.
    for (const when of ['before', 'after'] as const) {
      const f = setup();
      const limit = f.limit();
      let failed: (() => void) | undefined;
      f.deps.migrate.mockImplementation(async (_id, _target, _authorised, options) => {
        failed = options.failed;
        if (when === 'before') failed?.();
      });
      const coordinator = f.start();
      await coordinator.flush();
      expect(failed).toBeTypeOf('function');
      if (when === 'after') {
        expect(f.decision(limit)?.outcome).toBe('switched');
        failed!();
      }
      expect(f.decision(limit), when).toEqual({
        outcome: 'failed',
        target_account_id: f.target.id,
      });
      // Once only, and it still counts toward the guards.
      failed!();
      expect(f.decision(limit)?.outcome).toBe('failed');
      expect(f.store.attemptsSince(f.session.id, new Date(0))).toBe(1);
      for (let poll = 0; poll < 3; poll++) {
        f.tick(2_000);
        f.reconciler.emit('changed', f.session.project_id);
        await coordinator.flush();
      }
      expect(f.deps.migrate).toHaveBeenCalledTimes(1);
      expect(f.notices).toEqual([]);
    }
  });

  it('records a switch that stayed on the original account once, without trying it again', async () => {
    const f = setup();
    const limit = f.limit();
    // The migration's own answer when the target could not see the conversation
    // and the session was resumed on its account.
    f.deps.migrate.mockImplementation(() =>
      resumeOnSource(
        ApiError.conflict(
          'migration_unsupported',
          'The other account cannot see this conversation yet.',
        ),
        { check: () => {}, resume: async () => {}, record: () => {} },
      ),
    );
    const coordinator = f.start();
    await coordinator.flush();
    for (let poll = 0; poll < 5; poll++) {
      f.tick(2_000);
      f.reconciler.emit('changed', f.session.project_id);
      await coordinator.flush();
    }
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.decision(limit)?.outcome).toBe('failed');
    expect(f.notices).toEqual([
      {
        level: 'warning',
        title: 'Auto-continue could not move the session',
        detail:
          'The other account cannot see this conversation yet. The switch was not done and the session continues on the original account. Choose Continue on… to move it yourself.',
        auto_continue_reason:
          'The other account cannot see this conversation yet. The switch was not done and the session continues on the original account.',
        session: f.session.id,
      },
    ]);
  });

  it('never repeats the text of an unexpected error', async () => {
    const f = setup();
    f.limit();
    f.deps.migrate.mockRejectedValue(new Error('/home/someone/secret path'));
    await f.start().flush();
    expect(f.notices[0]!.detail).not.toMatch(/secret/);
  });

  it('refuses a stored continue message that starts with a dash', async () => {
    const f = setup();
    // Only an older host could have stored it: the settings route refuses it.
    f.profiles.patchSettings(f.profile.id, { autoContinueTemplate: '--model x' });
    const limit = f.limit();
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('invalid_template');
    expect(f.notices[0]!.detail).toMatch(/starts with "-"/);
  });

  it('drops a limit older than five minutes without a notice', async () => {
    const f = setup();
    const limit = f.limit('hook', LIMIT_MAX_AGE_MS + 1);
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('expired');
    expect(f.notices).toEqual([]);
  });

  it('gives a turn it saw wrapping up more time, but not forever', async () => {
    const f = setup();
    f.sessions.setStatus(f.session.id, 'running');
    f.limit('hook', MINUTE);
    const coordinator = f.start();
    await coordinator.flush();
    f.tick(10 * MINUTE);
    await coordinator.flush();
    f.sessions.setStatus(f.session.id, 'waiting_input');
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);

    const g = setup();
    g.sessions.setStatus(g.session.id, 'running');
    const stuck = g.limit('hook', MINUTE);
    const other = g.start();
    await other.flush();
    g.tick(30 * MINUTE);
    await other.flush();
    expect(g.decision(stuck)?.outcome).toBe('expired');
  });

  it.each(['interrupted', 'failed'])(
    'ignores the open limit of an owner that is %s',
    async (state) => {
      const f = setup();
      f.limit();
      f.db
        .prepare('UPDATE runtime_bindings SET state = ? WHERE runtime_id = ?')
        .run(state, f.binding.runtime_id);
      await f.start().flush();
      expect(f.deps.migrate).not.toHaveBeenCalled();
      expect(f.deps.preflight).not.toHaveBeenCalled();
    },
  );

  it('ignores a limit after a deliberate stop was requested', async () => {
    const f = setup();
    f.limit();
    f.runtimes.requestStop(f.binding.runtime_id, f.session.id, f.binding.active_segment_id!);
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
  });

  it('waits for the owner observations to settle', async () => {
    const f = setup();
    f.limit();
    f.deps.ready.mockReturnValue(false);
    const coordinator = f.start();
    await coordinator.flush();
    expect(f.deps.preflight).not.toHaveBeenCalled();
    f.deps.ready.mockReturnValue(true);
    await coordinator.flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
  });

  it('does not switch when the limit cleared while the checks ran', async () => {
    const f = setup();
    f.limit();
    f.deps.selectTarget.mockImplementation(async () => {
      // A new turn started meanwhile and cleared the condition.
      f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
      return {
        target: {
          account_id: f.target.id,
          outcome: 'selected',
          remaining_percentage: 50,
          usage_source: 'usage',
        },
        reason: 'selected',
        candidates: [],
      };
    });
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
  });

  it('names Continue on… only where the session menu offers it', async () => {
    const f = setup();
    // The target runs another agent, so the session menu offers no account item.
    f.db.prepare('UPDATE accounts SET agent_type = ? WHERE id = ?').run('other', f.target.id);
    f.limit();
    f.deps.selectTarget.mockResolvedValue({
      target: null,
      reason: 'no_candidates',
      candidates: [],
    });
    await f.start().flush();
    expect(f.notices[0]!.detail).toBe('The profile has no other account of this agent.');
  });

  it('decides a limit that arrives during a pass without another change', async () => {
    const f = setup();
    let finish!: () => void;
    f.deps.migrate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const coordinator = f.start();
    const first = f.limit();
    void coordinator.flush();
    await vi.waitFor(() => expect(f.deps.migrate).toHaveBeenCalledTimes(1));

    // The owner reports a second limit while the first switch is still running.
    const second = f.limit();
    f.reconciler.emit('changed', f.session.project_id);
    finish();
    await vi.waitFor(() => expect(f.decision(first)?.outcome).toBe('switched'));
    // No further change arrives: the change seen during the pass is enough.
    await vi.waitFor(() => expect(f.decision(second)?.outcome).toBe('guard_interval'));
  });

  it('expires a limit whose reads keep failing, with one log line', async () => {
    const f = setup();
    const limit = f.limit();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const coordinator = f.start({
        profiles: {
          getSettings: () => {
            throw new SyntaxError('unreadable settings');
          },
        },
      });
      await coordinator.flush();
      await coordinator.flush();
      expect(f.decision(limit)).toBeNull();

      f.tick(LIMIT_MAX_AGE_MS + 1);
      await coordinator.flush();
      expect(f.decision(limit)?.outcome).toBe('expired');
      expect(f.deps.migrate).not.toHaveBeenCalled();
      expect(f.notices).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('joins maintenance pause and drain', async () => {
    const f = setup();
    let finish!: () => void;
    f.deps.migrate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const coordinator = f.start();
    const first = f.limit();
    void coordinator.flush();
    await vi.waitFor(() => expect(f.deps.migrate).toHaveBeenCalledTimes(1));

    const hold = coordinator.pause();
    let drained = false;
    const drain = hold.drain(5_000).then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(drained).toBe(false);
    finish();
    await drain;
    expect(f.decision(first)?.outcome).toBe('switched');

    // Nothing is decided while paused.
    f.tick(40 * MINUTE);
    const second = f.limit();
    await coordinator.flush();
    expect(f.decision(second)).toBeNull();
    hold.release();
    f.deps.migrate.mockResolvedValue(undefined);
    await coordinator.flush();
    expect(f.decision(second)?.outcome).toBe('switched');
  });
});

describe('auto-continue on a Windows host', () => {
  /** The real preflight on win32, over a process table whose reads are counted. */
  function windows(f: Fixture, list: () => WindowsProcess[]) {
    const reader = vi.fn(async () => windowsProcessRows(list(), Date.now()));
    const preflight = vi.fn(async (id: string) => {
      const owner = f.runtimes.ownerOf(id)!;
      const state = {
        state: 'running',
        identity: { runtime_id: owner.runtime_id },
        binding: { session_id: id, segment_id: owner.active_segment_id },
        terminals: [{ term: 'agent', generation: 'generation', pid: 7100, exit_code: null }],
      } as unknown as RuntimeState;
      return computeMigrationPreflight(
        { session: f.sessions.get(id), owner, state, mcp: [] },
        { platform: 'win32', readProcesses: reader },
      );
    });
    return { reader, preflight };
  }
  const entry = (
    pid: number,
    ppid: number,
    name: string,
    commandLine: string,
    ageMs: number,
  ): WindowsProcess => ({
    pid,
    ppid,
    name,
    command: name.replace(/\.exe$/i, '').toLowerCase(),
    commandLine,
    createdAtMs: Date.now() - ageMs,
  });
  const idle = () => [
    entry(7100, 600, 'node.exe', 'node.exe claude --resume ref', 600_000),
    entry(7101, 7100, 'conhost.exe', 'conhost.exe 0xffffffff -ForceV1', 600_000),
  ];

  /**
   * The continue message against a Windows host whose agent starts through
   * cmd.exe, as the daemon wires it (`windows-continue.ts`).
   */
  const throughCmd = (prompt: string) =>
    windowsContinueRefusal(prompt, { displayName: 'Claude Code', throughCmd: true });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('switches by itself when nothing runs and sends the continue message', async () => {
    const f = setup();
    const { reader, preflight } = windows(f, idle);
    const limit = f.limit();
    await f.start({ preflight, continueRefusal: throughCmd }).flush();
    expect(reader).toHaveBeenCalledTimes(1);
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.deps.migrate.mock.calls[0]![3]).toEqual({
      expectedPreflight: expect.any(String),
      prompt: 'Continue.',
      refuseInterruption: true,
      keepPermissions: true,
      requireFolderTrust: true,
      // The model whose windows chose the target: none stored (K19 review).
      expectedModel: null,
      failed: expect.any(Function),
      // Marks the switch as one that ran, for the 30 minute guard (K13).
      committed: expect.any(Function),
    });
    expect(f.decision(limit)?.outcome).toBe('switched');
    expect(f.notices).toEqual([]);
  });

  it('stops nothing for a message the launch would refuse, with one notice naming it', async () => {
    const f = setup({ autoContinue: true, autoContinueTemplate: 'Use 100% of it.' });
    const { reader, preflight } = windows(f, idle);
    const limit = f.limit();
    const coordinator = f.start({ preflight, continueRefusal: throughCmd });
    await coordinator.flush();
    await coordinator.flush();
    expect(reader).not.toHaveBeenCalled();
    expect(f.deps.selectTarget).not.toHaveBeenCalled();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('invalid_template');
    expect(f.notices.map(({ detail }) => detail)).toEqual([
      "Claude Code starts through cmd.exe on this host, so the continue message cannot contain '%'. Change it in Settings, Sessions. Choose Continue on… to move it yourself.",
    ]);
  });

  it('resumes on the original account once when the target launch is refused', async () => {
    const f = setup();
    const { preflight } = windows(f, idle);
    const limit = f.limit();
    // The migration's own answer when the target's launch was refused before
    // its intent and the session was resumed on its own account.
    f.deps.migrate.mockImplementation(() =>
      resumeOnSource(new ApiError(503, 'runtime_unavailable', 'No usable service manager.'), {
        check: () => {},
        resume: async () => {},
        record: () => {},
      }),
    );
    const coordinator = f.start({ preflight, continueRefusal: throughCmd });
    await coordinator.flush();
    for (let poll = 0; poll < 5; poll++) {
      f.tick(2_000);
      f.reconciler.emit('changed', f.session.project_id);
      await coordinator.flush();
    }
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.decision(limit)?.outcome).toBe('failed');
    expect(f.notices.map(({ detail }) => detail)).toEqual([
      'No usable service manager. The switch was not done and the session continues on the original account. Choose Continue on… to move it yourself.',
    ]);
  });

  it('refuses with one plain notice when a background command runs', async () => {
    const f = setup();
    const { preflight } = windows(f, () => [
      ...idle(),
      entry(7102, 7100, 'bash.exe', 'bash.exe -c "npm run dev"', 300_000),
    ]);
    const limit = f.limit();
    await f.start({ preflight }).flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('blocked');
    expect(f.notices.map(({ detail }) => detail)).toEqual([
      '1 background command is still running. Switching would end it. Choose Continue on… to move it yourself.',
    ]);
  });

  it('refuses with one plain notice when the table cannot be read', async () => {
    const f = setup();
    const { reader, preflight } = windows(f, idle);
    reader.mockRejectedValue(new Error('The process table did not answer within 8000 ms'));
    const limit = f.limit();
    const coordinator = f.start({ preflight });
    await coordinator.flush();
    await coordinator.flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.deps.selectTarget).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('blocked');
    expect(f.notices.map(({ detail }) => detail)).toEqual([
      'Puddle could not check for background processes, so it did not switch. Choose Continue on… to move it yourself.',
    ]);
  });

  it('never reads the process table on the wait loop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = setup();
    const { reader, preflight } = windows(f, idle);
    f.sessions.setStatus(f.session.id, 'running');
    f.limit();
    f.start({ preflight, pollMs: 2_000 });
    // Ten seconds of a turn still wrapping up: five polls look at the limit.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.deps.ready.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(preflight).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
    // The turn ends: one read decides the limit, and later polls read nothing.
    f.sessions.setStatus(f.session.id, 'waiting_input');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reader).toHaveBeenCalledTimes(1);
  });
});

/**
 * A limit whose owner a reboot took before automatic continue decided it
 * (account switching K26.10, R3). The reconciler's reboot mark is the proof
 * that the agent's processes ended. The age runs to the owner's last
 * owner-stamped evidence, never to the boot.
 */
describe('auto-continue after a reboot (K26.10)', () => {
  /** The owner lost in a reboot, as the reconciler leaves it at boot. */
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
  }

  /** The owner's own waiting attention, stamped by the owner at `at`. */
  function attention(f: Fixture, at: number) {
    f.db
      .prepare(
        `INSERT INTO runtime_attention (runtime_id, cursor, session_id, event_id, attention)
        VALUES (?, 1, ?, 'e1', ?)`,
      )
      .run(
        f.binding.runtime_id,
        f.session.id,
        JSON.stringify({
          id: randomUUID(),
          segment_id: f.binding.active_segment_id,
          reason: 'waiting_input',
          created_at: new Date(at).toISOString(),
        }),
      );
  }

  it('decides at boot a limit its owner saw a minute before a reboot', async () => {
    const f = setup();
    const limit = f.limit('hook', MINUTE);
    reboot(f);
    // The computer stayed off for two hours.
    f.tick(120 * MINUTE);
    await f.start().flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.deps.migrate.mock.calls[0]![1]).toBe(f.target.id);
    expect(f.deps.migrate.mock.calls[0]![3]).toMatchObject({ prompt: 'Continue.' });
    expect(f.decision(limit)?.outcome).toBe('switched');
  });

  it('decides a limit of an owner that stopped for a signal at the reboot', async () => {
    const f = setup();
    const limit = f.limit('hook', MINUTE);
    reboot(f, { signal: true });
    f.tick(120 * MINUTE);
    await f.start().flush();
    expect(f.deps.migrate).toHaveBeenCalledTimes(1);
    expect(f.decision(limit)?.outcome).toBe('switched');
  });

  it('still expires a limit its owner outlived past the limit window', async () => {
    const f = setup();
    const limit = f.limit('hook');
    // The owner was alive and waiting ten minutes after the limit.
    attention(f, NOW + 10 * MINUTE);
    reboot(f);
    f.tick(120 * MINUTE);
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('expired');
  });

  it('leaves the limit of an owner lost without a reboot mark alone', async () => {
    const f = setup();
    const limit = f.limit('hook', MINUTE);
    reboot(f, { mark: false });
    f.tick(120 * MINUTE);
    await f.start().flush();
    expect(f.store.pending()).toEqual([]);
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)).toBeNull();
  });

  it('switches nothing when automatic continue is off', async () => {
    const f = setup({});
    const limit = f.limit('hook', MINUTE);
    reboot(f);
    f.tick(120 * MINUTE);
    await f.start().flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.deps.selectTarget).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('disabled');
  });

  // K26.1: built for the daemon's boot pass, it runs nothing by itself until
  // started, and the pass's step decides the limits a reboot left.
  it('runs no pass by itself before start, and decides a reboot limit at boot', async () => {
    const f = setup();
    const limit = f.limit('hook', MINUTE);
    reboot(f);
    f.tick(120 * MINUTE);
    const coordinator = f.start({ deferStart: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(f.decision(limit)).toBeNull();
    await coordinator.decideAtBoot(1_000);
    expect(f.decision(limit)?.outcome).toBe('switched');
    expect(f.store.rebootUndecided()).toBe(false);
    coordinator.start();
  });
});

/**
 * Check finding 7 (K26.18): an owner the service manager stops for a signal
 * keeps its limit open for the decision after the reboot (K26.13). Until that
 * reboot nothing may act on it, so a still-connected daemon does not launch a
 * move while the computer shuts down.
 */
describe('auto-continue during a signal shutdown (K26.18)', () => {
  it('waits on a limit whose owner stopped for a signal this boot, then expires it', async () => {
    const f = setup();
    const limit = f.limit('hook');
    f.db
      .prepare("UPDATE runtime_bindings SET state = 'exited' WHERE runtime_id = ?")
      .run(f.binding.runtime_id);
    f.sessions.setStatus(f.session.id, 'exited');
    const signalShutdown = vi.fn((_runtimeId: string) => true);
    const coordinator = f.start({ signalShutdown });
    await coordinator.flush();
    expect(signalShutdown).toHaveBeenCalledWith(f.binding.runtime_id);
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)).toBeNull();
    f.tick(6 * MINUTE);
    await coordinator.flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)?.outcome).toBe('expired');
  });

  it('waits on a marked limit whose reboot has not happened yet', async () => {
    const f = setup();
    const limit = f.limit('hook', MINUTE);
    f.db
      .prepare(
        "UPDATE runtime_bindings SET state = 'exited', reboot_resume_boot_id = 'this-boot' WHERE runtime_id = ?",
      )
      .run(f.binding.runtime_id);
    f.sessions.setStatus(f.session.id, 'exited');
    await f.start({ signalShutdown: () => true }).flush();
    expect(f.deps.migrate).not.toHaveBeenCalled();
    expect(f.decision(limit)).toBeNull();
    // The boot pass does not wait for a mark of the current boot.
    expect(f.store.rebootUndecided('this-boot')).toBe(false);
    expect(f.store.rebootUndecided('next-boot')).toBe(true);
  });
});

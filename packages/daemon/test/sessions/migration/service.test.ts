import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { MigrationPreflight, RuntimeState } from '@puddle/shared';
import { migrateSessionAccount } from '../../../src/sessions/migration/service.js';
import { parseSwitchRecord } from '../../../src/sessions/migration/switch-record.js';
import { ApiError } from '../../../src/http/errors.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import type { RuntimeControls } from '../../../src/runtime/controller/controls.js';
import type { MarkerFileSync } from '../../../src/sessions/onboarding.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { runtimeTestAdapter } from '../../helpers/runtime-test-adapter.js';
import { runtimeRelease } from '../../helpers/runtime-release.js';
import { resolveInstalledRuntimeRelease } from '../../../src/runtime/lifecycle/release.js';
import type { ConversationShare, ShareOutcome } from '../../../src/sessions/conversation-share.js';

/** When the stop review's fake owner was asked for its state. */
const ASKED_AT_MS = 1_700_000_000_000;

/** A preflight that lists nothing, with a fingerprint of 64 copies of `digit`. */
function reviewed(digit: string, change: Partial<MigrationPreflight> = {}): MigrationPreflight {
  return {
    busy: false,
    processes: [],
    omitted: 0,
    reason: null,
    fingerprint: digit.repeat(64),
    ...change,
  };
}

function fixture() {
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
  f.sessions.setAgentSessionRef(f.session.id, 'exact-ref');
  f.sessions.setStatus(f.session.id, 'running');
  f.db
    .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
    .run(f.binding.runtime_id);
  runtimeRelease(f.home, '0.4.0').select();
  const copied = vi.fn(async () => {});
  const adapter = { ...runtimeTestAdapter, migrateSession: copied };
  const state = {
    identity: f.launch.identity,
    history: { current: { id: f.binding.active_segment_id, agent_session_ref: 'exact-ref' } },
    agent: { agent_session_ref: 'exact-ref' },
  } as RuntimeState;
  let authorised = true;
  const stop = vi.fn(
    async (
      _id: string,
      authority: () => boolean,
      review?: (state: RuntimeState, askedAtMs: number) => void | Promise<void>,
      intent?: () => void,
    ) => {
      expect(authority()).toBe(true);
      await review?.(state, ASKED_AT_MS);
      // As RuntimeStore.requestStop: the caller's intent in the stop request's transaction.
      intent?.();
      f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
        f.sessions.setStatus(f.session.id, 'exited'),
      );
    },
  );
  const resumed = vi.fn<Parameters<typeof migrateSessionAccount>[4]['resume']>(
    async (_session, _account, _adapter, _profile, _ref, guard) => {
      guard(resolveInstalledRuntimeRelease(f.home));
    },
  );
  const undoCarry = vi.fn();
  const operations = {
    checkLoggedIn: vi.fn(async () => {}),
    prepareLaunch: vi.fn(async () => {}),
    kill: vi.fn(async () => {
      f.sessions.setStatus(f.session.id, 'exited');
      return f.sessions.get(f.session.id);
    }),
    resume: resumed,
    preflight: vi.fn(async (_id: string, _state: RuntimeState | null, _stateReadAtMs?: number) =>
      reviewed('a'),
    ),
    carryAccountState: vi.fn<
      NonNullable<Parameters<typeof migrateSessionAccount>[4]['carryAccountState']>
    >(() => ({
      carry: { copied: 1, kept: 0, removed: 0, skipped: 0, rollback: undoCarry },
      incomplete: false,
    })),
    carryFolderTrust: vi.fn<
      NonNullable<Parameters<typeof migrateSessionAccount>[4]['carryFolderTrust']>
    >(() => 'carried'),
    folderTrustOutlook: vi.fn<
      NonNullable<Parameters<typeof migrateSessionAccount>[4]['folderTrustOutlook']>
    >(() => 'carried'),
  } satisfies Parameters<typeof migrateSessionAccount>[4];
  const deps = {
    ...f,
    accounts,
    projects: new ProjectStore(f.db),
    adapters: new AdapterRegistry([adapter]),
    runtimeControls: { stop } as unknown as RuntimeControls,
    onboarding: { watch: vi.fn() } as unknown as MarkerFileSync,
  };
  return {
    ...f,
    target,
    accounts,
    state,
    stop,
    copied,
    undoCarry,
    operations,
    deps,
    revoke: () => {
      authorised = false;
    },
    migrate: (options?: Parameters<typeof migrateSessionAccount>[5]) =>
      migrateSessionAccount(deps, f.session.id, target.id, () => authorised, operations, options),
    async close() {
      await f.reconciler.close();
      f.db.close();
    },
  };
}

/**
 * Records durable launch intent for a replacement owner, as the launcher does
 * before it dispatches, and ends it failed: the launch may have started.
 */
function admitReplacement(f: ReturnType<typeof fixture>) {
  const replacement = f.runtimes.prepare({
    identity: {
      ...f.launch.identity,
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
    },
    build: 'fixture',
    protocol: { major: 1, minor: 0 },
    releasePath: f.home,
  });
  f.runtimes.finish(replacement.runtime_id, 'failed', () =>
    f.sessions.setStatus(f.session.id, 'exited'),
  );
}

it('stops the exact owner before copying and resumes the unchanged native conversation under the target', async () => {
  const f = fixture();
  try {
    f.copied.mockImplementation(async () => {
      expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('exited');
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    });
    await f.migrate();
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.copied).toHaveBeenCalledWith('exact-ref', f.account, f.target, f.home);
    expect(f.operations.resume).toHaveBeenCalledWith(
      expect.objectContaining({ id: f.session.id }),
      f.target,
      expect.anything(),
      f.profile.id,
      'exact-ref',
      expect.any(Function),
      undefined,
      // The switch's chat marker, which a failed switch names (K4).
      f.events.list(f.session.id).find(({ type }) => type === 'migrated')!.id,
    );
    expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
    expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual(['killed', 'migrated']);
  } finally {
    await f.close();
  }
});

/**
 * K2 (row 58 of the continuity audit): the target launches only on positive
 * evidence that the source's process ended. That evidence is the source
 * binding `exited`, which the reconciler records only from the owner's final
 * state with every terminal ended and its claim released. A stop that came
 * back without it, or an owner that ended `failed`, launches nothing on either
 * account, and nothing sends a second stop or a signal.
 */
it.each(['still running', 'failed'] as const)(
  'launches nothing when the source owner is %s after the stop',
  async (end) => {
    const f = fixture();
    try {
      f.stop.mockImplementation(async (_id, _authority, review) => {
        await review?.(f.state, ASKED_AT_MS);
        if (end === 'failed')
          f.runtimes.finish(f.binding.runtime_id, 'failed', () =>
            f.sessions.setStatus(f.session.id, 'exited'),
          );
        else f.sessions.setStatus(f.session.id, 'exited');
      });
      await expect(f.migrate()).rejects.toMatchObject({ code: 'session_changed' });
      expect(f.stop).toHaveBeenCalledOnce();
      expect(f.copied).not.toHaveBeenCalled();
      expect(f.operations.resume).not.toHaveBeenCalled();
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    } finally {
      await f.close();
    }
  },
);

it.each([
  'authority',
  'native-ref',
  'segment',
  'source-account',
  'target-account',
  'profile',
] as const)('does not stop or copy after %s changes during admission', async (change) => {
  const f = fixture();
  try {
    f.operations.checkLoggedIn.mockImplementation(async () => {
      if (change === 'authority') f.revoke();
      if (change === 'native-ref') f.state.agent!.agent_session_ref = 'another-ref';
      if (change === 'segment')
        f.db.prepare('UPDATE runtime_bindings SET active_segment_id = ?').run(randomUUID());
      if (change === 'source-account') f.sessions.setAccountId(f.session.id, f.target.id);
      if (change === 'target-account')
        f.db
          .prepare('UPDATE accounts SET config_dir = ? WHERE id = ?')
          .run(join(f.home, 'other'), f.target.id);
      if (change === 'profile') {
        const other = f.profiles.create({ name: 'other', branch_prefix: '' });
        f.db.prepare('UPDATE projects SET profile_id = ? WHERE id = ?').run(other.id, f.project.id);
      }
    });
    await expect(f.migrate()).rejects.toBeDefined();
    expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('running');
    expect(f.copied).not.toHaveBeenCalled();
    expect(f.operations.resume).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

it('runs the pre-launch step for the target before the source owner stops', async () => {
  const f = fixture();
  try {
    f.operations.prepareLaunch.mockImplementation(async () => {
      expect(f.stop).not.toHaveBeenCalled();
    });
    await f.migrate();
    expect(f.operations.prepareLaunch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: f.target.id }),
      expect.anything(),
    );
    expect(f.stop).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

it('leaves the source owner running when the pre-launch step refuses', async () => {
  const f = fixture();
  try {
    f.operations.prepareLaunch.mockRejectedValue(new Error('retention unconfirmed'));
    await expect(f.migrate()).rejects.toThrow('retention unconfirmed');
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.copied).not.toHaveBeenCalled();
    expect(f.operations.resume).not.toHaveBeenCalled();
    expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('running');
  } finally {
    await f.close();
  }
});

it('retains account and native data after uncertain stop without resubmission', async () => {
  const f = fixture();
  try {
    f.stop.mockRejectedValue(new Error('Clean exit unconfirmed'));
    await expect(f.migrate()).rejects.toThrow('Clean exit unconfirmed');
    expect(f.stop).toHaveBeenCalledTimes(1);
    expect(f.copied).not.toHaveBeenCalled();
    expect(f.operations.resume).not.toHaveBeenCalled();
    expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
  } finally {
    await f.close();
  }
});

it.each([false, true])(
  'rolls back copied data only before replacement intent (admitted=%s)',
  async (admitted) => {
    const f = fixture();
    try {
      f.operations.resume.mockImplementation(async (_s, account, _adapter, _p, _ref, guard) => {
        guard(resolveInstalledRuntimeRelease(f.home));
        // Without intent nothing started, so the session resumes on its own account.
        if (account.id !== f.target.id) return;
        if (admitted) {
          const replacement = f.runtimes.prepare({
            identity: {
              ...f.launch.identity,
              runtime_id: randomUUID(),
              incarnation: randomUUID(),
              launch_id: randomUUID(),
            },
            build: 'fixture',
            protocol: { major: 1, minor: 0 },
            releasePath: f.home,
          });
          f.runtimes.finish(replacement.runtime_id, 'failed', () =>
            f.sessions.setStatus(f.session.id, 'exited'),
          );
        }
        throw new Error('Launch failed');
      });
      if (admitted) await expect(f.migrate()).rejects.toThrow('Launch failed');
      else
        await expect(f.migrate()).rejects.toMatchObject({
          message: expect.stringMatching(/continues on the original account/),
        });
      expect(f.operations.resume).toHaveBeenCalledTimes(admitted ? 1 : 2);
      expect(f.copied).toHaveBeenCalledTimes(admitted ? 1 : 2);
      expect(f.sessions.get(f.session.id).account_id).toBe(admitted ? f.target.id : f.account!.id);
      if (!admitted)
        expect(f.copied).toHaveBeenLastCalledWith('exact-ref', f.target, f.account, f.home);
    } finally {
      await f.close();
    }
  },
);

it('rechecks revocation at replacement admission and preserves the original account on copy rollback', async () => {
  const f = fixture();
  try {
    f.operations.resume.mockImplementation(async (_s, _a, _adapter, _p, _ref, guard) => {
      f.revoke();
      guard(resolveInstalledRuntimeRelease(f.home));
    });
    await expect(f.migrate()).rejects.toMatchObject({ code: 'upstream_expired' });
    expect(f.copied).toHaveBeenCalledTimes(2);
    expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
  } finally {
    await f.close();
  }
});

it('keeps the existing explicit migration path for exited and legacy placements', async () => {
  const f = fixture();
  try {
    f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
      f.sessions.setStatus(f.session.id, 'exited'),
    );
    await f.migrate();
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.operations.kill).not.toHaveBeenCalled();
    expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
  } finally {
    await f.close();
  }
});

it.each(['unsupported', 'foreign-profile', 'wrong-agent'] as const)(
  'refuses %s before stopping a live owner',
  async (failure) => {
    const f = fixture();
    try {
      if (failure === 'unsupported') f.deps.adapters.get('runtime-test').migrateSession = undefined;
      if (failure === 'foreign-profile') {
        const other = f.profiles.create({ name: 'other', branch_prefix: '' });
        f.db.prepare('UPDATE accounts SET profile_id = ? WHERE id = ?').run(other.id, f.target.id);
      }
      if (failure === 'wrong-agent')
        f.db.prepare('UPDATE accounts SET agent_type = ? WHERE id = ?').run('other', f.target.id);
      await expect(f.migrate()).rejects.toMatchObject({
        code:
          failure === 'unsupported'
            ? 'migration_unsupported'
            : failure === 'foreign-profile'
              ? 'cross_profile_account'
              : 'agent_mismatch',
      });
      expect(f.stop).not.toHaveBeenCalled();
      expect(f.copied).not.toHaveBeenCalled();
      expect(f.operations.resume).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  },
);

it('does not reverse a copy into a changed source account after asynchronous work', async () => {
  const f = fixture();
  try {
    f.copied.mockImplementation(async () => {
      f.db
        .prepare('UPDATE accounts SET config_dir = ? WHERE id = ?')
        .run(join(f.home, 'changed'), f.account!.id);
    });
    await expect(f.migrate()).rejects.toMatchObject({ code: 'session_changed' });
    expect(f.copied).toHaveBeenCalledTimes(1);
    expect(f.operations.resume).not.toHaveBeenCalled();
    expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
  } finally {
    await f.close();
  }
});

it('rejects replacement admission after the profile permission gate closes', async () => {
  const f = fixture();
  try {
    f.deps.adapters.get('runtime-test').capabilities.skipPermissions = true;
    f.sessions.setSkipPermissions(f.session.id, true);
    f.accounts.setSkipPermissionsDefault(f.target.id, true);
    f.profiles.patchSettings(f.profile.id, { allowSkipPermissions: true });
    f.operations.resume.mockImplementation(async (_s, _a, _adapter, _p, _ref, guard) => {
      f.profiles.patchSettings(f.profile.id, { allowSkipPermissions: false });
      guard(resolveInstalledRuntimeRelease(f.home));
    });
    await expect(f.migrate()).rejects.toMatchObject({ code: 'session_changed' });
    expect(f.copied).toHaveBeenCalledTimes(2);
    expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
  } finally {
    await f.close();
  }
});

it('keeps shared-store migration on the target for explicit resume after launch failure', async () => {
  const f = fixture();
  try {
    Object.assign(f.deps.adapters.get('runtime-test'), {
      conversationShare: {
        storeParent: () => f.home,
        locateStoreDir: () => f.home,
        sessionFiles: () => ({ inStore: [], perAccount: [] }),
      },
      hasConversation: () => true,
    });
    // A launch that failed after its intent was recorded may have started.
    f.operations.resume.mockImplementation(async (_s, _a, _adapter, _p, _ref, guard) => {
      guard(resolveInstalledRuntimeRelease(f.home));
      admitReplacement(f);
      throw new Error('Resume failed');
    });
    await expect(f.migrate()).rejects.toThrow('Resume failed');
    expect(f.copied).not.toHaveBeenCalled();
    expect(f.operations.resume).toHaveBeenCalledTimes(1);
    expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
  } finally {
    await f.close();
  }
});

it('preserves the manual legacy stop and resume callbacks without an independent binding', async () => {
  const f = fixture();
  try {
    await migrateSessionAccount(
      { ...f.deps, runtimes: undefined, runtimeControls: undefined },
      f.session.id,
      f.target.id,
      () => true,
      f.operations,
    );
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.operations.kill).toHaveBeenCalledTimes(1);
    expect(f.operations.resume).toHaveBeenCalledTimes(1);
    expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
  } finally {
    await f.close();
  }
});

it('rechecks a reviewed preflight inside the stop review before stopping', async () => {
  const f = fixture();
  try {
    f.operations.preflight.mockImplementation(async (_id, state) => {
      expect(state).toBe(f.state);
      expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('running');
      return reviewed('a');
    });
    await f.migrate({ expectedPreflight: 'a'.repeat(64) });
    expect(f.operations.preflight).toHaveBeenCalledTimes(1);
    expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
  } finally {
    await f.close();
  }
});

it('bounds the recheck by the time the stop queue asked the owner for its state', async () => {
  const f = fixture();
  try {
    await f.migrate({ expectedPreflight: 'a'.repeat(64) });
    expect(f.operations.preflight).toHaveBeenCalledWith(f.session.id, f.state, ASKED_AT_MS);
  } finally {
    await f.close();
  }
});

it('answers migration_review_changed and stops nothing when the preflight changed', async () => {
  const f = fixture();
  try {
    f.operations.preflight.mockResolvedValue(reviewed('b'));
    await expect(f.migrate({ expectedPreflight: 'a'.repeat(64) })).rejects.toMatchObject({
      status: 409,
      code: 'migration_review_changed',
    });
    expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('running');
    expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    expect(f.copied).not.toHaveBeenCalled();
    expect(f.operations.resume).not.toHaveBeenCalled();
    expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual([]);
  } finally {
    await f.close();
  }
});

it('checks a reviewed preflight without an owner before the legacy stop', async () => {
  const f = fixture();
  try {
    f.operations.preflight.mockResolvedValue(reviewed('b'));
    await expect(
      migrateSessionAccount(
        { ...f.deps, runtimes: undefined, runtimeControls: undefined },
        f.session.id,
        f.target.id,
        () => true,
        f.operations,
        { expectedPreflight: 'a'.repeat(64) },
      ),
    ).rejects.toMatchObject({ code: 'migration_review_changed' });
    expect(f.operations.preflight).toHaveBeenCalledWith(f.session.id, null);
    expect(f.operations.kill).not.toHaveBeenCalled();
    expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
  } finally {
    await f.close();
  }
});

it('says the switch ran only once the stop review passed, for the 30 minute guard (K13)', async () => {
  const f = fixture();
  try {
    const committed = vi.fn(() => {
      // Inside the stop queue, after the review: the owner is not stopped yet.
      expect(f.operations.preflight).toHaveBeenCalledTimes(1);
      expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('running');
    });
    await f.migrate({ expectedPreflight: 'a'.repeat(64), committed });
    expect(committed).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }

  // Refused by its own review: it never ran.
  const g = fixture();
  try {
    g.operations.preflight.mockResolvedValue(reviewed('b'));
    const committed = vi.fn();
    await expect(g.migrate({ expectedPreflight: 'a'.repeat(64), committed })).rejects.toMatchObject(
      { code: 'migration_review_changed' },
    );
    expect(committed).not.toHaveBeenCalled();
  } finally {
    await g.close();
  }

  // Without an owner: once the review passed, before the legacy stop.
  const h = fixture();
  try {
    const committed = vi.fn(() => expect(h.operations.kill).not.toHaveBeenCalled());
    await migrateSessionAccount(
      { ...h.deps, runtimes: undefined, runtimeControls: undefined },
      h.session.id,
      h.target.id,
      () => true,
      h.operations,
      { expectedPreflight: 'a'.repeat(64), committed },
    );
    expect(committed).toHaveBeenCalledTimes(1);
    expect(h.operations.kill).toHaveBeenCalledTimes(1);
  } finally {
    await h.close();
  }
});

it('skips the preflight when no reviewed fingerprint is sent', async () => {
  const f = fixture();
  try {
    await f.migrate();
    expect(f.operations.preflight).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

it('hands the continue prompt to the resume operation on the target', async () => {
  const f = fixture();
  try {
    await f.migrate({ prompt: 'Continue from where you stopped.' });
    expect(f.operations.resume).toHaveBeenCalledTimes(1);
    const [session, account, , , ref, , prompt] = f.operations.resume.mock.calls[0]!;
    expect(session.id).toBe(f.session.id);
    expect(account).toEqual(f.target);
    expect(ref).toBe('exact-ref');
    expect(prompt).toBe('Continue from where you stopped.');
  } finally {
    await f.close();
  }
});

it('sends no prompt on the manual path', async () => {
  const f = fixture();
  try {
    await f.migrate();
    expect(f.operations.resume).toHaveBeenCalledTimes(1);
    expect(f.operations.resume.mock.calls[0]![6]).toBeUndefined();
  } finally {
    await f.close();
  }
});

describe('an automatic switch that may interrupt nothing', () => {
  const young = {
    pid: 4242,
    term: 'main',
    command: 'sleep 600',
    kind: 'process' as const,
    elapsed_seconds: 1,
  };

  it.each([
    ['a process younger than the fingerprint threshold', { processes: [young] }],
    ['entries past the list bound', { omitted: 1 }],
    ['a running turn', { busy: true }],
    ['processes it could not list', { processes: null, reason: 'inspection_failed' as const }],
  ])('refuses inside the stop review on %s, stopping nothing', async (_name, change) => {
    const f = fixture();
    try {
      f.operations.preflight.mockResolvedValue(reviewed('a', change));
      await expect(
        f.migrate({ expectedPreflight: 'a'.repeat(64), refuseInterruption: true }),
      ).rejects.toMatchObject({ status: 409, code: 'migration_review_changed' });
      expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('running');
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      expect(f.operations.resume).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('switches when the recomputed preflight lists only MCP servers', async () => {
    const f = fixture();
    try {
      f.operations.preflight.mockResolvedValue(
        reviewed('a', { processes: [{ ...young, kind: 'mcp', command: 'node' }] }),
      );
      await f.migrate({ expectedPreflight: 'a'.repeat(64), refuseInterruption: true });
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
    } finally {
      await f.close();
    }
  });

  it('keeps the manual review unchanged: a young process alone does not refuse', async () => {
    const f = fixture();
    try {
      f.operations.preflight.mockResolvedValue(reviewed('a', { processes: [young] }));
      await f.migrate({ expectedPreflight: 'a'.repeat(64) });
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
    } finally {
      await f.close();
    }
  });
});

/**
 * The fixture with a shared conversation store and no copy fallback, as Claude
 * Code has: the target sees the conversation once an adoption answers `linked`.
 * `adoptions` are the outcomes of the adoptions in order, then `busy` for ever.
 */
function sharedStore(
  f: ReturnType<typeof fixture>,
  platform: NodeJS.Platform,
  adoptions: ShareOutcome[],
  probe: ShareOutcome = 'linked',
) {
  let visible = false;
  // Whether the source still sees it, and whether relinking the source fixes that.
  const source = { visible: true, relinks: true };
  const next = () => {
    const outcome = adoptions.shift() ?? 'busy';
    if (outcome === 'linked') visible = true;
    return outcome;
  };
  const hasConversation = vi.fn(async (_ref: string, account: { id: number }) =>
    account.id === f.target.id ? visible : source.visible,
  );
  Object.assign(f.deps.adapters.get('runtime-test'), {
    migrateSession: undefined,
    conversationShare: {
      storeParent: () => f.home,
      locateStoreDir: () => f.home,
      sessionFiles: () => ({ inStore: [], perAccount: [] }),
    },
    hasConversation,
  });
  const share = {
    probeLinks: vi.fn(async (_session: unknown, _target: unknown) => probe),
    adoptInto: vi.fn(async (_session: unknown, _target: unknown) => next()),
    adoptIfNeeded: vi.fn(async (_session: unknown) => {
      const outcome = next();
      return outcome !== 'busy' && outcome !== 'absent';
    }),
    backfillAccount: vi.fn(async (_account: unknown) => {
      if (source.relinks) source.visible = true;
    }),
  };
  const sleep = vi.fn(async (_ms: number) => {});
  let authorised = true;
  const deps = { ...f.deps, platform, share: share as unknown as ConversationShare };
  const operations = { ...f.operations, sleep };
  return {
    share,
    sleep,
    hasConversation,
    source,
    revoke: () => {
      authorised = false;
    },
    migrate: (options?: Parameters<typeof migrateSessionAccount>[5]) =>
      migrateSessionAccount(deps, f.session.id, f.target.id, () => authorised, operations, options),
  };
}

describe('a switch never leaves the session stopped', () => {
  it('retries a busy adoption on Windows and switches once the target sees the conversation', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', ['busy', 'busy', 'linked']);
      await s.migrate({ prompt: 'Continue.' });
      expect(s.share.adoptInto).toHaveBeenCalledTimes(3);
      expect(s.share.adoptInto).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: f.session.id }),
        f.target,
      );
      expect(s.share.adoptIfNeeded).not.toHaveBeenCalled();
      expect(s.sleep.mock.calls.map(([ms]) => ms)).toEqual([200, 400]);
      expect(f.operations.resume).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: f.session.id }),
        f.target,
        expect.anything(),
        f.profile.id,
        'exact-ref',
        expect.any(Function),
        'Continue.',
        f.events.list(f.session.id).find(({ type }) => type === 'migrated')!.id,
      );
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
    } finally {
      await f.close();
    }
  });

  it('resumes on the source without the prompt when the target still cannot see the conversation (Windows)', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', []);
      await expect(s.migrate({ prompt: 'Continue.' })).rejects.toMatchObject({
        status: 409,
        code: 'migration_unsupported',
        message: expect.stringMatching(
          /switch was not done and the session continues on the original account/,
        ),
      });
      // Bounded: a few attempts, under five seconds of waiting in all.
      expect(s.share.adoptInto.mock.calls.length).toBeGreaterThan(1);
      expect(s.share.adoptInto.mock.calls.length).toBeLessThanOrEqual(6);
      const waited = s.sleep.mock.calls.reduce((sum, [ms]) => sum + ms, 0);
      expect(waited).toBeLessThan(5_000);
      expect(f.stop).toHaveBeenCalledTimes(1);
      expect(f.operations.resume).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: f.session.id }),
        f.account,
        expect.anything(),
        f.profile.id,
        'exact-ref',
        expect.any(Function),
        undefined,
      );
      expect(f.operations.carryAccountState).not.toHaveBeenCalled();
      // The source still sees the conversation, so nothing is relinked.
      expect(s.share.backfillAccount).not.toHaveBeenCalled();
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual(['killed', 'resumed']);
    } finally {
      await f.close();
    }
  });

  it('refuses before anything stops when an account cannot hold a link to the store', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', ['linked'], 'unlinkable');
      await expect(s.migrate()).rejects.toMatchObject({
        status: 409,
        code: 'migration_unsupported',
        message: expect.stringMatching(/nothing was stopped/),
      });
      expect(s.share.probeLinks).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: f.session.id }),
        f.target,
      );
      expect(f.stop).not.toHaveBeenCalled();
      expect(s.share.adoptInto).not.toHaveBeenCalled();
      expect(f.operations.resume).not.toHaveBeenCalled();
      expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('running');
    } finally {
      await f.close();
    }
  });

  it('goes on when the probe finds the store busy, since a retry may pass', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', ['linked'], 'busy');
      await s.migrate();
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
    } finally {
      await f.close();
    }
  });

  it('says the session is stopped when the resume on the source fails too', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', []);
      f.operations.resume.mockRejectedValue(new Error('Launch failed'));
      await expect(s.migrate({ prompt: 'Continue.' })).rejects.toMatchObject({
        status: 409,
        code: 'migration_unsupported',
        message: expect.stringMatching(/could not be resumed on the original account.*Resume/),
      });
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.operations.resume.mock.calls[0]![1]).toEqual(f.account);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      expect(f.sessions.get(f.session.id).status).toBe('exited');
      expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual(['killed']);
    } finally {
      await f.close();
    }
  });

  it('relinks the source before resuming there when an adoption left it without its link', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', []);
      // An adoption moved the store and could not link it back in place.
      s.share.adoptInto.mockImplementation(async () => {
        s.source.visible = false;
        return 'busy';
      });
      await expect(s.migrate({ prompt: 'Continue.' })).rejects.toMatchObject({
        message: expect.stringMatching(/continues on the original account/),
      });
      expect(s.share.backfillAccount).toHaveBeenCalledExactlyOnceWith(f.account);
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.operations.resume.mock.calls[0]![1]).toEqual(f.account);
    } finally {
      await f.close();
    }
  });

  it('does not claim a resume on the source that cannot see the conversation', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', []);
      s.source.relinks = false;
      s.share.adoptInto.mockImplementation(async () => {
        s.source.visible = false;
        return 'busy';
      });
      await expect(s.migrate({ prompt: 'Continue.' })).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/could not be resumed on the original account/),
      });
      expect(s.share.backfillAccount).toHaveBeenCalledTimes(1);
      expect(f.operations.resume).not.toHaveBeenCalled();
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      expect(f.sessions.get(f.session.id).status).toBe('exited');
      expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual(['killed']);
    } finally {
      await f.close();
    }
  });

  it('does not resume anything once authority is lost after the stop', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', []);
      s.sleep.mockImplementation(async () => s.revoke());
      await expect(s.migrate()).rejects.toMatchObject({ code: 'upstream_expired' });
      expect(s.share.adoptInto).toHaveBeenCalledTimes(1);
      expect(f.operations.resume).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('does not resume on the source after the session was archived', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', []);
      s.share.adoptInto.mockImplementation(async () => {
        f.sessions.setStatus(f.session.id, 'archived');
        return 'busy';
      });
      await expect(s.migrate()).rejects.toMatchObject({ code: 'session_changed' });
      expect(f.operations.resume).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('POSIX: probes nothing, retries nothing and resumes on the source', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'linux', ['busy']);
      await expect(s.migrate({ prompt: 'Continue.' })).rejects.toMatchObject({
        status: 409,
        code: 'migration_unsupported',
      });
      expect(s.share.probeLinks).not.toHaveBeenCalled();
      expect(s.share.adoptInto).not.toHaveBeenCalled();
      expect(s.share.adoptIfNeeded).toHaveBeenCalledTimes(1);
      expect(s.sleep).not.toHaveBeenCalled();
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.operations.resume.mock.calls[0]![1]).toEqual(f.account);
      expect(f.operations.resume.mock.calls[0]![6]).toBeUndefined();
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    } finally {
      await f.close();
    }
  });

  it('POSIX: a switch that shares the conversation makes the same calls as before', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'darwin', ['linked']);
      await s.migrate();
      expect(s.share.probeLinks).not.toHaveBeenCalled();
      expect(s.share.adoptInto).not.toHaveBeenCalled();
      expect(s.share.adoptIfNeeded).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: f.session.id }),
      );
      expect(s.sleep).not.toHaveBeenCalled();
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.operations.resume.mock.calls[0]![1]).toEqual(f.target);
      expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual(['killed', 'migrated']);
    } finally {
      await f.close();
    }
  });

  it('does not start a session that was not running when the switch fails', async () => {
    const f = fixture();
    try {
      f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
        f.sessions.setStatus(f.session.id, 'exited'),
      );
      const s = sharedStore(f, 'linux', ['busy']);
      await expect(s.migrate()).rejects.toMatchObject({
        status: 409,
        code: 'migration_unsupported',
        message: 'The other account cannot see this conversation yet.',
      });
      expect(f.operations.resume).not.toHaveBeenCalled();
      expect(f.sessions.get(f.session.id).status).toBe('exited');
    } finally {
      await f.close();
    }
  });

  it('resumes on the source after the legacy stop too', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'linux', ['busy']);
      await expect(
        migrateSessionAccount(
          {
            ...f.deps,
            platform: 'linux',
            share: s.share as unknown as ConversationShare,
            runtimes: undefined,
            runtimeControls: undefined,
          },
          f.session.id,
          f.target.id,
          () => true,
          f.operations,
        ),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/continues on the original account/),
      });
      expect(f.operations.kill).toHaveBeenCalledTimes(1);
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.operations.resume.mock.calls[0]![1]).toEqual(f.account);
    } finally {
      await f.close();
    }
  });

  it('resumes on the source when a copy fallback fails after the stop', async () => {
    const f = fixture();
    try {
      f.copied.mockRejectedValue(new Error('copy failed at /home/someone'));
      await expect(f.migrate()).rejects.toMatchObject({
        status: 409,
        code: 'migration_unsupported',
        // Only ApiError text is repeated: anything else may hold a path.
        message:
          'The conversation could not be moved. The switch was not done and the session continues on the original account.',
      });
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.operations.resume.mock.calls[0]![1]).toEqual(f.account);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    } finally {
      await f.close();
    }
  });

  /** The resume calls' accounts, in order. */
  const resumedOn = (f: ReturnType<typeof fixture>) =>
    f.operations.resume.mock.calls.map(([, account]) => account.id);

  it('resumes on the source when the target was logged out during its launch', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'linux', ['linked']);
      f.accounts.setLoggedIn(f.target.id, true);
      f.operations.resume.mockImplementation(async (_s, account, _a, _p, _r, guard) => {
        // The guard is the last check before durable launch intent, so this
        // refusal launched nothing on the target.
        if (account.id === f.target.id) f.accounts.setLoggedIn(f.target.id, false);
        guard(resolveInstalledRuntimeRelease(f.home));
      });
      await expect(s.migrate({ prompt: 'Continue.' })).rejects.toMatchObject({
        status: 409,
        code: 'session_changed',
        message: expect.stringMatching(
          /switch was not done and the session continues on the original account/,
        ),
      });
      expect(resumedOn(f)).toEqual([f.target.id, f.account!.id]);
      expect(f.operations.resume.mock.calls[1]![6]).toBeUndefined();
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      expect(f.undoCarry).toHaveBeenCalledTimes(1);
      // K3: the marker was recorded before the target's launch, and is withdrawn.
      expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual([
        'killed',
        'migrated',
        'migration_withdrawn',
        'resumed',
      ]);
    } finally {
      await f.close();
    }
  });

  it('resumes on the source when the target launch is refused before its guard runs', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'win32', ['linked']);
      f.operations.resume.mockImplementation(async (_s, account, _a, _p, _r, guard) => {
        // A refusal before any launch intent, such as a stored launch option
        // the target cannot take or a host without a usable service manager.
        if (account.id === f.target.id) throw new Error('No usable service manager');
        guard(resolveInstalledRuntimeRelease(f.home));
      });
      await expect(s.migrate()).rejects.toMatchObject({
        status: 409,
        code: 'migration_unsupported',
        message:
          'The conversation could not be moved. The switch was not done and the session continues on the original account.',
      });
      expect(resumedOn(f)).toEqual([f.target.id, f.account!.id]);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    } finally {
      await f.close();
    }
  });

  it('resumes on the source when the launcher refuses after the guard and before intent', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'linux', ['linked']);
      f.operations.resume.mockImplementation(async (_s, account, _a, _p, _r, guard) => {
        guard(resolveInstalledRuntimeRelease(f.home));
        // As the provider's runtime protocol check does: nothing recorded yet.
        if (account.id === f.target.id) throw new Error('runtime_provider_unsupported');
      });
      await expect(s.migrate()).rejects.toMatchObject({
        message: expect.stringMatching(/continues on the original account/),
      });
      expect(resumedOn(f)).toEqual([f.target.id, f.account!.id]);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    } finally {
      await f.close();
    }
  });

  it('leaves the session on the target once its launch intent is recorded', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'linux', ['linked']);
      f.operations.resume.mockImplementation(async (_s, _a, _adapter, _p, _r, guard) => {
        guard(resolveInstalledRuntimeRelease(f.home));
        admitReplacement(f);
        throw new Error('Launch reply lost');
      });
      await expect(s.migrate()).rejects.toThrow('Launch reply lost');
      expect(resumedOn(f)).toEqual([f.target.id]);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
      expect(f.undoCarry).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('resumes on the source when a legacy launch is refused before its spawn', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'linux', ['linked']);
      f.operations.resume.mockImplementation(async (_s, account, _a, _p, _r, guard) => {
        if (account.id === f.target.id) throw new Error('Lifecycle bridge refused');
        guard();
      });
      await expect(
        migrateSessionAccount(
          {
            ...f.deps,
            platform: 'linux',
            share: s.share as unknown as ConversationShare,
            runtimes: undefined,
            runtimeControls: undefined,
          },
          f.session.id,
          f.target.id,
          () => true,
          f.operations,
        ),
      ).rejects.toMatchObject({ message: expect.stringMatching(/continues on the original/) });
      expect(resumedOn(f)).toEqual([f.target.id, f.account!.id]);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
    } finally {
      await f.close();
    }
  });

  it('leaves a legacy session on the target once its guard passed before the spawn', async () => {
    const f = fixture();
    try {
      const s = sharedStore(f, 'linux', ['linked']);
      f.operations.resume.mockImplementation(async (_s, _a, _adapter, _p, _r, guard) => {
        // The legacy path runs the guard just before the PTY spawn.
        guard();
        throw new Error('Spawn failed');
      });
      await expect(
        migrateSessionAccount(
          {
            ...f.deps,
            platform: 'linux',
            share: s.share as unknown as ConversationShare,
            runtimes: undefined,
            runtimeControls: undefined,
          },
          f.session.id,
          f.target.id,
          () => true,
          f.operations,
        ),
      ).rejects.toThrow('Spawn failed');
      expect(resumedOn(f)).toEqual([f.target.id]);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
    } finally {
      await f.close();
    }
  });
});

describe('task carry-over', () => {
  it('carries per-account state after the clean exit and before the account changes', async () => {
    const f = fixture();
    try {
      f.operations.carryAccountState.mockImplementation(() => {
        expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe('exited');
        expect(f.copied).toHaveBeenCalledTimes(1);
        expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
        expect(f.operations.resume).not.toHaveBeenCalled();
        return null;
      });
      await f.migrate();
      expect(f.operations.carryAccountState).toHaveBeenCalledTimes(1);
      expect(f.operations.carryAccountState).toHaveBeenCalledWith(
        'exact-ref',
        f.account,
        f.target,
        f.deps.adapters.get('runtime-test'),
      );
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
      expect(f.undoCarry).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('carries nothing when the migration is refused before the stop', async () => {
    const f = fixture();
    try {
      f.operations.preflight.mockResolvedValue(reviewed('b'));
      await expect(f.migrate({ expectedPreflight: 'a'.repeat(64) })).rejects.toMatchObject({
        code: 'migration_review_changed',
      });
      expect(f.operations.carryAccountState).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('rolls the carry back with the account when the launch fails before admission', async () => {
    const f = fixture();
    try {
      // Refused before admission: nothing started on the target, so the
      // session resumes on its own account.
      f.operations.resume.mockRejectedValueOnce(new Error('Resume failed'));
      await expect(f.migrate()).rejects.toMatchObject({
        message: expect.stringMatching(/continues on the original account/),
      });
      expect(f.operations.resume).toHaveBeenCalledTimes(2);
      expect(f.operations.resume.mock.calls[1]![1]).toEqual(f.account);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      expect(f.undoCarry).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it('keeps the carry while a shared-store session stays on the target after a failed launch', async () => {
    const f = fixture();
    try {
      Object.assign(f.deps.adapters.get('runtime-test'), {
        conversationShare: {
          storeParent: () => f.home,
          locateStoreDir: () => f.home,
          sessionFiles: () => ({ inStore: [], perAccount: [] }),
        },
        hasConversation: () => true,
      });
      // A launch that failed after its intent was recorded may have started.
      f.operations.resume.mockImplementation(async (_s, _a, _adapter, _p, _ref, guard) => {
        guard(resolveInstalledRuntimeRelease(f.home));
        admitReplacement(f);
        throw new Error('Resume failed');
      });
      await expect(f.migrate()).rejects.toThrow('Resume failed');
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
      expect(f.undoCarry).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('keeps the carry when the session changed after it and the account was not restored', async () => {
    const f = fixture();
    try {
      f.operations.carryAccountState.mockImplementation(() => {
        f.db
          .prepare('UPDATE accounts SET config_dir = ? WHERE id = ?')
          .run(join(f.home, 'changed'), f.account!.id);
        return {
          carry: { copied: 1, kept: 0, removed: 0, skipped: 0, rollback: f.undoCarry },
          incomplete: false,
        };
      });
      await expect(f.migrate()).rejects.toMatchObject({ code: 'session_changed' });
      expect(f.undoCarry).not.toHaveBeenCalled();
      expect(f.operations.resume).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('goes on with the migration when the carry throws', async () => {
    const f = fixture();
    try {
      f.operations.carryAccountState.mockImplementation(() => {
        throw new Error('unexpected');
      });
      await f.migrate();
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
    } finally {
      await f.close();
    }
  });
});

/**
 * Folder trust (SPEC §5, "Folder trust"): the owner's acceptance of the
 * session's folder on the source account is recorded in the target once the
 * source has stopped and the reviewed impact held, before the account changes,
 * so a switch refused by its own checks writes nothing (K16 review). An
 * automatic switch refuses before anything stops when the read-only outlook
 * says the agent would ask, and goes back to the source if the carry itself
 * then cannot reach the target.
 */
describe('folder trust', () => {
  it('carries the answer after the source stopped and before the account changes', async () => {
    const f = fixture();
    try {
      // Recorded, not asserted inside: the switch reads a throw from the carry as `asks`.
      let seen: unknown[] = [];
      f.operations.carryFolderTrust.mockImplementation(() => {
        seen = [
          f.stop.mock.calls.length,
          f.runtimes.get(f.binding.runtime_id)?.state,
          f.sessions.get(f.session.id).account_id,
          f.operations.resume.mock.calls.length,
        ];
        return 'carried';
      });
      await f.migrate({ expectedPreflight: 'a'.repeat(64) });
      expect(seen).toEqual([1, 'exited', f.account!.id, 0]);
      expect(f.operations.carryFolderTrust).toHaveBeenCalledTimes(1);
      expect(f.operations.carryFolderTrust).toHaveBeenCalledWith(
        f.account,
        f.target,
        f.deps.adapters.get('runtime-test'),
        f.sessions.get(f.session.id).worktree_path,
      );
      // A switch by hand reads no outlook of its own: its review already said it.
      expect(f.operations.folderTrustOutlook).not.toHaveBeenCalled();
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it('carries nothing when the reviewed impact changed inside the stop queue', async () => {
    const f = fixture();
    try {
      f.operations.preflight.mockResolvedValue(reviewed('b'));
      await expect(f.migrate({ expectedPreflight: 'a'.repeat(64) })).rejects.toMatchObject({
        code: 'migration_review_changed',
      });
      expect(f.operations.carryFolderTrust).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('carries nothing when the session changed while it stopped', async () => {
    const f = fixture();
    try {
      f.stop.mockImplementationOnce(async () => {
        f.sessions.setTitle(f.session.id, 'changed meanwhile');
        f.sessions.setStatus(f.session.id, 'archived');
      });
      await expect(f.migrate()).rejects.toMatchObject({ code: 'session_changed' });
      expect(f.operations.carryFolderTrust).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('goes on by hand when the agent will ask, and when the carry throws', async () => {
    for (const answer of ['asks', 'throws'] as const) {
      const f = fixture();
      try {
        f.operations.carryFolderTrust.mockImplementation(() => {
          if (answer === 'throws') throw new Error('unexpected');
          return answer;
        });
        await f.migrate();
        expect(f.operations.resume).toHaveBeenCalledTimes(1);
        expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
      } finally {
        await f.close();
      }
    }
  });

  it.each(['asks', 'throws'] as const)(
    'refuses an automatic switch with nothing stopped or written when the outlook %s',
    async (answer) => {
      const f = fixture();
      try {
        f.operations.folderTrustOutlook.mockImplementation(() => {
          if (answer === 'throws') throw new Error('unexpected');
          return 'asks';
        });
        await expect(
          f.migrate({
            expectedPreflight: 'a'.repeat(64),
            refuseInterruption: true,
            requireFolderTrust: true,
          }),
        ).rejects.toMatchObject({
          code: 'migration_folder_trust',
          message: expect.stringMatching(/would ask whether to trust this folder/),
        });
        expect(f.operations.folderTrustOutlook).toHaveBeenCalledWith(
          f.account,
          f.target,
          f.deps.adapters.get('runtime-test'),
          f.sessions.get(f.session.id).worktree_path,
        );
        expect(f.stop).not.toHaveBeenCalled();
        expect(f.operations.kill).not.toHaveBeenCalled();
        expect(f.operations.carryFolderTrust).not.toHaveBeenCalled();
        expect(f.operations.carryAccountState).not.toHaveBeenCalled();
        expect(f.operations.resume).not.toHaveBeenCalled();
        expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
        expect(f.runtimes.ownerOf(f.session.id)?.runtime_id).toBe(f.binding.runtime_id);
      } finally {
        await f.close();
      }
    },
  );

  it.each(['asks', 'throws'] as const)(
    'sends an automatic switch back to the source when the carry %s after the stop',
    async (answer) => {
      const f = fixture();
      try {
        f.operations.carryFolderTrust.mockImplementation(() => {
          if (answer === 'throws') throw new Error('unexpected');
          return 'asks';
        });
        await expect(f.migrate({ requireFolderTrust: true })).rejects.toMatchObject({
          code: 'migration_folder_trust',
        });
        expect(f.stop).toHaveBeenCalledTimes(1);
        expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
        // Resumed where it was, on the source, and its carried task list went back.
        expect(f.operations.resume).toHaveBeenCalledTimes(1);
        expect(f.operations.resume.mock.calls[0]![1]).toEqual(f.account);
        expect(f.undoCarry).toHaveBeenCalledTimes(1);
      } finally {
        await f.close();
      }
    },
  );

  it.each(['carried', 'trusted'] as const)(
    'lets an automatic switch go on when the answer is %s',
    async (answer) => {
      const f = fixture();
      try {
        f.operations.folderTrustOutlook.mockReturnValue(answer);
        f.operations.carryFolderTrust.mockReturnValue(answer);
        await f.migrate({ requireFolderTrust: true });
        expect(f.operations.resume).toHaveBeenCalledTimes(1);
        expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
      } finally {
        await f.close();
      }
    },
  );

  it('lets an automatic switch go on for an agent without the question', async () => {
    const f = fixture();
    try {
      f.operations.folderTrustOutlook.mockReturnValue(null);
      f.operations.carryFolderTrust.mockReturnValue(null);
      await f.migrate({ requireFolderTrust: true });
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it('reads and carries nothing when the switch is refused before its checks pass', async () => {
    const f = fixture();
    try {
      f.operations.prepareLaunch.mockRejectedValueOnce(new Error('retention'));
      await expect(f.migrate({ requireFolderTrust: true })).rejects.toThrow('retention');
      expect(f.operations.folderTrustOutlook).not.toHaveBeenCalled();
      expect(f.operations.carryFolderTrust).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
});

/**
 * Account switching K26.4 and K26.5 (R4): the switch in flight is recorded
 * with the stop request, and a failure decides what the record keeps.
 */
describe('the switch record (K26.4, K26.5)', () => {
  it('is written with the message and the claim in the stop request, after the last review', async () => {
    const f = fixture();
    try {
      const committed = vi.fn(() => {
        // The claim's mark and the record are one transaction.
        expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
      });
      f.operations.resume.mockImplementationOnce(async (_s, _a, _ad, _p, _r, guard) => {
        const record = parseSwitchRecord(f.sessions.switchRecord(f.session.id));
        expect(record).toMatchObject({
          runtime: f.binding.runtime_id,
          ref: 'exact-ref',
          from: f.account!.id,
          to: f.target.id,
        });
        expect(record).not.toHaveProperty('peer');
        guard(resolveInstalledRuntimeRelease(f.home));
      });
      await f.migrate({ prompt: 'Continue.', committed });
      expect(committed).toHaveBeenCalledTimes(1);
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it('records nothing when the stop is refused', async () => {
    const f = fixture();
    try {
      const committed = vi.fn();
      f.operations.preflight.mockResolvedValue(reviewed('b'));
      await expect(
        f.migrate({ prompt: 'Continue.', committed, expectedPreflight: 'a'.repeat(64) }),
      ).rejects.toMatchObject({ code: 'migration_review_changed' });
      expect(f.sessions.switchRecord(f.session.id)).toBeNull();
      expect(f.sessions.pendingContinue(f.session.id)).toBeNull();
      expect(committed).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it("marks a peer move's continue", async () => {
    const f = fixture();
    try {
      let peer: unknown;
      f.operations.resume.mockImplementationOnce(async () => {
        peer = parseSwitchRecord(f.sessions.switchRecord(f.session.id))?.peer;
        throw new Error('stop here');
      });
      await expect(
        f.migrate({ prompt: 'Continue.', skip: 'target_account', carryTrust: true }),
      ).rejects.toThrow();
      expect(peer).toBe(true);
    } finally {
      await f.close();
    }
  });

  it('keeps the record and skips the return to the source while the daemon closes', async () => {
    const f = fixture();
    try {
      f.operations.resume.mockRejectedValueOnce(new Error('closing'));
      const operations = { ...f.operations, closing: () => true };
      await expect(
        migrateSessionAccount(f.deps, f.session.id, f.target.id, () => true, operations, {
          prompt: 'Continue.',
        }),
      ).rejects.toThrow('closing');
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.sessions.switchRecord(f.session.id)).not.toBeNull();
      expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
    } finally {
      await f.close();
    }
  });

  // Second check, switches finding 1: a closing refusal after the account
  // change leaves the chat where a hard kill would, on the target, so the next
  // boot continues there and never sends the message on the source.
  it('leaves the account on the target, as a crash would, when the target launch fails while the daemon closes', async () => {
    const f = fixture();
    try {
      f.operations.resume.mockRejectedValueOnce(
        new ApiError(503, 'host_maintenance', 'Runtime launcher is closing'),
      );
      const operations = { ...f.operations, closing: () => true };
      await expect(
        migrateSessionAccount(f.deps, f.session.id, f.target.id, () => true, operations, {
          prompt: 'Continue.',
        }),
      ).rejects.toMatchObject({ code: 'host_maintenance' });
      expect(f.sessions.get(f.session.id).account_id).toBe(f.target.id);
      // Nothing copied back, nothing carried back and no withdrawn marker.
      expect(f.copied).toHaveBeenCalledTimes(1);
      expect(f.undoCarry).not.toHaveBeenCalled();
      expect(f.events.list(f.session.id).map(({ type }) => type)).toEqual(['killed', 'migrated']);
      expect(parseSwitchRecord(f.sessions.switchRecord(f.session.id))?.to).toBe(f.target.id);
      expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
    } finally {
      await f.close();
    }
  });

  // Second check, switches finding 6: the account, the choice and the skip
  // are one write, so a cut between them never leaves a mixed chat.
  it('writes the account and a move choice together, or neither', async () => {
    const f = fixture();
    try {
      const setLaunchOptions = vi
        .spyOn(f.sessions, 'setLaunchOptions')
        .mockImplementationOnce(() => {
          throw new Error('cut off');
        });
      const operations = { ...f.operations, closing: () => true };
      await expect(
        migrateSessionAccount(f.deps, f.session.id, f.target.id, () => true, operations, {
          prompt: 'Continue.',
          launchOptions: { model: null, effort: null },
        }),
      ).rejects.toThrow('cut off');
      setLaunchOptions.mockRestore();
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      expect(f.operations.resume).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it("keeps only the message when Shut down's fence refused the target", async () => {
    const f = fixture();
    try {
      f.operations.resume.mockRejectedValueOnce(
        ApiError.conflict('host_shutting_down', 'Puddle is shutting down on this host.'),
      );
      await expect(f.migrate({ prompt: 'Continue.' })).rejects.toMatchObject({
        code: 'host_shutting_down',
      });
      expect(f.operations.resume).toHaveBeenCalledTimes(1);
      expect(f.sessions.switchRecord(f.session.id)).toBeNull();
      expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
    } finally {
      await f.close();
    }
  });

  it('returns to the source as before on any other failure, and ends the record and message', async () => {
    const f = fixture();
    try {
      f.operations.resume.mockRejectedValueOnce(new Error('target refused'));
      await expect(f.migrate({ prompt: 'Continue.' })).rejects.toThrow();
      // The source's resume, without the message (W3).
      expect(f.operations.resume).toHaveBeenCalledTimes(2);
      expect(f.operations.resume.mock.calls[1]![6]).toBeUndefined();
      expect(f.sessions.switchRecord(f.session.id)).toBeNull();
      expect(f.sessions.pendingContinue(f.session.id)).toBeNull();
    } finally {
      await f.close();
    }
  });
});

describe('a switch whose stop is not confirmed (K26.5)', () => {
  for (const closing of [false, true])
    it(`${closing ? 'keeps' : 'ends'} its record when the daemon ${closing ? 'closes' : 'stays'}`, async () => {
      const f = fixture();
      try {
        f.stop.mockImplementationOnce(async (_id, _authority, review, intent) => {
          await review?.(f.state, ASKED_AT_MS);
          intent?.();
          throw ApiError.conflict('runtime_stop_unconfirmed', 'not confirmed');
        });
        await expect(
          migrateSessionAccount(
            f.deps,
            f.session.id,
            f.target.id,
            () => true,
            { ...f.operations, closing: () => closing },
            { prompt: 'Continue.' },
          ),
        ).rejects.toMatchObject({ code: 'runtime_stop_unconfirmed' });
        expect(f.operations.resume).not.toHaveBeenCalled();
        if (closing) {
          expect(f.sessions.switchRecord(f.session.id)).not.toBeNull();
          expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
        } else {
          expect(f.sessions.switchRecord(f.session.id)).toBeNull();
          expect(f.sessions.pendingContinue(f.session.id)).toBeNull();
        }
      } finally {
        await f.close();
      }
    });
});

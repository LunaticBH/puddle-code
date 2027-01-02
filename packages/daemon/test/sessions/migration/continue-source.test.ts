import { describe, expect, it, vi } from 'vitest';
import type { MigrationPreflight, RuntimeState } from '@puddle/shared';
import { continueOnSourceAccount } from '../../../src/sessions/migration/continue-source.js';
import { parseSwitchRecord } from '../../../src/sessions/migration/switch-record.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import type { RuntimeControls } from '../../../src/runtime/controller/controls.js';
import type { MarkerFileSync } from '../../../src/sessions/onboarding.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { runtimeTestAdapter } from '../../helpers/runtime-test-adapter.js';
import { runtimeRelease } from '../../helpers/runtime-release.js';
import { resolveInstalledRuntimeRelease } from '../../../src/runtime/lifecycle/release.js';

/**
 * The second decision at a reset continues on the same account when it reset
 * first (SPEC §5, "Auto-continue"; K13): the session is stopped if its agent
 * still runs, then resumed on the account it was on with the continue
 * message. No account changes, so no account switch marker is recorded: the
 * chat shows the Resume marker, which folds the message (fork 78).
 */

const ASKED_AT_MS = 1_700_000_000_000;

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

type Operations = Parameters<typeof continueOnSourceAccount>[3];

function fixture(status: 'waiting_input' | 'exited' = 'waiting_input') {
  const f = runtimeDatabase('interactive');
  const accounts = new AccountStore(f.db);
  f.sessions.setAgentSessionRef(f.session.id, 'exact-ref');
  f.sessions.setStatus(f.session.id, status);
  if (status === 'waiting_input')
    f.db
      .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
      .run(f.binding.runtime_id);
  else f.runtimes.finish(f.binding.runtime_id, 'exited', () => {});
  runtimeRelease(f.home, '0.4.0').select();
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
  const resume = vi.fn<Operations['resume']>(
    async (_session, _account, _adapter, _profile, _ref, guard) => {
      guard(resolveInstalledRuntimeRelease(f.home));
      f.sessions.setStatus(f.session.id, 'running');
      return { skip: false };
    },
  );
  const operations = {
    checkLoggedIn: vi.fn(async () => {}),
    prepareLaunch: vi.fn(async () => {}),
    kill: vi.fn(async () => {
      f.sessions.setStatus(f.session.id, 'exited');
      return f.sessions.get(f.session.id);
    }),
    resume,
    preflight: vi.fn(async (_id: string, _state: RuntimeState | null, _stateReadAtMs?: number) =>
      reviewed('a'),
    ),
  } satisfies Operations;
  const deps = {
    ...f,
    accounts,
    projects: new ProjectStore(f.db),
    adapters: new AdapterRegistry([runtimeTestAdapter]),
    runtimeControls: { stop } as unknown as RuntimeControls,
    onboarding: { watch: vi.fn() } as unknown as MarkerFileSync,
  };
  return {
    ...f,
    accounts,
    stop,
    resume,
    operations,
    deps,
    revoke: () => {
      authorised = false;
    },
    run: (options: Partial<Parameters<typeof continueOnSourceAccount>[4]> = {}) =>
      continueOnSourceAccount(deps, f.session.id, () => authorised, operations, {
        expectedPreflight: 'a'.repeat(64),
        prompt: 'Continue.',
        expectedAccount: f.account!.id,
        expectedRef: 'exact-ref',
        expectedModel: null,
        ...options,
      }),
    types: () => f.events.list(f.session.id).map((event) => event.type),
    async close() {
      await f.reconciler.close();
      f.db.close();
    },
  };
}

describe('continue on the same account at a reset (K13)', () => {
  it('stops the waiting agent after the review and resumes it on the same account with the message', async () => {
    const f = fixture();
    try {
      await f.run();
      expect(f.stop).toHaveBeenCalledTimes(1);
      expect(f.operations.preflight).toHaveBeenCalledWith(
        f.session.id,
        expect.anything(),
        ASKED_AT_MS,
      );
      expect(f.resume).toHaveBeenCalledTimes(1);
      const [session, account, , , ref, , prompt] = f.resume.mock.calls[0]!;
      expect(session.id).toBe(f.session.id);
      expect(account.id).toBe(f.account!.id);
      expect(ref).toBe('exact-ref');
      expect(prompt).toBe('Continue.');
      expect(f.sessions.get(f.session.id).account_id).toBe(f.account!.id);
      // A Resume marker that names the message by digest, never an account switch.
      expect(f.types()).toEqual(['killed', 'resumed']);
      const resumed = f.events.list(f.session.id).at(-1)!;
      expect(resumed.payload).toEqual({
        was_interrupted: false,
        skip_permissions: false,
        prompt_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    } finally {
      await f.close();
    }
  });

  it('resumes an agent that already exited without stopping anything', async () => {
    const f = fixture('exited');
    try {
      await f.run();
      expect(f.stop).not.toHaveBeenCalled();
      expect(f.operations.kill).not.toHaveBeenCalled();
      expect(f.resume).toHaveBeenCalledTimes(1);
      expect(f.types()).toEqual(['resumed']);
    } finally {
      await f.close();
    }
  });

  it('stops nothing when the review changed or shows something running', async () => {
    for (const preflight of [reviewed('b'), reviewed('a', { busy: true })]) {
      const f = fixture();
      try {
        f.operations.preflight.mockResolvedValue(preflight);
        await expect(f.run()).rejects.toMatchObject({ code: 'migration_review_changed' });
        expect(f.resume).not.toHaveBeenCalled();
        expect(f.types()).toEqual([]);
      } finally {
        await f.close();
      }
    }
  });

  it('stops nothing when the account, conversation or model is not the one decided for', async () => {
    for (const change of [
      (f: ReturnType<typeof fixture>) => ({ expectedAccount: f.account!.id + 1 }),
      () => ({ expectedRef: 'another-ref' }),
      () => ({ expectedModel: 'haiku' as const }),
    ]) {
      const f = fixture();
      try {
        await expect(f.run(change(f))).rejects.toMatchObject({ status: 409 });
        expect(f.stop).not.toHaveBeenCalled();
        expect(f.resume).not.toHaveBeenCalled();
      } finally {
        await f.close();
      }
    }
  });

  it('stops nothing once its authority is withdrawn', async () => {
    const f = fixture();
    try {
      f.operations.checkLoggedIn.mockImplementation(async () => f.revoke());
      await expect(f.run()).rejects.toMatchObject({ code: 'upstream_expired' });
      expect(f.stop).not.toHaveBeenCalled();
      expect(f.resume).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('refuses a message that starts with a dash before anything stops', async () => {
    const f = fixture();
    try {
      await expect(f.run({ prompt: '-p hi' })).rejects.toMatchObject({
        code: 'invalid_continue_prompt',
      });
      expect(f.stop).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('resumes once more without the message when its launch was refused before it started', async () => {
    const f = fixture();
    try {
      f.resume.mockImplementationOnce(async () => {
        throw new Error('refused before launch');
      });
      await expect(f.run()).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/continues without the continue message\.$/),
      });
      expect(f.resume).toHaveBeenCalledTimes(2);
      expect(f.resume.mock.calls[1]![6]).toBeUndefined();
      // The second launch is an ordinary Resume: it names no message.
      const events = f.events.list(f.session.id);
      expect(events.map((event) => event.type)).toEqual(['killed', 'resumed']);
      expect(events.at(-1)!.payload).toEqual({ was_interrupted: false });
    } finally {
      await f.close();
    }
  });
});

describe('the switch record on the source (K26.4, C1)', () => {
  it('is written with the message in the stop request, with one account', async () => {
    const f = fixture();
    try {
      f.resume.mockImplementationOnce(async (_s, _a, _ad, _p, _r, guard) => {
        expect(parseSwitchRecord(f.sessions.switchRecord(f.session.id))).toMatchObject({
          runtime: f.binding.runtime_id,
          ref: 'exact-ref',
          from: f.account!.id,
          to: f.account!.id,
        });
        expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
        guard(resolveInstalledRuntimeRelease(f.home));
        return { skip: false };
      });
      await f.run();
      expect(f.resume).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  });

  it('keeps its record for the next boot while the daemon closes (C2)', async () => {
    const f = fixture();
    try {
      f.resume.mockRejectedValueOnce(new Error('closing'));
      await expect(
        continueOnSourceAccount(
          f.deps,
          f.session.id,
          () => true,
          { ...f.operations, closing: () => true },
          {
            expectedPreflight: 'a'.repeat(64),
            prompt: 'Continue.',
            expectedAccount: f.account!.id,
            expectedRef: 'exact-ref',
            expectedModel: null,
          },
        ),
      ).rejects.toThrow('closing');
      expect(f.resume).toHaveBeenCalledTimes(1);
      expect(f.sessions.switchRecord(f.session.id)).not.toBeNull();
      expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
    } finally {
      await f.close();
    }
  });
});

import { describe, expect, it } from 'vitest';
import type { Session, SessionStatus } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import {
  FALLBACK_WINDOW_MS,
  LaunchOptionsFallback,
} from '../../../src/sessions/migration/launch-options.js';

/**
 * A migrate or auto-continue resume that carried a model or effort and ended
 * before its first `waiting_input` resumes once more on the same account
 * without them (chat mode C28, roadmap section 3.12). The class only decides:
 * stores, the resume and notices are injected here.
 */
const id = '00000000-0000-4000-8000-000000000001';

function setup(options: { runtimes?: boolean } = {}) {
  const { runtimes = true } = options;
  let row = {
    id,
    status: 'exited' as SessionStatus,
    account_id: 2,
    agent_model: 'sonnet',
    agent_effort: 'high',
  } as Partial<Session> as Session;
  let binding = { runtime_id: 'r-1', state: 'running' } as RuntimeBinding;
  let stop = false;
  let now = 1_000;
  const resumed: Array<string | undefined> = [];
  const notices: NoticeEvent[] = [];
  const events: Array<{ type: string; payload: unknown }> = [];
  let resume = async (_id: string, prompt: string | undefined) => {
    resumed.push(prompt);
  };
  const fallback = new LaunchOptionsFallback({
    sessions: {
      get: () => row,
      setLaunchOptions: (_id, choice) => {
        row = { ...row, agent_model: choice.model, agent_effort: choice.effort };
      },
    },
    accounts: { get: () => ({ label: 'B' }) as never },
    ...(runtimes
      ? {
          runtimes: {
            selectedOwner: () => binding,
            get: () => binding,
            stopRequested: () => stop,
          },
        }
      : {}),
    events: { record: (_id, type, payload) => events.push({ type, payload }) },
    resume: (sessionId, prompt) => resume(sessionId, prompt),
    notice: (event) => notices.push(event),
    now: () => now,
  });
  const status = (value: SessionStatus) => {
    row = { ...row, status: value };
    if (value === 'exited') binding = { ...binding, state: 'exited' };
    fallback.observe({ session: id, status: value, last_activity_at: null });
  };
  return {
    fallback,
    status,
    resumed,
    notices,
    events,
    settle: () => new Promise((resolve) => setImmediate(resolve)),
    row: () => row,
    setRow: (change: Partial<Session>) => (row = { ...row, ...change }),
    requestStop: () => (stop = true),
    advance: (ms: number) => (now += ms),
    failResume: () =>
      (resume = async () => {
        throw new Error('/home/user/secret path');
      }),
  };
}

describe('the launch options fallback', () => {
  it('resumes once without the choice when the launch ends before waiting for input', async () => {
    const f = setup();
    f.fallback.arm(id, 'Continue from where you stopped.');
    f.setRow({ status: 'starting' });
    f.fallback.bind(id);
    f.status('starting');
    f.status('exited');
    await f.settle();
    expect(f.row()).toMatchObject({ agent_model: null, agent_effort: null });
    expect(f.events).toEqual([
      {
        type: 'launch_options_reset',
        payload: { account_id: 2, model: 'sonnet', effort: 'high' },
      },
    ]);
    // No turn started, so the continue message goes with the second launch.
    expect(f.resumed).toEqual(['Continue from where you stopped.']);
    expect(f.notices).toEqual([
      expect.objectContaining({
        level: 'warning',
        session: id,
        detail:
          'Account B could not use sonnet with high effort. This chat continues on the account default.',
      }),
    ]);
    // Only once.
    f.status('exited');
    await f.settle();
    expect(f.resumed).toHaveLength(1);
  });

  it('acts on an exit that happened before the launch returned', async () => {
    const f = setup();
    f.fallback.arm(id, undefined);
    f.status('exited');
    await f.settle();
    expect(f.resumed).toEqual([]);
    f.fallback.bind(id);
    await f.settle();
    expect(f.resumed).toEqual([undefined]);
  });

  it('does not resend the message once a turn started', async () => {
    const f = setup();
    f.fallback.arm(id, 'Continue.');
    f.fallback.bind(id);
    f.status('running');
    f.status('exited');
    await f.settle();
    expect(f.resumed).toEqual([undefined]);
  });

  it('does nothing once the agent waited for input, or after a stop, a new choice or another account', async () => {
    const cases: Array<(f: ReturnType<typeof setup>) => void> = [
      (f) => f.status('waiting_input'),
      (f) => f.requestStop(),
      (f) => f.setRow({ agent_model: 'opus' }),
      (f) => f.setRow({ account_id: 3 }),
      (f) => f.status('interrupted'),
      (f) => f.status('archived'),
      (f) => f.advance(FALLBACK_WINDOW_MS + 1),
    ];
    for (const [index, change] of cases.entries()) {
      const f = setup();
      f.fallback.arm(id, 'Continue.');
      f.fallback.bind(id);
      change(f);
      f.status('exited');
      await f.settle();
      expect(f.resumed, String(index)).toEqual([]);
      expect(f.row().agent_model, String(index)).not.toBeNull();
      expect(f.events, String(index)).toEqual([]);
    }
  });

  it('arms nothing without a stored choice, and forgets a launch that failed', async () => {
    const f = setup();
    f.setRow({ agent_model: null, agent_effort: null } as Partial<Session>);
    f.fallback.arm(id, undefined);
    f.fallback.bind(id);
    f.status('exited');
    const g = setup();
    g.fallback.arm(id, undefined);
    g.fallback.disarm(id);
    g.status('exited');
    await f.settle();
    expect([...f.resumed, ...g.resumed]).toEqual([]);
  });

  it('says the session stopped, with fixed wording, when the second launch fails', async () => {
    const f = setup({ runtimes: false });
    f.failResume();
    f.fallback.arm(id, undefined);
    f.fallback.bind(id);
    f.status('exited');
    await f.settle();
    await f.settle();
    expect(f.row().agent_model).toBeNull();
    expect(f.notices).toHaveLength(1);
    expect(f.notices[0]!.level).toBe('error');
    expect(f.notices[0]!.detail).toBe(
      'Account B could not use sonnet with high effort, and the session could not start again on the account default.',
    );
    expect(JSON.stringify(f.notices)).not.toContain('secret');
  });

  it('ignores everything after close', async () => {
    const f = setup();
    f.fallback.arm(id, undefined);
    f.fallback.bind(id);
    f.fallback.close();
    f.status('exited');
    await f.settle();
    expect(f.resumed).toEqual([]);
  });
});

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

function setup(options: { runtimes?: boolean; ownerFollows?: boolean } = {}) {
  // `ownerFollows: false` is the reconciler's real order: the agent's exit
  // publishes `exited` while the binding still runs, and the binding finishes
  // later with no second status event.
  const { runtimes = true, ownerFollows = true } = options;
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
    resume: (sessionId) => resume(sessionId, undefined),
    notice: (event) => notices.push(event),
    now: () => now,
  });
  const status = (value: SessionStatus) => {
    row = { ...row, status: value };
    if (value === 'exited' && ownerFollows) binding = { ...binding, state: 'exited' };
    fallback.observe({ session: id, status: value, last_activity_at: null });
  };
  /** The owner's binding finishes, then the reconciler reports a change. */
  const finish = () => {
    binding = { ...binding, state: 'exited' };
    fallback.changed();
  };
  return {
    fallback,
    status,
    finish,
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
    // The continue message is never sent twice: whether it arrived is unknown.
    expect(f.resumed).toEqual([undefined]);
    expect(f.notices).toEqual([
      expect.objectContaining({
        level: 'warning',
        session: id,
        detail:
          'The session ended right after it started on account B with sonnet with high effort. ' +
          'It continues on the account default without them. ' +
          'The continue message was not sent again, so send a message if Claude did not answer it.',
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

  it('never resends the message, even when no running status was seen', async () => {
    // Status events are coalesced, so a missing `running` proves nothing.
    for (const statuses of [['exited'], ['running', 'exited']] as SessionStatus[][]) {
      const f = setup();
      f.fallback.arm(id, 'Continue.');
      f.fallback.bind(id);
      for (const value of statuses) f.status(value);
      await f.settle();
      expect(f.resumed).toEqual([undefined]);
    }
  });

  it('acts when the owner finishes after the exit status, with no second status event', async () => {
    const f = setup({ ownerFollows: false });
    f.fallback.arm(id, undefined);
    f.fallback.bind(id);
    f.status('exited');
    await f.settle();
    // The binding still runs: a resume now would meet the live owner.
    expect(f.resumed).toEqual([]);
    f.finish();
    await f.settle();
    expect(f.resumed).toEqual([undefined]);
    expect(f.events).toHaveLength(1);
    // A later change acts no more.
    f.finish();
    await f.settle();
    expect(f.resumed).toHaveLength(1);
  });

  it('ignores a change while the session has not exited, and past the window', async () => {
    const f = setup({ ownerFollows: false });
    f.fallback.arm(id, undefined);
    f.setRow({ status: 'running' });
    f.fallback.bind(id);
    f.finish();
    await f.settle();
    expect(f.resumed).toEqual([]);
    const g = setup({ ownerFollows: false });
    g.fallback.arm(id, undefined);
    g.fallback.bind(id);
    g.status('exited');
    g.advance(FALLBACK_WINDOW_MS + 1);
    g.finish();
    await g.settle();
    expect(g.resumed).toEqual([]);
    expect(g.row().agent_model).toBe('sonnet');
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
      'The session ended right after it started on account B with sonnet with high effort, ' +
        'and it could not start again on the account default.',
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

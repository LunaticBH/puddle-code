import { describe, expect, it, vi } from 'vitest';
import type { Session, SessionStatus } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import {
  NEW_CONVERSATION_WINDOW_MS,
  SWITCH_WATCH_WINDOW_MS,
  SwitchWatch,
} from '../../../src/sessions/migration/switch-watch.js';

/**
 * K2 (F3 and F18 of the continuity fixes): every switch's launch is watched.
 * A target that ends before it was first ready, inside the window, is a
 * failed switch: one warning naming the session and both accounts, the
 * continue message kept once for the next Resume, the caller told, and
 * nothing launched again. Stores and notices are injected, and the clock is.
 */
const id = '00000000-0000-4000-8000-000000000001';
const SOURCE = 1;
const TARGET = 2;

function setup(options: { ownerFollows?: boolean; choice?: boolean } = {}) {
  const { ownerFollows = true, choice = false } = options;
  let row = {
    id,
    title: 'Fix the build',
    status: 'starting' as SessionStatus,
    account_id: TARGET,
    agent_model: choice ? 'sonnet' : null,
    agent_effort: null,
  } as Partial<Session> as Session;
  let binding = { runtime_id: 'r-target', state: 'running' } as RuntimeBinding;
  let selected: string | null = 'r-target';
  let stop = false;
  let now = 1_000;
  const kept: Array<[string, string]> = [];
  const notices: NoticeEvent[] = [];
  const events: Array<{ type: string; payload: unknown }> = [];
  const failed = vi.fn();
  const watch = new SwitchWatch({
    sessions: {
      get: () => row,
      keepContinue: (sessionId, message) => kept.push([sessionId, message]),
    },
    accounts: {
      get: (accountId: number) =>
        ({ label: accountId === SOURCE ? 'work' : 'home' }) as ReturnType<
          ConstructorParameters<typeof SwitchWatch>[0]['accounts']['get']
        >,
    },
    runtimes: {
      selectedOwner: () => (selected ? ({ ...binding, runtime_id: selected } as never) : null),
      get: () => binding,
      stopRequested: () => stop,
    },
    events: { record: (_id, type, payload) => events.push({ type, payload }) },
    notice: (event) => notices.push(event),
    now: () => now,
  });
  const status = (value: SessionStatus) => {
    row = { ...row, status: value };
    if (value === 'exited' && ownerFollows) binding = { ...binding, state: 'exited' };
    watch.observe({ session: id, status: value, last_activity_at: null });
  };
  return {
    watch,
    status,
    kept,
    notices,
    events,
    failed,
    /** Arms with "Continue.", or with no message when given `undefined`. */
    arm: (...prompt: [string | undefined] | []) =>
      watch.arm(id, { from: SOURCE, prompt: prompt.length ? prompt[0] : 'Continue.', failed }),
    finish: () => {
      binding = { ...binding, state: 'exited' };
      watch.changed();
    },
    crash: () => {
      binding = { ...binding, state: 'failed' };
      watch.changed();
    },
    setRow: (change: Partial<Session>) => (row = { ...row, ...change }),
    select: (runtime: string | null) => (selected = runtime),
    requestStop: () => (stop = true),
    advance: (ms: number) => (now += ms),
    switched: (outcome: 'rebound' | 'focused-existing' = 'rebound') =>
      watch.switched({ sourceSession: id, outcome }),
  };
}

describe('the switch watch', () => {
  it('reports a target that ends before it was ready as a failed switch, once', () => {
    const f = setup();
    f.arm();
    f.watch.bind(id);
    f.status('running');
    f.status('exited');
    expect(f.kept).toEqual([[id, 'Continue.']]);
    expect(f.events).toEqual([
      {
        type: 'switch_failed',
        payload: {
          reason: 'exited_before_ready',
          from_account: SOURCE,
          to_account: TARGET,
          kept_message: true,
        },
      },
    ]);
    expect(f.notices).toEqual([
      {
        level: 'warning',
        title: 'The switch to account home did not start',
        detail:
          '“Fix the build” ended on account home before it was ready, so it is not running there. ' +
          'Choose Resume to try account home again, which sends the continue message once, ' +
          'or Continue on account work.',
        session: id,
      },
    ]);
    expect(f.failed).toHaveBeenCalledOnce();
    // Never twice, and nothing is launched again by itself.
    f.status('exited');
    f.watch.changed();
    expect(f.kept).toHaveLength(1);
    expect(f.notices).toHaveLength(1);
    expect(f.failed).toHaveBeenCalledOnce();
  });

  it('keeps nothing when the switch sent no message, and says so', () => {
    const f = setup();
    f.arm(undefined);
    f.watch.bind(id);
    f.status('exited');
    expect(f.kept).toEqual([]);
    expect(f.events[0]!.payload).toMatchObject({ kept_message: false });
    expect(f.notices[0]!.detail).toBe(
      '“Fix the build” ended on account home before it was ready, so it is not running there. ' +
        'Choose Resume to try account home again, or Continue on account work.',
    );
    expect(f.failed).toHaveBeenCalledOnce();
  });

  it('acts on an exit that happened before the launch returned', () => {
    const f = setup();
    f.arm();
    f.status('exited');
    expect(f.notices).toEqual([]);
    f.watch.bind(id);
    expect(f.notices).toHaveLength(1);
    expect(f.failed).toHaveBeenCalledOnce();
  });

  it('waits for the owner to finish after the exit status, then acts', () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('exited');
    expect(f.notices).toEqual([]);
    f.finish();
    expect(f.notices).toHaveLength(1);
    expect(f.kept).toHaveLength(1);
  });

  it('counts an owner that failed after the exit as a failed switch too', () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('exited');
    f.crash();
    expect(f.notices).toHaveLength(1);
  });

  it('is quiet once the target was ready, and for a slow start that is still running', () => {
    const ready = setup();
    ready.arm();
    ready.watch.bind(id);
    ready.status('waiting_input');
    ready.status('exited');
    // Ready at the moment the launch returned.
    const atOnce = setup();
    atOnce.arm();
    atOnce.setRow({ status: 'waiting_input' });
    atOnce.watch.bind(id);
    atOnce.status('exited');
    // Still loading a long conversation when the window ends: not failed.
    const slow = setup();
    slow.arm();
    slow.watch.bind(id);
    slow.status('running');
    slow.advance(SWITCH_WATCH_WINDOW_MS + 1);
    slow.watch.changed();
    slow.status('exited');
    for (const f of [ready, atOnce, slow]) {
      expect(f.notices).toEqual([]);
      expect(f.kept).toEqual([]);
      expect(f.failed).not.toHaveBeenCalled();
    }
  });

  it('does nothing after a stop, another account, another owner, an interruption or archiving', () => {
    const cases: Array<(f: ReturnType<typeof setup>) => void> = [
      (f) => f.requestStop(),
      (f) => f.setRow({ account_id: SOURCE }),
      (f) => f.select('r-other'),
      (f) => f.select(null),
      (f) => f.status('interrupted'),
      (f) => f.status('archived'),
    ];
    for (const [index, change] of cases.entries()) {
      const f = setup();
      f.arm();
      f.watch.bind(id);
      change(f);
      f.status('exited');
      f.watch.changed();
      expect(f.notices, String(index)).toEqual([]);
      expect(f.kept, String(index)).toEqual([]);
      expect(f.failed, String(index)).not.toHaveBeenCalled();
    }
  });

  it('leaves an early exit with a stored model or effort to the model fallback', () => {
    const f = setup({ choice: true });
    f.arm();
    f.watch.bind(id);
    f.status('exited');
    expect(f.notices).toEqual([]);
    expect(f.kept).toEqual([]);
    expect(f.failed).not.toHaveBeenCalled();
  });

  it('forgets a launch that failed, and everything after close', () => {
    const f = setup();
    f.arm();
    f.watch.disarm(id);
    f.watch.bind(id);
    f.status('exited');
    const g = setup();
    g.arm();
    g.watch.bind(id);
    g.watch.close();
    g.status('exited');
    g.switched();
    for (const h of [f, g]) {
      expect(h.notices).toEqual([]);
      expect(h.failed).not.toHaveBeenCalled();
    }
  });

  it('holds its decision while paused and makes it on release', () => {
    const f = setup();
    f.arm();
    f.watch.bind(id);
    const release = f.watch.pause();
    f.status('exited');
    expect(f.notices).toEqual([]);
    release();
    expect(f.notices).toHaveLength(1);
    // A second release changes nothing.
    release();
    expect(f.notices).toHaveLength(1);
  });

  describe('a new conversation at the start (F18)', () => {
    it('reports a native switch before readiness as a failed switch that keeps no message', () => {
      const f = setup();
      f.arm();
      f.watch.bind(id);
      f.advance(NEW_CONVERSATION_WINDOW_MS);
      f.switched();
      expect(f.kept).toEqual([]);
      expect(f.events).toEqual([
        {
          type: 'switch_failed',
          payload: {
            reason: 'new_conversation',
            from_account: SOURCE,
            to_account: TARGET,
            kept_message: false,
          },
        },
      ]);
      expect(f.notices).toEqual([
        {
          level: 'warning',
          title: 'The switch to account home started a new conversation',
          detail:
            'Claude did not keep “Fix the build” when it started on account home. ' +
            'The chat continues in a new conversation file, shown as its own session. ' +
            'The earlier conversation is unchanged.',
          session: id,
        },
      ]);
      expect(f.failed).toHaveBeenCalledOnce();
      // The old placement's exit after the native switch is not reported again.
      f.status('exited');
      f.finish();
      expect(f.notices).toHaveLength(1);
    });

    it('is quiet after readiness, after the first minute, or when it only focused an existing view', () => {
      const ready = setup();
      ready.arm();
      ready.watch.bind(id);
      ready.status('waiting_input');
      ready.switched();
      const late = setup();
      late.arm();
      late.watch.bind(id);
      late.advance(NEW_CONVERSATION_WINDOW_MS + 1);
      late.switched();
      const focused = setup();
      focused.arm();
      focused.watch.bind(id);
      focused.switched('focused-existing');
      for (const f of [ready, late, focused]) {
        expect(f.notices).toEqual([]);
        expect(f.failed).not.toHaveBeenCalled();
      }
    });
  });
});

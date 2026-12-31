import { describe, expect, it, vi } from 'vitest';
import type { Session, SessionStatus } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import type { ConversationActivity } from '../../../src/sessions/migration/activity.js';
import {
  NEW_CONVERSATION_WINDOW_MS,
  SWITCH_WATCH_WINDOW_MS,
  SwitchWatch,
  type SwitchVerdict,
} from '../../../src/sessions/migration/switch-watch.js';

/**
 * K2 (F3 and F18 of the continuity fixes): every switch's launch is watched.
 * A target that ends before it was first ready, inside the window, is a
 * failed switch: one warning naming the session and both accounts, the
 * continue message kept once for the next Resume, the caller told, and
 * nothing launched again. Stores and notices are injected, and so are the
 * clock and the transcript's answer: a message is kept only when the
 * conversation gained no record since the launch.
 */
const id = '00000000-0000-4000-8000-000000000001';
const SOURCE = 1;
const TARGET = 2;

/** Lets the watch's transcript answer arrive. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(
  options: {
    ownerFollows?: boolean;
    choice?: boolean;
    activity?: ConversationActivity | (() => Promise<ConversationActivity>);
  } = {},
) {
  const { ownerFollows = true, choice = false, activity = 'none' } = options;
  const reads: Array<[string, number]> = [];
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
  let unreadable = false;
  let now = 1_000;
  const kept: Array<[string, string]> = [];
  const notices: NoticeEvent[] = [];
  const events: Array<{ type: string; payload: unknown }> = [];
  const failed = vi.fn();
  /** One-shot timers the watch asked for, run by hand. */
  const timers: Array<{ run: () => void; ms: number; cancelled: boolean }> = [];
  const watch = new SwitchWatch({
    schedule: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => (timer.cancelled = true);
    },
    sessions: {
      get: () => {
        if (unreadable) throw new Error('database is locked');
        return row;
      },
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
    activitySince: (sessionId, since) => {
      reads.push([sessionId, since]);
      return typeof activity === 'function' ? activity() : Promise.resolve(activity);
    },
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
    reads,
    timers,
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
    /** The owner's absence was confirmed without its final state. */
    lose: () => {
      binding = { ...binding, state: 'interrupted' };
      watch.changed();
    },
    setRow: (change: Partial<Session>) => (row = { ...row, ...change }),
    /** Makes every session read throw, or read again. */
    breakReads: (broken: boolean) => (unreadable = broken),
    select: (runtime: string | null) => (selected = runtime),
    requestStop: () => (stop = true),
    advance: (ms: number) => (now += ms),
    switched: (outcome: 'rebound' | 'focused-existing' = 'rebound') =>
      watch.switched({ sourceSession: id, outcome }),
  };
}

const KEPT_DETAIL =
  '“Fix the build” ended on account home right after it started, so it is not running there. ' +
  'Choose Resume to try account home again, which sends the continue message once, ' +
  'or Continue on account work.';
const UNSENT =
  ' The continue message is not kept, since Claude may already have received it. ' +
  'Send it yourself if Claude did not answer it.';

describe('the switch watch', () => {
  it('reports a target that ends before it was ready as a failed switch, once', async () => {
    const f = setup();
    f.arm();
    f.watch.bind(id);
    // Output alone is not readiness: a target that cannot start writes its error.
    f.status('running');
    f.status('exited');
    await settled();
    // The transcript was asked about records since the launch.
    expect(f.reads).toEqual([[id, 1_000]]);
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
        detail: KEPT_DETAIL,
        session: id,
      },
    ]);
    expect(f.failed).toHaveBeenCalledOnce();
    // The caller learns how it failed, for its own wording.
    expect(f.failed).toHaveBeenCalledWith('exited_before_ready');
    // Never twice, and nothing is launched again by itself.
    f.status('exited');
    f.watch.changed();
    await settled();
    expect(f.kept).toHaveLength(1);
    expect(f.notices).toHaveLength(1);
    expect(f.failed).toHaveBeenCalledOnce();
  });

  it("names the switch's chat marker in the failure, so the chat shows no continuation (K4)", async () => {
    const f = setup({ activity: 'new' });
    f.watch.arm(id, { from: SOURCE, prompt: 'Continue.', failed: f.failed, marker: 41 });
    f.watch.bind(id);
    f.status('exited');
    await settled();
    expect(f.events).toEqual([
      {
        type: 'switch_failed',
        payload: expect.objectContaining({ migrated: 41, kept_message: false }),
      },
    ]);
  });

  it('keeps nothing when the switch sent no message, and says so', () => {
    const f = setup();
    f.arm(undefined);
    f.watch.bind(id);
    f.status('exited');
    // Nothing to keep, so nothing is read and the decision is immediate.
    expect(f.reads).toEqual([]);
    expect(f.kept).toEqual([]);
    expect(f.events[0]!.payload).toMatchObject({ kept_message: false });
    expect(f.notices[0]!.detail).toBe(
      '“Fix the build” ended on account home right after it started, so it is not running there. ' +
        'Choose Resume to try account home again, or Continue on account work.',
    );
    expect(f.failed).toHaveBeenCalledOnce();
  });

  it('keeps no message the target may have received: a turn began, or the transcript cannot say', async () => {
    // A prompt Claude submitted (or one the owner typed) is a record since the launch.
    for (const activity of ['new', 'unknown'] as const) {
      const f = setup({ activity });
      f.arm();
      f.watch.bind(id);
      f.status('running');
      f.status('exited');
      await settled();
      expect(f.kept, activity).toEqual([]);
      expect(f.events[0]!.payload, activity).toMatchObject({ kept_message: false });
      expect(f.notices, activity).toEqual([
        expect.objectContaining({
          detail:
            '“Fix the build” ended on account home right after it started, so it is not running there. ' +
            'Choose Resume to try account home again, or Continue on account work.' +
            UNSENT,
        }),
      ]);
      expect(f.failed, activity).toHaveBeenCalledOnce();
    }
    // A read that fails keeps nothing either.
    const g = setup({ activity: () => Promise.reject(new Error('unreadable')) });
    g.arm();
    g.watch.bind(id);
    g.status('exited');
    await settled();
    expect(g.kept).toEqual([]);
    expect(g.failed).toHaveBeenCalledOnce();
  });

  // A target that wrote to the conversation did start, for example before the
  // owner quit it inside Claude: the title must not say it did not start.
  it('says the chat ended on the target, not that it did not start, once the transcript shows records', async () => {
    const f = setup({ activity: 'new' });
    f.arm();
    f.watch.bind(id);
    f.status('running');
    f.status('exited');
    await settled();
    expect(f.notices).toEqual([
      {
        level: 'warning',
        title: 'The chat ended on account home right after it started there',
        detail:
          '“Fix the build” ended on account home right after it started, so it is not running there. ' +
          'Choose Resume to try account home again, or Continue on account work.' +
          UNSENT,
        session: id,
      },
    ]);
    // The message is never kept, and the failure is still one record.
    expect(f.kept).toEqual([]);
    expect(f.events).toEqual([
      { type: 'switch_failed', payload: expect.objectContaining({ kept_message: false }) },
    ]);
    expect(f.failed).toHaveBeenCalledOnce();
    // Where nothing shows that it started, the title stays.
    for (const activity of ['unknown', 'none'] as const) {
      const g = setup({ activity });
      g.arm();
      g.watch.bind(id);
      g.status('exited');
      await settled();
      expect(
        g.notices.map(({ title }) => title),
        activity,
      ).toEqual(['The switch to account home did not start']);
      expect(g.kept, activity).toEqual(activity === 'none' ? [[id, 'Continue.']] : []);
    }
    // With no message there is nothing to ask the transcript, so nothing shows it started.
    const h = setup({ activity: 'new' });
    h.arm(undefined);
    h.watch.bind(id);
    h.status('exited');
    expect(h.reads).toEqual([]);
    expect(h.notices.map(({ title }) => title)).toEqual([
      'The switch to account home did not start',
    ]);
  });

  it('keeps nothing and says nothing when the session launched again before the answer', async () => {
    let answer!: (value: ConversationActivity) => void;
    const f = setup({ activity: () => new Promise((resolve) => (answer = resolve)) });
    f.arm();
    f.watch.bind(id);
    f.status('exited');
    // The owner chose Resume meanwhile: another owner serves the session.
    f.select('r-resumed');
    answer('none');
    await settled();
    expect(f.kept).toEqual([]);
    expect(f.notices).toEqual([]);
    expect(f.events[0]!.payload).toMatchObject({ kept_message: false });
    expect(f.failed).toHaveBeenCalledOnce();
  });

  it('acts on an exit that happened before the launch returned', async () => {
    const f = setup();
    f.arm();
    f.status('exited');
    expect(f.notices).toEqual([]);
    f.watch.bind(id);
    await settled();
    expect(f.notices).toHaveLength(1);
    expect(f.failed).toHaveBeenCalledOnce();
  });

  it('waits for the owner to finish after the exit status, then acts', async () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('exited');
    await settled();
    expect(f.notices).toEqual([]);
    f.finish();
    await settled();
    expect(f.notices).toHaveLength(1);
    expect(f.kept).toHaveLength(1);
  });

  it('counts an exit seen inside the window when the owner finishes after it', async () => {
    // A Windows owner whose console record the reap kept stays running for up
    // to ten minutes after its agent ended (CONSOLE_REAP_HOLD_MS).
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('running');
    f.advance(1_000);
    f.status('exited');
    await settled();
    expect(f.notices).toEqual([]);
    f.advance(SWITCH_WATCH_WINDOW_MS);
    f.watch.changed();
    await settled();
    expect(f.notices).toEqual([]);
    expect(f.watch.watching(id)).toBe(true);
    f.finish();
    await settled();
    expect(f.failed).toHaveBeenCalledOnce();
    expect(f.kept).toEqual([[id, 'Continue.']]);
    expect(f.events.map(({ type }) => type)).toEqual(['switch_failed']);
    expect(f.notices).toHaveLength(1);
    expect(f.watch.watching(id)).toBe(false);
  });

  it('still ends quietly when the first exit it sees comes after the window', async () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('running');
    f.advance(SWITCH_WATCH_WINDOW_MS + 1);
    f.status('exited');
    f.finish();
    await settled();
    expect(f.failed).not.toHaveBeenCalled();
    expect(f.notices).toEqual([]);
    expect(f.watch.watching(id)).toBe(false);
  });

  it('counts an owner that failed after the exit as a failed switch too', async () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('exited');
    f.crash();
    await settled();
    expect(f.notices).toHaveLength(1);
  });

  it('ends quietly when the owner is lost after the exit, inside the window or after it', async () => {
    for (const late of [false, true]) {
      const f = setup({ ownerFollows: false });
      f.arm();
      f.watch.bind(id);
      f.status('exited');
      if (late) f.advance(SWITCH_WATCH_WINDOW_MS + 1);
      f.lose();
      await settled();
      expect(f.watch.watching(id), String(late)).toBe(false);
      expect(f.failed, String(late)).not.toHaveBeenCalled();
      expect(f.notices, String(late)).toEqual([]);
      expect(f.kept, String(late)).toEqual([]);
    }
  });

  it('is quiet once the target was ready, and for a slow start that is still running', async () => {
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
    await settled();
    for (const f of [ready, atOnce, slow]) {
      expect(f.notices).toEqual([]);
      expect(f.kept).toEqual([]);
      expect(f.failed).not.toHaveBeenCalled();
    }
  });

  it('does nothing after a stop, another account, another owner, an interruption or archiving', async () => {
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
      await settled();
      expect(f.notices, String(index)).toEqual([]);
      expect(f.kept, String(index)).toEqual([]);
      expect(f.failed, String(index)).not.toHaveBeenCalled();
    }
  });

  describe('with a stored model or effort (the model fallback)', () => {
    it('reports an early exit the fallback does not launch again', async () => {
      const f = setup({ choice: true });
      f.arm();
      f.watch.bind(id);
      f.status('exited');
      await settled();
      expect(f.notices).toHaveLength(1);
      expect(f.kept).toEqual([[id, 'Continue.']]);
      expect(f.failed).toHaveBeenCalledOnce();
    });

    it("follows the fallback's second launch and reports it when that ends at once too", async () => {
      const f = setup({ choice: true });
      f.arm();
      f.watch.bind(id);
      // The fallback acts first on the exit and launches again on the target.
      expect(f.watch.relaunching(id)).toBe(true);
      f.status('exited');
      await settled();
      expect(f.notices).toEqual([]);
      const verdict = f.watch.verdict(id);
      f.select('r-second');
      f.status('starting');
      // A late bind of the first launch changes nothing.
      f.watch.bind(id);
      f.watch.rebind(id);
      f.status('exited');
      await settled();
      await expect(verdict).resolves.toBe<SwitchVerdict>('failed');
      expect(f.kept).toEqual([[id, 'Continue.']]);
      expect(f.failed).toHaveBeenCalledOnce();
      expect(f.notices).toEqual([
        expect.objectContaining({
          detail:
            '“Fix the build” ended on account home right after it started, so it is not running there. ' +
            'It also ended when tried again without its stored model and effort, which are now cleared. ' +
            'Choose Resume to try account home again, which sends the continue message once, ' +
            'or Continue on account work.',
        }),
      ]);
      // Asked about records since the first launch, which carried the message.
      expect(f.reads).toEqual([[id, 1_000]]);
    });

    it("answers the fallback's verdict ready when the second launch becomes ready", async () => {
      const f = setup({ choice: true });
      f.arm();
      f.watch.bind(id);
      f.watch.relaunching(id);
      f.status('exited');
      const verdict = f.watch.verdict(id);
      f.select('r-second');
      f.status('starting');
      f.watch.rebind(id);
      f.status('waiting_input');
      await expect(verdict).resolves.toBe<SwitchVerdict>('ready');
      expect(f.notices).toEqual([]);
      expect(f.failed).not.toHaveBeenCalled();
    });

    it('reports a second launch that was refused, once', async () => {
      const f = setup({ choice: true });
      f.arm();
      f.watch.bind(id);
      f.watch.relaunching(id);
      f.status('exited');
      const verdict = f.watch.verdict(id);
      expect(f.watch.relaunchFailed(id)).toBe(true);
      await settled();
      await expect(verdict).resolves.toBe<SwitchVerdict>('failed');
      expect(f.notices).toHaveLength(1);
      // The refused second launch never ran, so it did not "also end".
      expect(f.notices[0]!.detail).toBe(
        '“Fix the build” ended on account home right after it started, so it is not running there. ' +
          'It could not be started again without its stored model and effort, which are now cleared. ' +
          'Choose Resume to try account home again, which sends the continue message once, ' +
          'or Continue on account work.',
      );
      expect(f.kept).toEqual([[id, 'Continue.']]);
      expect(f.failed).toHaveBeenCalledOnce();
      expect(f.watch.relaunchFailed(id)).toBe(false);
    });

    // K4: a launch error is not proof that nothing started.
    it('keeps no message when the refused second launch may have started', async () => {
      const cases: Array<[string, (f: ReturnType<typeof setup>) => void]> = [
        // Durable intent selected its owner before the reply was lost.
        ['a new owner', (f) => f.select('r-second')],
        // The owner came up and runs.
        ['running', (f) => f.setRow({ status: 'running' })],
        // A Resume won the lock and launched first.
        ['starting', (f) => f.setRow({ status: 'starting' })],
      ];
      for (const [name, launched] of cases) {
        const f = setup({ choice: true });
        f.arm();
        f.watch.bind(id);
        f.watch.relaunching(id);
        f.status('exited');
        launched(f);
        expect(f.watch.relaunchFailed(id), name).toBe(true);
        await settled();
        expect(f.kept, name).toEqual([]);
        expect(f.events, name).toEqual([
          { type: 'switch_failed', payload: expect.objectContaining({ kept_message: false }) },
        ]);
        expect(f.failed, name).toHaveBeenCalledOnce();
        expect(f.notices, name).toHaveLength(1);
        expect(f.notices[0]!.title, name).toBe('The switch to account home may not have started');
        expect(f.notices[0]!.detail, name).not.toContain('not running');
        expect(f.notices[0]!.detail, name).toContain('The continue message is not kept');
      }
    });

    it('says the chat ended on the target when an unconfirmed second launch follows records', async () => {
      const f = setup({ choice: true, activity: 'new' });
      f.arm();
      f.watch.bind(id);
      f.watch.relaunching(id);
      f.status('exited');
      f.select('r-second');
      expect(f.watch.relaunchFailed(id)).toBe(true);
      await settled();
      expect(f.kept).toEqual([]);
      expect(f.events).toEqual([
        { type: 'switch_failed', payload: expect.objectContaining({ kept_message: false }) },
      ]);
      expect(f.notices).toHaveLength(1);
      // A launch wrote to the conversation, so it started: never "may not have started".
      // The record may be the unconfirmed second start's, which may still be
      // running, so the title never says the chat simply ended there.
      expect(f.notices[0]!.title).toBe(
        'The chat on account home ended right after it started and may be starting again',
      );
      // The detail is the uncertain one, unchanged.
      expect(f.notices[0]!.detail).toBe(
        '“Fix the build” ended on account home right after it started. ' +
          'Starting it again without its stored model and effort, which are now cleared, ' +
          'was not confirmed, so it may still be starting there. Check the chat, then ' +
          'choose Resume or Continue on account work if it stopped.' +
          UNSENT,
      );
      expect(f.failed).toHaveBeenCalledOnce();
    });

    it('keeps no message when the session launched while the transcript was read', async () => {
      let answer!: (activity: ConversationActivity) => void;
      const f = setup({
        choice: true,
        activity: () => new Promise<ConversationActivity>((resolve) => (answer = resolve)),
      });
      f.arm();
      f.watch.bind(id);
      f.watch.relaunching(id);
      f.status('exited');
      f.watch.relaunchFailed(id);
      await settled();
      // A Resume lands before the answer.
      f.select('r-resumed');
      f.setRow({ status: 'starting' });
      answer('none');
      await settled();
      expect(f.kept).toEqual([]);
      // K4 review: that launch is the owner's own, not the fallback's, so
      // nothing is said over it. The failure is still recorded.
      expect(f.notices).toEqual([]);
      expect(f.events).toEqual([
        { type: 'switch_failed', payload: expect.objectContaining({ kept_message: false }) },
      ]);
      expect(f.failed).toHaveBeenCalledOnce();
    });

    it("says nothing over the owner's own launch when the fallback's was refused before its guard", async () => {
      const f = setup({ choice: true });
      f.arm();
      f.watch.bind(id);
      f.watch.relaunching(id);
      f.status('exited');
      // The owner's Resume won the lock and runs: the fallback's launch was
      // refused before the launcher's guard, so it recorded no intent.
      f.select('r-resumed');
      f.setRow({ status: 'running' });
      expect(f.watch.relaunchFailed(id, false)).toBe(true);
      await settled();
      expect(f.kept).toEqual([]);
      expect(f.notices).toEqual([]);
      expect(f.events).toEqual([
        { type: 'switch_failed', payload: expect.objectContaining({ kept_message: false }) },
      ]);
      expect(f.failed).toHaveBeenCalledOnce();
    });

    it('still proves an unchanged session when the fallback was refused before its guard', async () => {
      const f = setup({ choice: true });
      f.arm();
      f.watch.bind(id);
      f.watch.relaunching(id);
      f.status('exited');
      expect(f.watch.relaunchFailed(id, false)).toBe(true);
      await settled();
      expect(f.kept).toEqual([[id, 'Continue.']]);
      expect(f.notices).toHaveLength(1);
      expect(f.notices[0]!.title).toBe('The switch to account home did not start');
    });

    // K4 review: a second launch that runs and never waits for input would
    // otherwise keep the switch shown until some later event.
    it("ends the second launch's watch at its window with one timer, and only then", async () => {
      const f = setup({ choice: true });
      f.arm();
      f.watch.bind(id);
      // The first launch asks for no timer.
      expect(f.timers).toEqual([]);
      f.watch.relaunching(id);
      f.status('exited');
      const verdict = f.watch.verdict(id);
      f.select('r-second');
      f.status('starting');
      f.watch.rebind(id);
      expect(f.timers).toHaveLength(1);
      expect(f.timers[0]!.ms).toBeGreaterThan(SWITCH_WATCH_WINDOW_MS);
      f.status('running');
      let answered: SwitchVerdict | undefined;
      void verdict.then((value) => (answered = value));
      await settled();
      expect(answered).toBeUndefined();
      f.advance(f.timers[0]!.ms);
      f.timers[0]!.run();
      await expect(verdict).resolves.toBe<SwitchVerdict>('none');
      expect(f.watch.watching(id)).toBe(false);
      expect(f.notices).toEqual([]);
      expect(f.failed).not.toHaveBeenCalled();
    });

    // K6: the timer runs on the monotonic clock, the window check on the wall
    // clock. A timer that fires a millisecond early, or a wall clock stepped
    // back, must still end the watch, since no second timer follows.
    it("ends the second launch's watch when its timer fires, whatever the wall clock reads (K6)", async () => {
      for (const paused of [false, true]) {
        const f = setup({ choice: true });
        f.arm();
        f.watch.bind(id);
        f.watch.relaunching(id);
        f.status('exited');
        const verdict = f.watch.verdict(id);
        f.select('r-second');
        f.status('starting');
        f.watch.rebind(id);
        f.status('running');
        let answered: SwitchVerdict | undefined;
        void verdict.then((value) => (answered = value));
        // The wall clock reads inside the window: stepped back by a minute.
        f.advance(-60_000);
        const release = paused ? f.watch.pause() : undefined;
        f.timers[0]!.run();
        await settled();
        if (release) {
          // A pause holds the decision until its release.
          expect(answered, 'paused').toBeUndefined();
          expect(f.watch.watching(id)).toBe(true);
          release();
          await settled();
        }
        expect(answered, paused ? 'paused' : 'unpaused').toBe<SwitchVerdict>('none');
        expect(f.watch.watching(id)).toBe(false);
        expect(f.notices).toEqual([]);
        expect(f.failed).not.toHaveBeenCalled();
        expect(f.timers).toHaveLength(1);
      }
    });

    // Once the second launch's exit was seen inside its window, the timer no
    // longer ends the watch: the verdict waits for the owner's record, which a
    // Windows console record the reap kept can hold past the window.
    it("waits for the owner's record when the timer fires after the second launch's exit", async () => {
      const f = setup({ choice: true, ownerFollows: false });
      f.arm();
      f.watch.bind(id);
      f.watch.relaunching(id);
      f.status('exited');
      const verdict = f.watch.verdict(id);
      f.select('r-second');
      f.status('starting');
      f.watch.rebind(id);
      let answered: SwitchVerdict | undefined;
      void verdict.then((value) => (answered = value));
      f.status('exited');
      f.advance(f.timers[0]!.ms);
      f.timers[0]!.run();
      await settled();
      expect(answered).toBeUndefined();
      expect(f.watch.watching(id)).toBe(true);
      expect(f.notices).toEqual([]);
      f.finish();
      await expect(verdict).resolves.toBe<SwitchVerdict>('failed');
      expect(f.failed).toHaveBeenCalledOnce();
      expect(f.notices).toHaveLength(1);
      expect(f.timers).toHaveLength(1);
    });

    it("cancels the second launch's timer on every other end", async () => {
      const ends: Array<[string, (f: ReturnType<typeof setup>) => void]> = [
        ['ready', (f) => f.status('waiting_input')],
        ['ended', (f) => f.status('exited')],
        ['archived', (f) => f.status('archived')],
        ['closed', (f) => f.watch.close()],
        ['disarmed', (f) => f.watch.disarm(id)],
        ['armed again', (f) => f.arm()],
      ];
      for (const [name, end] of ends) {
        const f = setup({ choice: true });
        f.arm();
        f.watch.bind(id);
        f.watch.relaunching(id);
        f.status('exited');
        f.select('r-second');
        f.status('starting');
        f.watch.rebind(id);
        end(f);
        await settled();
        expect(f.timers[0]!.cancelled, name).toBe(true);
        // A late run changes nothing.
        f.timers[0]!.run();
      }
    });

    it('lets a switch that is not watched pass through', async () => {
      const f = setup();
      expect(f.watch.relaunching(id)).toBe(false);
      expect(f.watch.relaunchFailed(id)).toBe(false);
      await expect(f.watch.verdict(id)).resolves.toBe<SwitchVerdict>('none');
    });
  });

  it('forgets a launch that failed, and everything after close', async () => {
    const f = setup();
    f.arm();
    f.watch.disarm(id);
    f.watch.bind(id);
    f.status('exited');
    const g = setup();
    g.arm();
    g.watch.bind(id);
    const verdict = g.watch.verdict(id);
    g.watch.close();
    g.status('exited');
    g.switched();
    await expect(verdict).resolves.toBe<SwitchVerdict>('none');
    // A transcript answer that arrives after close decides nothing.
    let answer!: (value: ConversationActivity) => void;
    const h = setup({ activity: () => new Promise((resolve) => (answer = resolve)) });
    h.arm();
    h.watch.bind(id);
    h.status('exited');
    h.watch.close();
    answer('none');
    await settled();
    for (const k of [f, g, h]) {
      expect(k.notices).toEqual([]);
      expect(k.kept).toEqual([]);
      expect(k.failed).not.toHaveBeenCalled();
    }
  });

  it('holds its decision while paused and makes it on release', async () => {
    const f = setup();
    f.arm();
    f.watch.bind(id);
    const release = f.watch.pause();
    f.status('exited');
    await settled();
    expect(f.notices).toEqual([]);
    release();
    await settled();
    expect(f.notices).toHaveLength(1);
    // A second release changes nothing.
    release();
    await settled();
    expect(f.notices).toHaveLength(1);
  });

  it('writes nothing while paused even when the transcript answers then', async () => {
    let answer!: (value: ConversationActivity) => void;
    const f = setup({ activity: () => new Promise((resolve) => (answer = resolve)) });
    f.arm();
    f.watch.bind(id);
    f.status('exited');
    const release = f.watch.pause();
    answer('none');
    await settled();
    expect(f.kept).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.notices).toEqual([]);
    release();
    expect(f.kept).toEqual([[id, 'Continue.']]);
    expect(f.notices).toHaveLength(1);
  });

  it('counts an exit first seen during a pause whose release comes after the window', async () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('running');
    const release = f.watch.pause();
    f.advance(1_000);
    f.status('exited');
    f.advance(SWITCH_WATCH_WINDOW_MS);
    release();
    await settled();
    // Nothing is decided before the owner's record ends.
    expect(f.notices).toEqual([]);
    expect(f.watch.watching(id)).toBe(true);
    f.finish();
    await settled();
    expect(f.failed).toHaveBeenCalledOnce();
    expect(f.kept).toEqual([[id, 'Continue.']]);
    expect(f.events.map(({ type }) => type)).toEqual(['switch_failed']);
    expect(f.notices).toHaveLength(1);
  });

  it('ends quietly when the exit a pause saw gave way to a live status before the release', async () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    const release = f.watch.pause();
    f.status('exited');
    f.status('running');
    f.watch.changed();
    f.advance(SWITCH_WATCH_WINDOW_MS + 1);
    release();
    f.finish();
    await settled();
    expect(f.watch.watching(id)).toBe(false);
    expect(f.failed).not.toHaveBeenCalled();
    expect(f.notices).toEqual([]);
  });

  it('keeps watching through a session read that fails during a pause, and decides on release', async () => {
    // Without a pause, a read that fails ends the watch with nothing recorded.
    const unpaused = setup();
    unpaused.arm();
    unpaused.watch.bind(id);
    unpaused.breakReads(true);
    unpaused.watch.changed();
    expect(unpaused.watch.watching(id)).toBe(false);
    expect(unpaused.events).toEqual([]);
    // A pause holds that decision too, and its release looks again.
    const f = setup();
    f.arm();
    f.watch.bind(id);
    f.status('running');
    const release = f.watch.pause();
    f.breakReads(true);
    f.watch.changed();
    expect(f.watch.watching(id)).toBe(true);
    f.breakReads(false);
    f.status('exited');
    expect(f.events).toEqual([]);
    release();
    await settled();
    expect(f.failed).toHaveBeenCalledOnce();
    expect(f.kept).toEqual([[id, 'Continue.']]);
    expect(f.events.map(({ type }) => type)).toEqual(['switch_failed']);
    expect(f.notices).toHaveLength(1);
    expect(f.watch.watching(id)).toBe(false);
  });

  // A known limit, pinned as it is today. SPEC §5 "A switch that does not
  // start" and docs/acceptance/host/account-switching.md describe it. The
  // reconciler pauses after the sessions, is released after them and commits
  // nothing while paused. So an agent that exits during the reconciler's pause
  // is committed only after the watch's release. When that release comes
  // after the window, the watch has already ended quietly, and the switch
  // stays recorded as switched with no warning.
  it('records nothing for an exit committed only after a release that comes after the window', async () => {
    const f = setup({ ownerFollows: false });
    f.arm();
    f.watch.bind(id);
    f.status('running');
    const release = f.watch.pause();
    // The agent exits here, but the paused reconciler commits nothing.
    f.advance(5_000);
    f.advance(SWITCH_WATCH_WINDOW_MS);
    release();
    expect(f.watch.watching(id)).toBe(false);
    // The reconciler's first pass after its own release commits the exit.
    f.status('exited');
    f.finish();
    await settled();
    expect(f.events).toEqual([]);
    expect(f.kept).toEqual([]);
    expect(f.notices).toEqual([]);
    expect(f.failed).not.toHaveBeenCalled();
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
      // The chat runs on, so the caller must not say it ended.
      expect(f.failed).toHaveBeenCalledWith('new_conversation');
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

    // A native switch leaves the old placement exited while its owner runs on
    // in the new conversation. One a pause held must still decide, by the time
    // it happened, or the watch would take that exit for a target that ended.
    it('decides a native switch a pause held on release, by the time it happened', async () => {
      const f = setup({ ownerFollows: false });
      f.arm();
      f.watch.bind(id);
      f.status('running');
      const release = f.watch.pause();
      f.advance(NEW_CONVERSATION_WINDOW_MS - 1_000);
      f.status('exited');
      f.switched();
      f.advance(10_000);
      expect(f.events).toEqual([]);
      release();
      await settled();
      expect(f.events.map(({ payload }) => payload)).toMatchObject([
        { reason: 'new_conversation', kept_message: false },
      ]);
      expect(f.kept).toEqual([]);
      expect(f.failed).toHaveBeenCalledOnce();
      expect(f.notices).toHaveLength(1);
      expect(f.watch.watching(id)).toBe(false);
      // The old placement's owner ending later reports nothing more.
      f.advance(3 * 60 * 60_000);
      f.finish();
      await settled();
      expect(f.events).toHaveLength(1);
      expect(f.notices).toHaveLength(1);
    });

    it('keeps no message for a native switch after the first minute that a pause held', async () => {
      const f = setup({ ownerFollows: false });
      f.arm();
      f.watch.bind(id);
      f.status('running');
      const release = f.watch.pause();
      f.advance(NEW_CONVERSATION_WINDOW_MS + 1);
      f.status('exited');
      f.switched();
      f.advance(10_000);
      release();
      await settled();
      expect(f.watch.watching(id)).toBe(false);
      // The owner runs on in the new conversation for hours, then ends.
      f.advance(3 * 60 * 60_000);
      f.watch.changed();
      f.finish();
      await settled();
      expect(f.events).toEqual([]);
      expect(f.kept).toEqual([]);
      expect(f.notices).toEqual([]);
      expect(f.failed).not.toHaveBeenCalled();
    });

    it('ignores a native switch a pause held when the watch ended or was armed again meanwhile', async () => {
      const f = setup({ ownerFollows: false });
      f.arm();
      f.watch.bind(id);
      const release = f.watch.pause();
      f.switched();
      // A newer switch arms its own watch before the release.
      f.arm();
      f.watch.bind(id);
      release();
      await settled();
      expect(f.events).toEqual([]);
      expect(f.watch.watching(id)).toBe(true);
    });
  });
});

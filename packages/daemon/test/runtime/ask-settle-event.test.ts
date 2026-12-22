import { afterEach, describe, expect, it } from 'vitest';
import { resultSettles } from '../../src/db/stores/runtime-results/settle.js';
import { RuntimeProgrammeTurns } from '../../src/runtime/controller/programme-turns.js';
import type { RuntimeTurnCaller } from '../../src/runtime/controller/turns/caller.js';
import { programmeTurnFixture } from '../helpers/runtime/programme-turns.js';

/**
 * Peer agents X30. An exact ask with a wake source wakes on the commit of its
 * result, with a fallback read that starts at 100 ms and doubles to 2 s. A
 * caller without one keeps the fixed 100 ms read. Every sleep is injected and
 * ended by the test, so nothing here waits on the real clock.
 */

interface Sleep {
  ms: number;
  end: () => void;
  ended: boolean;
  signal: AbortSignal;
}

function sleeper() {
  const sleeps: Sleep[] = [];
  const open = () => sleeps.filter((sleep) => !sleep.ended && !sleep.signal.aborted);
  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const entry: Sleep = {
        ms,
        end: () => {
          entry.ended = true;
          resolve();
        },
        ended: false,
        signal,
      };
      sleeps.push(entry);
      signal.addEventListener('abort', () => reject(new Error('sleep aborted')), { once: true });
    });
  return { sleeps, open, sleep };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 5; i++) await tick();
}

let fixture: ReturnType<typeof programmeTurnFixture> | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});

function harness() {
  const f = programmeTurnFixture();
  fixture = f;
  const placement = { session_id: f.session.id, segment_id: f.binding.active_segment_id! };
  const owner = {
    runtime_id: f.binding.runtime_id,
    active_session_id: f.session.id,
    agent_type: 'scripted',
    state: 'running',
  };
  const sent: string[] = [];
  const client = {
    state: {
      agent: { native_sync: 'full', control_ready: true, agent_session_ref: null },
      binding: placement,
    },
    request: (message: { t: string }) => {
      sent.push(message.t);
      if (message.t === 'inspect')
        return Promise.resolve({
          t: 'state',
          state: {
            agent: { control_ready: true, agent_session_ref: null },
            protocol: { major: 1, minor: 3 },
            turn: null,
          },
        });
      if (message.t === 'start-turn')
        f.observations.saveTurn(f.binding, { turn: 1, expected_ref: null, status: 'running' });
      return Promise.resolve({ t: 'ok' });
    },
  };
  const clock = sleeper();
  const turns = new RuntimeProgrammeTurns(
    { get: () => owner, ownerOf: () => owner, placementBinding: () => placement } as never,
    { get: () => client } as never,
    { pendingIds: () => [] } as never,
    {} as never,
    () => true,
    clock.sleep,
  );
  let reads = 0;
  const caller: RuntimeTurnCaller = {
    check: () => {},
    reserve: () => 1,
    read: (id, turn) => {
      reads++;
      return f.observations.turn(id, turn);
    },
    checkCancellation: () => {},
    releaseUnused: () => {},
  };
  const complete = (reply = 'done') =>
    f.observations.saveTurn(f.binding, {
      turn: 1,
      expected_ref: null,
      status: 'completed',
      reply,
    });
  return {
    f,
    turns,
    caller,
    clock,
    sent,
    complete,
    reads: () => reads,
    settles: resultSettles(f.db),
  };
}

function track(promise: Promise<string>) {
  const state: { value?: string; error?: unknown; done: boolean } = { done: false };
  promise.then(
    (value) => Object.assign(state, { value, done: true }),
    (error: unknown) => Object.assign(state, { error, done: true }),
  );
  return state;
}

describe('settle event for exact asks (X30)', () => {
  it('returns within one event-loop turn of the result commit', async () => {
    const h = harness();
    const ask = track(
      h.turns.askFor(
        'session',
        h.caller,
        'hello',
        new AbortController().signal,
        undefined,
        undefined,
        undefined,
        h.settles,
      ),
    );
    await settle();
    expect(h.sent).toEqual(['inspect', 'start-turn']);
    expect(ask.done).toBe(false);
    expect(h.clock.open().map((sleep) => sleep.ms)).toEqual([100]);
    const readsBefore = h.reads();

    h.complete('the reply');
    await tick();

    expect(ask).toMatchObject({ done: true, value: 'the reply' });
    // The pending fallback was cancelled, not left to run.
    expect(h.clock.open()).toEqual([]);
    expect(h.reads()).toBe(readsBefore + 1);
    expect(h.settles.waiting()).toBe(0);
  });

  it('reads at most once per 2 s once the backoff has grown', async () => {
    const h = harness();
    const ask = track(
      h.turns.askFor(
        'session',
        h.caller,
        'hello',
        new AbortController().signal,
        undefined,
        undefined,
        undefined,
        h.settles,
      ),
    );
    await settle();
    let elapsed = 0;
    const readsAtStart = h.reads();
    while (elapsed < 60_000) {
      const [current] = h.clock.open();
      expect(current).toBeDefined();
      elapsed += current!.ms;
      current!.end();
      await settle();
    }
    const durations = h.clock.sleeps.map((sleep) => sleep.ms);
    expect(durations.slice(0, 7)).toEqual([100, 200, 400, 800, 1600, 2000, 2000]);
    expect(Math.max(...durations)).toBe(2000);
    // One read per ended fallback: five short ones, then one per 2 s.
    const reads = h.reads() - readsAtStart;
    expect(reads).toBe(durations.length - 1);
    expect(reads).toBeLessThanOrEqual(5 + 60_000 / 2000);
    expect(ask.done).toBe(false);

    h.complete();
    await tick();
    expect(ask).toMatchObject({ done: true, value: 'done' });
  });

  it('still returns when the event is missed', async () => {
    const h = harness();
    const ask = track(
      h.turns.askFor(
        'session',
        h.caller,
        'hello',
        new AbortController().signal,
        undefined,
        undefined,
        undefined,
        h.settles,
      ),
    );
    await settle();
    // Written past the store, so no settle event can fire for it.
    h.f.db
      .prepare('UPDATE runtime_turns SET result = ? WHERE runtime_id = ? AND turn = 1')
      .run(
        JSON.stringify({ turn: 1, expected_ref: null, status: 'completed', reply: 'missed' }),
        h.f.binding.runtime_id,
      );
    await settle();
    expect(ask.done).toBe(false);
    const [fallback] = h.clock.open();
    expect(fallback!.ms).toBe(100);
    fallback!.end();
    await settle();
    expect(ask).toMatchObject({ done: true, value: 'missed' });
    expect(h.settles.waiting()).toBe(0);
  });

  it('fires nothing for a result write that rolled back', async () => {
    const h = harness();
    const ask = track(
      h.turns.askFor(
        'session',
        h.caller,
        'hello',
        new AbortController().signal,
        undefined,
        undefined,
        undefined,
        h.settles,
      ),
    );
    await settle();
    const readsBefore = h.reads();
    expect(() =>
      h.f.db.transaction(() => {
        h.complete('rolled back');
        throw new Error('roll back');
      })(),
    ).toThrow('roll back');
    await settle();
    expect(ask.done).toBe(false);
    expect(h.reads()).toBe(readsBefore);
    expect(h.clock.open().map((sleep) => sleep.ms)).toEqual([100]);

    h.complete('kept');
    await tick();
    expect(ask).toMatchObject({ done: true, value: 'kept' });
  });

  it('wakes once for a result written inside a nested transaction', async () => {
    const h = harness();
    const ask = track(
      h.turns.askFor(
        'session',
        h.caller,
        'hello',
        new AbortController().signal,
        undefined,
        undefined,
        undefined,
        h.settles,
      ),
    );
    await settle();
    // saveTurn opens its own transaction, which nests as a savepoint here.
    h.f.db.transaction(() => {
      h.complete('outer');
    })();
    await tick();
    expect(ask).toMatchObject({ done: true, value: 'outer' });
    expect(h.settles.waiting()).toBe(0);
  });

  it('does not wake inside a manual BEGIN held across an await', async () => {
    const h = harness();
    const ask = track(
      h.turns.askFor(
        'session',
        h.caller,
        'hello',
        new AbortController().signal,
        undefined,
        undefined,
        undefined,
        h.settles,
      ),
    );
    await settle();
    const readsBefore = h.reads();
    h.f.db.exec('BEGIN');
    h.complete('held');
    // The settle event fires while the transaction is still open. It must not
    // read the uncommitted row on the same connection and wake the ask.
    await settle();
    expect(h.f.db.inTransaction).toBe(true);
    expect(ask.done).toBe(false);
    expect(h.reads()).toBe(readsBefore);
    expect(h.clock.open().map((sleep) => sleep.ms)).toEqual([100]);
    h.f.db.exec('COMMIT');
    await settle();
    // The event was spent while the transaction was open: the pending
    // fallback is the only way out.
    expect(ask.done).toBe(false);
    h.clock.open()[0]!.end();
    await settle();
    expect(ask).toMatchObject({ done: true, value: 'held' });
    expect(h.settles.waiting()).toBe(0);
  });

  it('leaves no listener and no fallback after an abort', async () => {
    const h = harness();
    const controller = new AbortController();
    const ask = track(
      h.turns.askFor(
        'session',
        h.caller,
        'hello',
        controller.signal,
        undefined,
        () => true,
        undefined,
        h.settles,
      ),
    );
    await settle();
    expect(h.settles.waiting()).toBe(1);
    controller.abort();
    await settle();
    expect(ask.done).toBe(true);
    expect(ask.error).toBeDefined();
    expect(h.clock.open()).toEqual([]);
    expect(h.settles.waiting()).toBe(0);
  });

  it('keeps the fixed 100 ms read for a caller without a wake source', async () => {
    const h = harness();
    const ask = track(h.turns.askFor('session', h.caller, 'hello', new AbortController().signal));
    await settle();
    const readsAtStart = h.reads();
    for (let i = 0; i < 12; i++) {
      const [current] = h.clock.open();
      expect(current!.ms).toBe(100);
      current!.end();
      await settle();
    }
    expect(h.clock.sleeps.every((sleep) => sleep.ms === 100)).toBe(true);
    expect(h.reads() - readsAtStart).toBe(12);
    // A commit does not wake it: only its next 100 ms read sees the result.
    h.complete('polled');
    await settle();
    expect(ask.done).toBe(false);
    expect(h.settles.waiting()).toBe(0);
    h.clock.open()[0]!.end();
    await settle();
    expect(ask).toMatchObject({ done: true, value: 'polled' });
  });
});

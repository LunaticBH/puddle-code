/**
 * The idle cost of peer control (peer agents X23, roadmap 3.19). The world is
 * `peerAskWorld`: real stores, grants, guard, routes, `RuntimeProgrammeTurns`
 * and `PeerAsks`, with fake runtime connections. Every clock, sleep and timer
 * is the test's own, so nothing here waits on the real clock.
 *
 * The first case is a guard, not failing first: with the setting on and three
 * idle children no timer, sleep or settle waiter stays armed, before any ask
 * and after each child has answered one. Global `setTimeout` and
 * `setInterval` are faked too, so a timer some module arms on its own counts.
 *
 * The second case failed first against `askFor`'s fixed 100 ms read: with
 * three open asks the results store is read at most once per 2 s per ask
 * after the first seconds (X30's settle event and doubling fallback).
 *
 * The third case failed first too, with 30 writes in 20 s: each of those
 * reads also wrote the ask's row when nothing had changed, a cost the full
 * Windows reading of the harness (XM0) found.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RuntimeObservationStore } from '../../src/db/stores/runtime-observations.js';
import { resultSettles } from '../../src/db/stores/runtime-results/settle.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_573;
/** The simulated time the open asks run, and the first seconds the backoff takes to grow. */
const OPEN_MS = 60_000;
const SETTLING_MS = 5_000;
/** X30's longest fallback step: an open ask reads at most once per this, once grown. */
const STEP_MS = 2_000;

let world: PeerAskWorld | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await world?.close();
  world = null;
});

function post(x: PeerAskWorld, token: string, chat: string) {
  return x.call('POST', `/chats/${chat}/asks`, token, {
    request_id: randomUUID().replace(/-/g, '').slice(0, 24),
    prompt: 'Review the plan.',
    // Longer than the simulated time, so no deadline ends an ask here.
    deadline_seconds: 3_600,
  });
}

const starts = (x: PeerAskWorld, chat: string) =>
  x.children.get(chat)!.requests.filter((request) => request.t === 'start-turn');

/** Everything that could wake this process while nothing is asked. */
function armed(x: PeerAskWorld) {
  return {
    timers: x.openTimers().length,
    sleeps: x.openSleeps().length,
    settleWaiters: resultSettles(x.db).waiting(),
    globalTimers: vi.getTimerCount(),
  };
}
const NOTHING = { timers: 0, sleeps: 0, settleWaiters: 0, globalTimers: 0 };

/**
 * Ends the earliest due open sleep, moving the clock to its end (and firing
 * any timer due by then), until `ms` of simulated time has passed.
 */
async function runFor(x: PeerAskWorld, ms: number) {
  const until = x.now() + ms;
  for (;;) {
    await x.settle();
    const open = x.openSleeps();
    if (open.length === 0) throw new Error('No sleep is open');
    const next = open.reduce((a, b) => (b.at + b.ms < a.at + a.ms ? b : a));
    const due = next.at + next.ms;
    if (due > until) {
      await x.advance(until - x.now());
      return;
    }
    await x.advance(Math.max(0, due - x.now()));
    next.end();
  }
}

describe('the idle cost of peer control (X23)', () => {
  it('keeps no timer armed with the setting on and three idle children', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    const x = (world = peerAskWorld(PORT, { askSleep: 'driven' }));
    expect(x.profiles.getSettings(x.profile.id).peerControl).toBe(true);
    const me = x.chat(x.root);
    const kids = [x.child(me), x.child(me), x.child(me)];
    const token = await x.tokenOf(me);
    await x.settle();
    expect(armed(x)).toEqual(NOTHING);

    // Each child answers one ask. Once all have settled nothing is left armed.
    const askIds: string[] = [];
    for (const kid of kids) {
      const response = await post(x, token, kid.id);
      expect(response.status).toBe(202);
      askIds.push(((await response.json()) as { ask_id: string }).ask_id);
    }
    await x.settle();
    for (const kid of kids) {
      const [sent] = starts(x, kid.id);
      expect(sent).toBeDefined();
      kid.result(sent!.turn!, { status: 'completed', reply: 'Done.' });
    }
    await x.settle();
    for (const askId of askIds) expect(x.row(askId)).toMatchObject({ status: 'completed' });
    expect(armed(x)).toEqual(NOTHING);

    // Reading the settled asks arms nothing either.
    for (const askId of askIds) await x.call('GET', `/asks/${askId}`, token);
    await x.settle();
    expect(armed(x)).toEqual(NOTHING);
  });

  it('reads the results store at most once per 2 s per open ask after the first seconds', async () => {
    const x = (world = peerAskWorld(PORT, { askSleep: 'driven' }));
    const me = x.chat(x.root);
    const kids = [x.child(me), x.child(me), x.child(me)];
    const token = await x.tokenOf(me);
    const reads = new Map<string, number>();
    const original = RuntimeObservationStore.prototype.turn;
    vi.spyOn(RuntimeObservationStore.prototype, 'turn').mockImplementation(function (
      this: RuntimeObservationStore,
      runtimeId: string,
      turn: number,
    ) {
      reads.set(runtimeId, (reads.get(runtimeId) ?? 0) + 1);
      return original.call(this, runtimeId, turn);
    });
    for (const kid of kids) expect((await post(x, token, kid.id)).status).toBe(202);
    await x.settle();
    for (const kid of kids) expect(starts(x, kid.id)).toHaveLength(1);

    await runFor(x, SETTLING_MS);
    const before = new Map(reads);
    await runFor(x, OPEN_MS - SETTLING_MS);
    const bound = Math.ceil((OPEN_MS - SETTLING_MS) / STEP_MS) + 1;
    for (const kid of kids) {
      const count = (reads.get(kid.runtimeId) ?? 0) - (before.get(kid.runtimeId) ?? 0);
      expect(count, `reads of ${kid.runtimeId}`).toBeGreaterThan(0);
      expect(count, `reads of ${kid.runtimeId}`).toBeLessThanOrEqual(bound);
    }
    // Still open, each sent once, with its deadline timer and nothing more.
    for (const kid of kids) expect(starts(x, kid.id)).toHaveLength(1);
    expect(x.openTimers()).toHaveLength(3);
    expect(x.openSleeps()).toHaveLength(3);

    // Once they answer, everything the open asks armed is gone.
    for (const kid of kids)
      kid.result(starts(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'Done.' });
    await x.settle();
    expect(x.openTimers()).toEqual([]);
    expect(x.openSleeps()).toEqual([]);
    expect(resultSettles(x.db).waiting()).toBe(0);
  });

  it('writes nothing on a read of an open ask whose state has not changed', async () => {
    const x = (world = peerAskWorld(PORT, { askSleep: 'driven' }));
    const me = x.chat(x.root);
    const kids = [x.child(me), x.child(me), x.child(me)];
    const token = await x.tokenOf(me);
    let reads = 0;
    const original = RuntimeObservationStore.prototype.turn;
    vi.spyOn(RuntimeObservationStore.prototype, 'turn').mockImplementation(function (
      this: RuntimeObservationStore,
      runtimeId: string,
      turn: number,
    ) {
      reads++;
      return original.call(this, runtimeId, turn);
    });
    const askIds: string[] = [];
    for (const kid of kids)
      askIds.push(((await (await post(x, token, kid.id)).json()) as { ask_id: string }).ask_id);
    await runFor(x, SETTLING_MS);
    for (const askId of askIds) expect(x.row(askId)).toMatchObject({ status: 'running' });
    const changes = () => (x.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = { changes: changes(), reads };
    await runFor(x, 20_000);
    expect(reads - before.reads).toBeGreaterThan(0);
    // Each read observes the child, but an unchanged state is not written again.
    expect(changes() - before.changes).toBe(0);

    // A changed state is still recorded: the child works, then waits on its owner.
    x.sessions.setStatus(kids[0]!.id, 'running');
    await runFor(x, 5_000);
    expect(x.row(askIds[0]!)).toMatchObject({ status: 'running', child_busy: 1 });
    x.sessions.setStatus(kids[0]!.id, 'waiting_input');
    await runFor(x, 5_000);
    expect(x.row(askIds[0]!)).toMatchObject({ status: 'waiting_owner', owner_waited: 1 });
    for (const askId of askIds.slice(1)) expect(x.row(askId)).toMatchObject({ status: 'running' });
  });
});

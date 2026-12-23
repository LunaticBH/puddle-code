/**
 * Restart observation and disposal of exact peer asks (peer agents X26,
 * roadmap 3.12 and 3.17). A restart stops the ask service as daemon shutdown
 * does and builds the next one over the same database, which runs its boot
 * pass. No background observer is started: an open ask settles when it is
 * read, or once at its deadline. Nothing is ever sent twice. A caller's kill
 * or archive marks its unread results consumed, so the child's result window
 * can reclaim them.
 *
 * Every clock, sleep and timer is the test's own, so nothing here waits on
 * the real clock.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { TURN_ERRORS } from '../../src/agents/turn-errors.js';
import type { PeerAsks } from '../../src/peers/asks.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_541;
let world: PeerAskWorld | null = null;
let next: PeerAsks | null = null;
afterEach(async () => {
  await next?.close();
  next = null;
  await world?.close();
  world = null;
});

function setup() {
  const x = peerAskWorld(PORT);
  world = x;
  const me = x.chat(x.root);
  const kid = x.child(me);
  return { x, me, kid, caller: { profileId: x.profile.id, sessionId: me } };
}

/** Stops the ask service as daemon shutdown does, and builds and boots the next one. */
async function restart(x: PeerAskWorld): Promise<PeerAsks> {
  await next?.close();
  await x.asks.close();
  next = x.makeAsks();
  return next;
}

async function json(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

function post(x: PeerAskWorld, token: string, chat: string, body: Record<string, unknown> = {}) {
  return x.call('POST', `/chats/${chat}/asks`, token, {
    request_id: randomUUID().replace(/-/g, '').slice(0, 24),
    prompt: 'Review the plan.',
    ...body,
  });
}

const sends = (x: PeerAskWorld, chat: string) =>
  x.children.get(chat)!.requests.filter((request) => request.t === 'start-turn');
const cancels = (x: PeerAskWorld, chat: string) =>
  x.children.get(chat)!.requests.filter((request) => request.t === 'cancel-turn');

function consumed(x: PeerAskWorld, askId: string): number | undefined {
  const row = x.row(askId)!;
  return (
    x.db
      .prepare('SELECT consumed FROM runtime_turns WHERE runtime_id = ? AND turn = ?')
      .get(row.runtime_id, row.turn) as { consumed: number } | undefined
  )?.consumed;
}

function settledEvents(x: PeerAskWorld, askId: string): number {
  return (
    x.db.prepare("SELECT payload FROM events WHERE type = 'peer_ask_settled'").all() as Array<{
      payload: string;
    }>
  ).filter((event) => event.payload.includes(askId)).length;
}

describe('a wait after a daemon restart', () => {
  it('reads the retained result once, and ack marks it consumed', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    expect(sends(x, kid.id)).toHaveLength(1);
    const asks = await restart(x);
    // The owner kept the turn: its result lands after the restart.
    kid.result(sends(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'After the restart.' });
    const read = await asks.wait(caller, askId, 5, new AbortController().signal);
    expect(read).toMatchObject({ status: 'completed', reply: 'After the restart.' });
    expect(await asks.wait(caller, askId, 5, new AbortController().signal)).toMatchObject({
      status: 'completed',
    });
    expect(settledEvents(x, askId)).toBe(1);
    expect(consumed(x, askId)).toBe(0);
    expect(asks.ack(caller, askId)).toEqual({ ask_id: askId, acknowledged: true });
    expect(consumed(x, askId)).toBe(1);
    expect(sends(x, kid.id)).toHaveLength(1);
    expect(kid.writes).toEqual([]);
    // The child takes a new ask.
    expect(() =>
      asks.ask(caller, kid.id, { request_id: 'next-ask', prompt: 'Again.' }),
    ).not.toThrow();
  });

  it('reads an open ask whose runtime ended with no result as unknown', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    const asks = await restart(x);
    // The owner is gone and kept no result for the turn.
    x.runtimes.finish(kid.runtimeId, 'exited', () => {});
    expect(asks.view(caller, askId)).toMatchObject({ status: 'unknown', error: 'runtime_ended' });
    expect(sends(x, kid.id)).toHaveLength(1);
    expect(kid.writes).toEqual([]);
  });

  it('sets the reason from the retained result, and keeps it after the result is reclaimed', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    const asks = await restart(x);
    kid.result(sends(x, kid.id)[0]!.turn!, { status: 'failed', error: TURN_ERRORS.noReply });
    expect(asks.view(caller, askId)).toMatchObject({ status: 'failed', reason: 'no_reply' });
    const row = x.row(askId)!;
    x.db
      .prepare('DELETE FROM runtime_turns WHERE runtime_id = ? AND turn = ?')
      .run(row.runtime_id, row.turn);
    expect(asks.view(caller, askId)).toMatchObject({ status: 'failed', reason: 'no_reply' });
  });
});

describe('a wait after a caller resume', () => {
  it('reads the retained result through the new grant, and ack marks it consumed', async () => {
    const { x, me, kid } = setup();
    const first = await x.tokenOf(me);
    const askId = (await json(await post(x, first, kid.id))).ask_id as string;
    await x.settle();
    // The caller's runtime ends, as the reconciler retires it, and the same
    // placement resumes on a new one.
    x.grants.retired(x.runtimes.ownerOf(me)!.runtime_id);
    const second = await x.tokenOf(me);
    kid.result(sends(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'Still yours.' });
    await x.settle();
    expect(await json(await x.call('GET', `/asks/${askId}?wait=5`, second))).toMatchObject({
      status: 'completed',
      reply: 'Still yours.',
    });
    expect((await x.call('GET', `/asks/${askId}`, first)).status).toBe(401);
    expect(await json(await x.call('POST', `/asks/${askId}/ack`, second, {}))).toEqual({
      ask_id: askId,
      acknowledged: true,
    });
    expect(consumed(x, askId)).toBe(1);
    expect(settledEvents(x, askId)).toBe(1);
    expect(sends(x, kid.id)).toHaveLength(1);
  });
});

describe('the boot pass', () => {
  it('settles an ask that was never sent not_sent at once, and sends nothing', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    kid.ready = false;
    const askId = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready' });
    await restart(x);
    // Before any read: its prompt was never stored, so it can never be sent.
    expect(x.row(askId)).toMatchObject({
      status: 'not_sent',
      error_code: 'not_sent',
      reason: null,
    });
    kid.ready = true;
    await x.drive(() => false, 50);
    expect(sends(x, kid.id)).toEqual([]);
    expect(settledEvents(x, askId)).toBe(1);
    // Its child is free for a new ask.
    expect(() =>
      next!.ask(caller, kid.id, { request_id: 'next-ask', prompt: 'Again.' }),
    ).not.toThrow();
  });

  it('settles a never sent ask to a child that reads fallback not_sent with peer_not_askable', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.ready = false;
    const askId = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    kid.nativeSync = 'fallback';
    await restart(x);
    expect(x.row(askId)).toMatchObject({
      status: 'not_sent',
      error_code: 'peer_not_askable',
      reason: null,
    });
    expect(sends(x, kid.id)).toEqual([]);
  });

  it('arms no timer and no loop while no ask is open, and one timer per open ask', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const done = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    kid.result(sends(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'Done.' });
    await x.settle();
    expect(x.row(done)).toMatchObject({ status: 'completed' });
    const booted = await restart(x);
    expect(x.openTimers()).toEqual([]);
    expect(x.openSleeps()).toEqual([]);

    const open = booted.ask(caller, x.child(me).id, { request_id: 'open-1', prompt: 'Hi.' }).ask_id;
    await x.settle();
    const asks = await restart(x);
    expect(x.openTimers()).toHaveLength(1);
    expect(x.openSleeps()).toEqual([]);
    const row = x.row(open as string)!;
    x.children.get(row.target_session_id as string)!.result(row.turn as number, {
      status: 'completed',
      reply: 'Done too.',
    });
    expect(asks.view(caller, open as string)).toMatchObject({ status: 'completed' });
    expect(x.openTimers()).toEqual([]);
    expect(x.openSleeps()).toEqual([]);
  });
});

describe('the deadline after a restart', () => {
  it('ends an open ask once, with one cancel', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    // The turn runs on after the cancel, so only the deadline settles the ask.
    kid.cancelSettles = false;
    const asks = await restart(x);
    expect(asks.view(caller, askId as string)).toMatchObject({ status: 'running' });
    await x.advance(61_000);
    expect(x.row(askId as string)).toMatchObject({
      status: 'deadline',
      error_code: 'deadline',
      cancellation_attempted: 1,
    });
    expect(cancels(x, kid.id)).toHaveLength(1);
    expect(kid.writes).toHaveLength(1);
    await x.advance(61_000);
    expect(asks.view(caller, askId as string)).toMatchObject({ status: 'deadline' });
    expect(cancels(x, kid.id)).toHaveLength(1);
    expect(settledEvents(x, askId as string)).toBe(1);
    expect(sends(x, kid.id)).toHaveLength(1);
    expect(x.openTimers()).toEqual([]);
  });

  it('ends an ask read after its deadline with the same one cancel', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    kid.cancelSettles = false;
    const asks = await restart(x);
    // The clock moves on and a read comes before the timer fires.
    for (const timer of x.openTimers()) timer.at = Number.MAX_SAFE_INTEGER;
    await x.advance(61_000);
    expect(asks.view(caller, askId as string)).toMatchObject({ status: 'deadline' });
    await x.settle();
    expect(cancels(x, kid.id)).toHaveLength(1);
    expect(x.openTimers()).toEqual([]);
  });

  it('ends it in Puddle only while the child may wait on its owner', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    const asks = await restart(x);
    x.pending.add(kid.id);
    await x.advance(61_000);
    expect(asks.view(caller, askId as string)).toMatchObject({
      status: 'deadline',
      error: 'deadline',
    });
    expect(cancels(x, kid.id)).toEqual([]);
    expect(kid.writes).toEqual([]);
  });

  it('frees an ask past its deadline from maxOpenAsks', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    await post(x, token, kid.id, { deadline_seconds: 60 });
    await x.settle();
    const asks = await restart(x);
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxOpenAsks: 1 } });
    const other = x.child(me);
    expect(() => asks.ask(caller, other.id, { request_id: 'early', prompt: 'Hi.' })).toThrow(
      expect.objectContaining({ code: 'asks_exceeded' }),
    );
    await x.advance(61_000);
    expect(() => asks.ask(caller, other.id, { request_id: 'late', prompt: 'Hi.' })).not.toThrow();
  });
});

/**
 * Stops the ask service, lets `ms` pass while the daemon is down, then builds
 * and boots the next one, as a daemon that comes back after the deadline.
 */
async function restartAfter(x: PeerAskWorld, ms: number): Promise<PeerAsks> {
  await x.asks.close();
  await x.advance(ms);
  return restart(x);
}

describe('a deadline that passed while the owner is not yet reconciled (X26 review)', () => {
  it('waits for the owner, so a result it kept settles the ask with no cancel', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    // The owner is unavailable at boot: its journal result is not committed.
    kid.connected = false;
    x.reconciling.add(kid.runtimeId);
    const asks = await restartAfter(x, 61_000);
    await x.advance(0);
    expect(x.row(askId as string)).toMatchObject({ status: 'running' });
    expect(asks.view(caller, askId as string)).toMatchObject({ status: 'running' });
    expect(x.openTimers()).toHaveLength(1);
    // It reconnects and the reconciler commits the reply it kept.
    kid.result(sends(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'In time.' });
    kid.connected = true;
    x.reconciling.delete(kid.runtimeId);
    await x.advance(1_000);
    expect(asks.view(caller, askId as string)).toMatchObject({
      status: 'completed',
      reply: 'In time.',
    });
    expect(cancels(x, kid.id)).toEqual([]);
    expect(settledEvents(x, askId as string)).toBe(1);
    expect(x.openTimers()).toEqual([]);
  });

  it('ends it with one cancel once the owner is reconciled with the turn still running', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    kid.cancelSettles = false;
    kid.connected = false;
    x.reconciling.add(kid.runtimeId);
    await restartAfter(x, 61_000);
    await x.advance(0);
    expect(x.row(askId as string)).toMatchObject({ status: 'running' });
    kid.connected = true;
    x.reconciling.delete(kid.runtimeId);
    await x.advance(1_000);
    expect(x.row(askId as string)).toMatchObject({
      status: 'deadline',
      cancellation_attempted: 1,
    });
    expect(cancels(x, kid.id)).toHaveLength(1);
    expect(sends(x, kid.id)).toHaveLength(1);
    expect(x.openTimers()).toEqual([]);
  });

  it('settles deadline once the grace ends while the owner stays unreconciled', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    kid.connected = false;
    x.reconciling.add(kid.runtimeId);
    await restartAfter(x, 61_000);
    await x.advance(0);
    // One timer at a time while it waits, never more.
    for (let i = 0; i < 20 && x.openTimers().length > 0; i++) {
      expect(x.openTimers()).toHaveLength(1);
      await x.advance(30_000);
    }
    expect(x.row(askId as string)).toMatchObject({ status: 'deadline', error_code: 'deadline' });
    expect(cancels(x, kid.id)).toEqual([]);
    expect(settledEvents(x, askId as string)).toBe(1);
    expect(x.openTimers()).toEqual([]);
  });
});

describe('the off switch after a restart (X26 review)', () => {
  it('ends an open ask with exactly one cancel', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    kid.cancelSettles = false;
    await restart(x);
    x.profiles.patchSettings(x.profile.id, { peerControl: false });
    await x.settle();
    expect(x.row(askId)).toMatchObject({
      status: 'cancelled',
      error_code: 'peer_control_off',
      cancellation_attempted: 1,
    });
    expect(cancels(x, kid.id)).toHaveLength(1);
    expect(kid.writes).toHaveLength(1);
    expect(settledEvents(x, askId)).toBe(1);
    expect(x.openTimers()).toEqual([]);
    // Turned off twice, it sends nothing more.
    x.profiles.patchSettings(x.profile.id, { peerControl: false });
    await x.settle();
    expect(cancels(x, kid.id)).toHaveLength(1);
  });

  it('writes nothing while the child may wait on its owner', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id))).ask_id as string;
    await x.settle();
    await restart(x);
    x.pending.add(kid.id);
    x.profiles.patchSettings(x.profile.id, { peerControl: false });
    await x.settle();
    expect(x.row(askId)).toMatchObject({ status: 'cancelled', error_code: 'peer_control_off' });
    expect(cancels(x, kid.id)).toEqual([]);
    expect(kid.writes).toEqual([]);
  });
});

describe('a cancel attempted before the restart', () => {
  it('is not sent again by the caller or by the deadline', async () => {
    const { x, me, kid, caller } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    kid.cancelSettles = false;
    kid.loseNextCancel = true;
    const lost = await x.call('POST', `/asks/${askId}/cancel`, token, { request_id: 'cancel-1' });
    expect(lost.status).toBe(409);
    expect(cancels(x, kid.id)).toHaveLength(1);
    const asks = await restart(x);
    expect(await asks.cancel(caller, askId as string, 'cancel-2')).toEqual({
      ask_id: askId,
      outcome: 'cancel_sent',
    });
    await x.advance(61_000);
    expect(x.row(askId as string)).toMatchObject({ status: 'deadline' });
    expect(cancels(x, kid.id)).toHaveLength(1);
    expect(kid.writes).toHaveLength(1);
  });
});

describe('a caller that ends', () => {
  it('marks its unread results consumed, running ones too, and no other caller’s', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const free = x.child(me, 'independent');
    const read = (await json(await post(x, token, kid.id))).ask_id as string;
    const open = (await json(await post(x, token, free.id))).ask_id as string;
    await x.settle();
    kid.result(sends(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'Unread.' });
    await x.settle();
    const you = x.chat(x.root);
    const yours = x.child(you);
    const theirs = (await json(await post(x, await x.tokenOf(you), yours.id))).ask_id as string;
    await x.settle();
    yours.result(sends(x, yours.id)[0]!.turn!, { status: 'completed', reply: 'Not mine.' });
    await x.settle();
    expect([consumed(x, read), consumed(x, open), consumed(x, theirs)]).toEqual([0, 0, 0]);

    await x.control.callerEnded(me);
    await x.settle();
    expect(consumed(x, read)).toBe(1);
    expect(consumed(x, open)).toBe(1);
    expect(consumed(x, theirs)).toBe(0);
    // The independent child's turn ends later: its result stays consumed.
    free.result(sends(x, free.id)[0]!.turn!, { status: 'completed', reply: 'Later.' });
    await x.settle();
    expect(x.row(open)).toMatchObject({ status: 'completed' });
    expect(consumed(x, open)).toBe(1);
  });

  it('marks consumed the result of an ask sent after it ended', async () => {
    const { x, me } = setup();
    const token = await x.tokenOf(me);
    const free = x.child(me, 'independent');
    free.ready = false;
    const askId = (await json(await post(x, token, free.id))).ask_id as string;
    await x.settle();
    await x.control.callerEnded(me);
    free.ready = true;
    await x.drive(() => sends(x, free.id).length > 0);
    free.result(sends(x, free.id)[0]!.turn!, { status: 'completed', reply: 'Nobody reads.' });
    await x.settle();
    expect(x.row(askId)).toMatchObject({ status: 'completed' });
    expect(consumed(x, askId)).toBe(1);
  });
});

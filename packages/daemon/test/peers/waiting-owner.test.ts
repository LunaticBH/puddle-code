/**
 * A child that probably waits on its owner (peer agents X13, roadmap 3.12 and
 * D21). A cancel would write the provider's interrupt byte, which for Claude
 * answers the owner's dialogue, so nothing may reach the child's PTY while it
 * waits: interrupt and steer refuse, and the deadline and the off switch
 * settle the ask in Puddle only. The fake control records every PTY write.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PEER_ROUTE_ERRORS } from '@puddle/shared';
import { PeerTurnCaller } from '../../src/peers/turn-caller.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_533;
const HUMAN_INPUT = 'Human input interrupted the automated turn';
let world: PeerAskWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});

async function open(body: Record<string, unknown> = {}) {
  const x = peerAskWorld(PORT);
  world = x;
  const me = x.chat(x.root);
  const kid = x.child(me);
  const token = await x.tokenOf(me);
  const response = await x.call('POST', `/chats/${kid.id}/asks`, token, {
    request_id: randomUUID().replace(/-/g, '').slice(0, 24),
    prompt: 'Change the file.',
    ...body,
  });
  expect(response.status).toBe(202);
  const askId = ((await response.json()) as { ask_id: string }).ask_id;
  await x.settle();
  const turn = kid.requests.find((request) => request.t === 'start-turn')!.turn!;
  const status = async () =>
    ((await (await x.call('GET', `/asks/${askId}`, token)).json()) as { status: string }).status;
  // The child works on the ask, then stops on a permission dialogue.
  const waitOnOwner = async () => {
    x.sessions.setStatus(kid.id, 'running');
    expect(await status()).toBe('running');
    x.sessions.setStatus(kid.id, 'waiting_input');
    expect(await status()).toBe('waiting_owner');
  };
  return { x, me, kid, token, askId, turn, status, waitOnOwner };
}

const cancels = (o: Awaited<ReturnType<typeof open>>) =>
  o.kid.requests.filter((request) => request.t === 'cancel-turn');

/** The abort signal of the ask's send, to change the child while it is aborted. */
function activeSignal(o: Awaited<ReturnType<typeof open>>): AbortSignal {
  const active = (o.x.asks as unknown as { active: Map<string, { controller: AbortController }> })
    .active;
  return active.get(o.askId)!.controller.signal;
}

describe('a child waiting on its owner', () => {
  it('reads the idle prompt the ask found as running, and waiting_input after work as waiting_owner', async () => {
    const o = await open();
    // The child was idle when the ask arrived: that is not a wait on the owner.
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(await o.status()).toBe('running');
    await o.waitOnOwner();
    // An open prompt the adapter reports reads the same way.
    o.x.sessions.setStatus(o.kid.id, 'running');
    o.x.pending.add(o.kid.id);
    expect(await o.status()).toBe('waiting_owner');
  });

  it('refuses interrupt and steer with 409 waiting_owner and writes nothing', async () => {
    const o = await open();
    await o.waitOnOwner();
    const before = o.x.row(o.askId);
    for (const requestId of ['interrupt-1', 'steer-1-cancel']) {
      const refused = await o.x.call('POST', `/asks/${o.askId}/cancel`, o.token, {
        request_id: requestId,
      });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({
        error: { code: 'waiting_owner', message: PEER_ROUTE_ERRORS.waiting_owner.message },
      });
    }
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o)).toEqual([]);
    expect(o.x.row(o.askId)).toEqual(before);
  });

  it('settles at the deadline in Puddle only', async () => {
    const o = await open({ deadline_seconds: 120 });
    await o.waitOnOwner();
    await o.x.advance(120_000);
    expect(o.x.row(o.askId)).toMatchObject({ status: 'deadline', cancellation_attempted: 0 });
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o)).toEqual([]);
    // The child's turn runs on and its result is kept for later disposal.
    o.kid.result(o.turn, { status: 'completed', reply: 'done anyway' });
    await o.x.settle();
    expect(o.x.row(o.askId)).toMatchObject({ status: 'deadline' });
    expect(o.kid.writes).toEqual([]);
  });

  it('settles on the off switch in Puddle only', async () => {
    const o = await open();
    await o.waitOnOwner();
    o.x.profiles.patchSettings(o.x.profile.id, { peerControl: false });
    await o.x.settle();
    expect(o.x.row(o.askId)).toMatchObject({
      status: 'cancelled',
      error_code: 'peer_control_off',
      cancellation_attempted: 0,
    });
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o)).toEqual([]);
  });

  it('sends one cancel on the off switch when the child is not waiting', async () => {
    const o = await open();
    o.x.profiles.patchSettings(o.x.profile.id, { peerControl: false });
    await o.x.settle();
    expect(o.x.row(o.askId)).toMatchObject({ status: 'cancelled', cancellation_attempted: 1 });
    expect(cancels(o)).toHaveLength(1);
  });

  it('writes nothing at the deadline when no read saw the child running before its dialogue', async () => {
    const o = await open({ deadline_seconds: 120 });
    // The child went running and then to a dialogue between two reads.
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(o.x.row(o.askId)).toMatchObject({ child_busy: 0 });
    await o.x.advance(120_000);
    expect(o.x.row(o.askId)).toMatchObject({ status: 'deadline', cancellation_attempted: 0 });
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o)).toEqual([]);
  });

  it('refuses a direct cancel straight after the child turns waiting, writing nothing', async () => {
    const o = await open();
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    const caller = new PeerTurnCaller(
      {
        db: o.x.db,
        asks: o.x.asks.store,
        sessions: o.x.sessions,
        accounts: o.x.accounts,
        profiles: o.x.profiles,
        links: o.x.links,
        runtimes: o.x.runtimes,
      },
      o.askId,
    );
    const binding = o.kid.binding();
    await expect(
      o.x.turns.cancelFor(
        o.kid.id,
        caller,
        { session_id: o.kid.id, segment_id: binding.active_segment_id! },
        o.turn,
        () => true,
      ),
    ).rejects.toMatchObject({ code: 'waiting_owner' });
    expect(o.x.row(o.askId)).toMatchObject({ cancellation_attempted: 0 });
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o)).toEqual([]);
  });

  it('sends no cancel when the child turns waiting while the deadline ends the send', async () => {
    const o = await open({ deadline_seconds: 120 });
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(await o.status()).toBe('running');
    // The deadline reads the child working, so the send is aborted for a
    // cancel. The dialogue opens during that abort: the cancel's own check
    // is the only guard left.
    activeSignal(o).addEventListener('abort', () =>
      o.x.sessions.setStatus(o.kid.id, 'waiting_input'),
    );
    await o.x.advance(120_000);
    expect(o.x.row(o.askId)).toMatchObject({ status: 'deadline', cancellation_attempted: 0 });
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o)).toEqual([]);
  });

  it('sends no cancel when the deadline found the child waiting, even if it works again', async () => {
    const o = await open({ deadline_seconds: 120 });
    await o.waitOnOwner();
    // The deadline settles in Puddle only. Were the send aborted for a
    // cancel, the child now reads as working and the cancel would pass.
    activeSignal(o).addEventListener('abort', () => o.x.sessions.setStatus(o.kid.id, 'running'));
    await o.x.advance(120_000);
    expect(o.x.row(o.askId)).toMatchObject({ status: 'deadline', cancellation_attempted: 0 });
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o)).toEqual([]);
  });

  it('settles owner_answered on a keystroke while waiting and keeps the caller in control', async () => {
    const o = await open();
    await o.waitOnOwner();
    o.kid.result(o.turn, { status: 'interrupted', error: HUMAN_INPUT });
    await o.x.settle();
    expect(o.x.row(o.askId)).toMatchObject({ status: 'owner_answered' });
    expect(o.kid.writes).toEqual([]);
    // The caller keeps its grant and may ask again.
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    const again = await o.x.call('POST', `/chats/${o.kid.id}/asks`, o.token, {
      request_id: 'second-ask',
      prompt: 'Carry on.',
    });
    expect(again.status).toBe(202);
  });
});

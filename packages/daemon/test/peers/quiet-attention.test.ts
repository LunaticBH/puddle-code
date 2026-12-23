/**
 * Quiet notifications for peer asks (peer agents X17, roadmap 3.12). A child's
 * turn that ends because a peer ask finished raises no idle notification, or
 * every relay would ping the owner: its attention is claimed and never told.
 * A permission wait, a limit and an exit still notify, as does a child the
 * owner took over or one that ran a turn of his after the ask, and the preview
 * of a peer child's notification names the chat that started it.
 *
 * Every clock is the test's own: the peer world's, and `Date` faked to it so
 * the notifier's five-minute window reads the same time.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentNotification, NotificationContent, RuntimeAttention } from '@puddle/shared';
import { TURN_ERRORS } from '../../src/agents/turn-errors.js';
import { RuntimeObservationStore } from '../../src/db/stores/runtime-observations.js';
import { PeerAttention, PEER_QUIET_GRACE_MS } from '../../src/peers/attention.js';
import { RuntimeNotifications } from '../../src/runtime/controller/notifications.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_542;
let world: PeerAskWorld | null = null;
const notifiers: RuntimeNotifications[] = [];
afterEach(async () => {
  for (const notifier of notifiers.splice(0)) notifier.close();
  await world?.close();
  world = null;
  vi.useRealTimers();
});

async function setup() {
  const x = peerAskWorld(PORT);
  world = x;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(x.now());
  const me = x.chat(x.root);
  x.sessions.setTitle(me, 'Release planner');
  const kid = x.child(me);
  const token = await x.tokenOf(me);
  const emitted: AgentNotification[] = [];
  const preview: NotificationContent = {
    title: 'Child work',
    body: 'Here is the plan.',
    project: x.project.id,
    session: kid.id,
  };
  const peer = new PeerAttention({
    links: x.links,
    asks: x.asks.store,
    turns: new RuntimeObservationStore(x.db),
    sessions: x.sessions,
    pendingPrompt: (id) => x.pending.has(id),
  });
  const notifier = new RuntimeNotifications({
    store: x.reconciler.attention,
    runtimes: x.runtimes,
    sessions: x.sessions,
    accounts: x.accounts,
    reconciler: x.reconciler,
    ready: () => true,
    content: async (session) => ({ ...preview, session: session.id }),
    peer,
    emit: (event) => emitted.push(event),
  });
  notifiers.push(notifier);
  let cursor = 0;
  /** The owner's attention for a chat at the world's time now. */
  const observe = (
    chat: { id: string; runtimeId: string; binding(): { active_segment_id: string | null } },
    reason: RuntimeAttention['reason'] = 'waiting_input',
  ) => {
    vi.setSystemTime(x.now());
    const attention: RuntimeAttention = {
      id: randomUUID(),
      segment_id: chat.binding().active_segment_id!,
      reason,
      created_at: new Date(x.now()).toISOString(),
    };
    x.reconciler.attention.observe(chat.runtimeId, ++cursor, chat.id, attention);
    return attention;
  };
  /** Sends one ask to the child and returns its id and turn. */
  const sent = async () => {
    const response = await x.call('POST', `/chats/${kid.id}/asks`, token, {
      request_id: randomUUID().replace(/-/g, '').slice(0, 24),
      prompt: 'Review the plan.',
    });
    expect(response.status).toBe(202);
    const askId = ((await response.json()) as { ask_id: string }).ask_id;
    await x.settle();
    const turn = kid.requests.filter((request) => request.t === 'start-turn').at(-1)!.turn!;
    x.sessions.setStatus(kid.id, 'running');
    return { askId, turn };
  };
  /** Ends the ask's turn as the reconciler would, then the child goes idle. */
  const ended = async (turn: number, value: Parameters<typeof kid.result>[1]) => {
    await x.advance(2_000);
    kid.result(turn, value);
    await x.settle();
    x.sessions.setStatus(kid.id, 'waiting_input');
  };
  const flush = async () => {
    vi.setSystemTime(x.now());
    await notifier.flush();
  };
  return { x, me, kid, emitted, preview, observe, sent, ended, flush, notifier };
}

const NAMED = 'Peer of "Release planner": Here is the plan.';

describe('a turn a peer ask ended', () => {
  it.each([
    ['completed', { status: 'completed', reply: 'Looks right.' }],
    ['failed', { status: 'failed', error: 'Provider says no' }],
    ['cancelled', { status: 'cancelled', error: TURN_ERRORS.cancelled }],
  ] as const)('raises no idle notification when it %s', async (_name, value) => {
    const o = await setup();
    const { turn } = await o.sent();
    await o.ended(turn, value);
    o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toEqual([]);
    // Claimed, not left pending: it is never told later.
    expect(o.x.reconciler.attention.pending()).toEqual([]);
    expect(o.x.reconciler.attention.claimed(o.kid.runtimeId)).toBe(true);
  });

  it('stays quiet when the attention arrives before the ask settles', async () => {
    const o = await setup();
    const { askId, turn } = await o.sent();
    // The retained result is in, the ask's own settle has not run yet.
    o.x.db
      .prepare("UPDATE peer_turns SET status = 'running', settled_at = NULL WHERE ask_id = ?")
      .run(askId);
    new RuntimeObservationStore(o.x.db).saveTurn(o.kid.binding(), {
      turn,
      expected_ref: null,
      status: 'completed',
      reply: 'Done.',
    } as never);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toEqual([]);
  });
});

describe('attention that still notifies', () => {
  it('a permission wait during the ask, with the caller named', async () => {
    const o = await setup();
    await o.sent();
    // The child stops on a dialogue: its turn has not ended.
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    const attention = o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toMatchObject([
      { id: attention.id, session: o.kid.id, reason: 'waiting_input', content: { body: NAMED } },
    ]);
  });

  it('an open prompt the adapter reports, even after the ask turn ended', async () => {
    const o = await setup();
    const { turn } = await o.sent();
    await o.ended(turn, { status: 'completed', reply: 'Done.' });
    o.x.pending.add(o.kid.id);
    o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toMatchObject([{ content: { body: NAMED } }]);
  });

  it('a usage limit', async () => {
    const o = await setup();
    const { turn } = await o.sent();
    await o.ended(turn, { status: 'completed', reply: 'Done.' });
    const attention = o.observe(o.kid);
    o.x.reconciler.limits.observe(o.kid.runtimeId, o.kid.id, {
      id: randomUUID(),
      segment_id: attention.segment_id,
      observed_at: attention.created_at,
      source: 'hook',
    });
    await o.flush();
    expect(o.emitted).toHaveLength(1);
    expect(o.emitted[0]!.content!.body.startsWith('Peer of "Release planner": ')).toBe(true);
  });

  it('an exit', async () => {
    const o = await setup();
    const { turn } = await o.sent();
    await o.ended(turn, { status: 'completed', reply: 'Done.' });
    o.x.sessions.setStatus(o.kid.id, 'exited');
    o.observe(o.kid, 'exited');
    await o.flush();
    expect(o.emitted).toMatchObject([{ reason: 'exited', content: { body: NAMED } }]);
  });

  it('a turn the owner answered and ended himself', async () => {
    const o = await setup();
    const { turn } = await o.sent();
    await o.ended(turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
    o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toHaveLength(1);
  });

  it('a later turn of the owner’s own, after the ask settled', async () => {
    const o = await setup();
    const { turn } = await o.sent();
    await o.ended(turn, { status: 'completed', reply: 'Done.' });
    await o.x.advance(PEER_QUIET_GRACE_MS + 1_000);
    o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toHaveLength(1);
  });

  it('a child the owner took over', async () => {
    const o = await setup();
    const { turn } = await o.sent();
    await o.ended(turn, { status: 'completed', reply: 'Done.' });
    o.x.links.markTakenOver(o.kid.id, new Date(o.x.now()));
    o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toMatchObject([{ content: { body: NAMED } }]);
  });

  it('a child no ask has reached, and a chat no other chat started, which keeps its preview', async () => {
    const o = await setup();
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    o.observe(o.kid);
    await o.flush();
    expect(o.emitted).toMatchObject([{ session: o.kid.id, content: { body: NAMED } }]);
    // The root chat, which no other chat started: no prefix.
    const own = o.x.connect(o.x.root);
    o.x.sessions.setStatus(o.x.root, 'waiting_input');
    o.observe(own);
    await o.flush();
    expect(o.emitted).toHaveLength(2);
    expect(o.emitted[1]).toMatchObject({ session: o.x.root, content: { body: o.preview.body } });
  });
});

describe('the preview', () => {
  it('names the caller within the body bound, with no control characters', async () => {
    const o = await setup();
    o.x.sessions.setTitle(o.me, `Planner\u0007${'x'.repeat(300)}`);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    o.observe(o.kid);
    await o.flush();
    const body = o.emitted[0]!.content!.body;
    expect(body.length).toBeLessThanOrEqual(256);
    expect(body.startsWith('Peer of "Planner')).toBe(true);
    // eslint-disable-next-line no-control-regex -- the bell must be gone.
    expect(body).not.toMatch(/[\u0000-\u001f]/);
  });
});

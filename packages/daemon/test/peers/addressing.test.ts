import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PEER_REPLY_HEADER,
  PEER_REPORT_NOT_PERMITTED,
  PEER_ROUTE_ERRORS,
  peerChatSchema,
  peerChatsResponseSchema,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { agentPeerChatRoutes } from '../../src/http/routes/agent-peer/chats.js';
import { agentPeerRoutes } from '../../src/http/routes/agent-peer/guard.js';
import { agentPeerReadRoutes } from '../../src/http/routes/agent-peer/read.js';
import { PeerStarts } from '../../src/peers/start.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';
import { peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * Addressing a tree (peer agents X12, roadmap 3.3 and 3.11). A caller reaches
 * only its own children. Its sibling's child, its grandchild, the owner's own
 * chat, a chat in another project or profile and an unknown id all get the
 * same 404 `unknown_chat`, byte for byte, so nothing tells a model that the
 * chat exists. Start answers another profile's account as a missing one. No
 * refusal writes a session event, a session row or a turn row. Asks (X13)
 * answer the same way: another caller's ask id or request id is a missing one.
 * Set, steer and stop (X14) too: nothing is stored, stopped or sent. A relay
 * (X15) answers another caller's ask, another profile's ask and every chat but
 * the caller's own children the same way, and sends nothing. A report from a
 * chat no peer started is `not_permitted`, the same for every such chat.
 */
const PORT = 40_517;
const ASK_PORT = 40_519;
let world: PeerGrantWorld | null = null;
let askWorld: PeerAskWorld | null = null;
afterEach(async () => {
  await world?.dispose();
  world = null;
  await askWorld?.close();
  askWorld = null;
});

interface RigOptions {
  /** The start's agent: absent, every account answers as unavailable. */
  adapter?: AgentAdapter;
  now?: () => number;
}

/** A chat with no caller in its own project of another profile. */
function foreignProfile(w: PeerGrantWorld) {
  const profile = w.profiles.create({ name: 'other', branch_prefix: '' });
  const repo = new RepoStore(w.db).create({
    path: join(w.home, 'other-repo'),
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = new ProjectStore(w.db).create({
    profile_id: profile.id,
    repo_id: repo.id,
    name: 'other',
  });
  const account = new AccountStore(w.db).create({
    profile_id: profile.id,
    agent_type: 'runtime-test',
    label: 'faraway',
    config_dir: join(w.home, 'faraway'),
    skip_permissions_default: false,
  });
  w.accounts.setLoggedIn(account.id, true);
  w.accounts.setPeerSettings(account.id, { peer_access: 'full' });
  const id = randomUUID();
  w.sessions.create({
    id,
    project_id: project.id,
    account_id: account.id,
    worktree_path: join(w.home, 'other-repo'),
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'runtime-test',
    agent_mode: 'interactive',
    title: null,
    skip_permissions: false,
  });
  return { id, account };
}

/** A chat with no caller in another project of the same profile. */
function otherProject(w: PeerGrantWorld): string {
  const repo = new RepoStore(w.db).create({
    path: join(w.home, 'second-repo'),
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = new ProjectStore(w.db).create({
    profile_id: w.profile.id,
    repo_id: repo.id,
    name: 'second',
  });
  const id = randomUUID();
  w.sessions.create({
    id,
    project_id: project.id,
    account_id: w.account!.id,
    worktree_path: join(w.home, 'second-repo'),
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'runtime-test',
    agent_mode: 'interactive',
    title: null,
    skip_permissions: false,
  });
  return id;
}

function rig(options: RigOptions = {}) {
  const w = peerGrantWorld(PORT);
  world = w;
  w.accounts.setPeerSettings(w.account!.id, { peer_access: 'full' });
  const create = vi.fn(async () => {
    throw new Error('A refused start must not create a chat');
  });
  const { adapter } = options;
  const starts = new PeerStarts({
    sessions: w.sessions,
    accounts: w.accounts,
    profiles: w.profiles,
    links: w.links,
    events: w.events,
    adapters: adapter
      ? { has: (id) => id === adapter.id, get: () => adapter }
      : { has: () => false, get: () => ({ id: 'none', displayName: 'None' }) as never },
    paths: { profilesDir: join(w.home, 'profiles') },
    service: { create },
    ...(options.now ? { now: options.now } : {}),
  });
  const reads = {
    sessions: w.sessions,
    accounts: w.accounts,
    profiles: w.profiles,
    links: w.links,
    adapters: { has: () => false, get: () => ({ id: 'none', displayName: 'None' }) },
  };
  const app = new Hono();
  app.route(
    '/agent-peer',
    agentPeerRoutes({ grants: w.grants, runtimes: w.runtimes }, [
      ...agentPeerReadRoutes(reads),
      ...agentPeerChatRoutes({ ...reads, starts }),
    ]),
  );
  const call = (method: 'GET' | 'POST', path: string, token: string, body?: unknown) =>
    app.request(`/agent-peer${path}`, {
      method,
      headers: {
        host: `127.0.0.1:${PORT}`,
        authorization: `Bearer ${token}`,
        'puddle-peer-helper': '1',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const tokenOf = async (sessionId: string) => (await w.attach(w.launch(sessionId)))!.token;
  const count = (table: string) =>
    (w.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const written = () => ({
    events: count('events'),
    sessions: count('sessions'),
    links: count('peer_links'),
    turns: count('runtime_turns'),
  });

  return {
    w,
    call,
    tokenOf,
    written,
    foreignProfile: () => foreignProfile(w),
    otherProject: () => otherProject(w),
    create,
  };
}

describe('addressing a tree', () => {
  it('answers every chat but the caller’s own children with the same 404', async () => {
    const r = rig();
    const { w } = r;
    // root -> me -> mine -> grandchild, and root -> sibling -> nephew.
    const me = w.chat(w.root);
    const mine = w.chat(me);
    const grandchild = w.chat(mine);
    const sibling = w.chat(w.root);
    const nephew = w.chat(sibling);
    const ownersOwn = w.chat();
    const elsewhere = r.otherProject();
    const foreign = r.foreignProfile().id;
    const token = await r.tokenOf(me);

    const own = await r.call('GET', `/chats/${mine}`, token);
    expect(own.status).toBe(200);
    expect(peerChatSchema.parse(await own.json())).toMatchObject({ chat_id: mine });

    const before = r.written();
    const answers: Array<{ status: number; text: string; reply: string | null }> = [];
    for (const id of [nephew, grandchild, ownersOwn, w.root, elsewhere, foreign, randomUUID()]) {
      const response = await r.call('GET', `/chats/${id}`, token);
      answers.push({
        status: response.status,
        text: await response.text(),
        reply: response.headers.get(PEER_REPLY_HEADER),
      });
    }
    expect(answers[0]!.status).toBe(404);
    expect(JSON.parse(answers[0]!.text)).toEqual({
      error: { code: 'unknown_chat', message: PEER_ROUTE_ERRORS.unknown_chat.message },
    });
    for (const answer of answers) expect(answer).toEqual(answers[0]);

    // `chats` lists only the caller's own child.
    const listed = peerChatsResponseSchema.parse(
      await (await r.call('GET', '/chats', token)).json(),
    );
    expect(listed.chats.map((chat) => chat.chat_id)).toEqual([mine]);
    expect(r.written()).toEqual(before);
  });

  it('answers another profile’s account by id or label as a missing account, writing nothing', async () => {
    const r = rig();
    const { w } = r;
    const me = w.chat(w.root);
    const { account } = r.foreignProfile();
    const token = await r.tokenOf(me);
    const before = r.written();
    const bodies: string[] = [];
    for (const name of [String(account.id), account.label, 'nobody', '987654']) {
      const response = await r.call('POST', '/chats', token, {
        request_id: randomUUID().replace(/-/g, '').slice(0, 20),
        account: name,
      });
      expect(response.status, name).toBe(409);
      bodies.push(await response.text());
    }
    expect(JSON.parse(bodies[0]!)).toEqual({
      error: {
        code: 'account_unavailable',
        message: PEER_ROUTE_ERRORS.account_unavailable.message,
      },
    });
    for (const body of bodies) expect(body).toBe(bodies[0]);
    expect(r.create).not.toHaveBeenCalled();
    expect(r.written()).toEqual(before);
  });

  it('refuses a start body that carries a permission field', async () => {
    const r = rig();
    const token = await r.tokenOf(r.w.chat(r.w.root));
    const before = r.written();
    const response = await r.call('POST', '/chats', token, {
      request_id: 'r1',
      account: 'fixture',
      skip_permissions: true,
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'invalid_request',
    );
    expect(r.written()).toEqual(before);
  });
});

describe('the start windows through the guard', () => {
  it('sends Retry-After with budget_exhausted and start_rate_exceeded, and the plain body', async () => {
    const now = Date.now();
    const adapter = {
      id: 'runtime-test',
      displayName: 'Runtime test',
      scriptedTurns: true,
      // The exact channel of an interactive chat (X35). Nothing launches here.
      prepareLifecycleLaunch: () => Promise.reject(new Error('Not launched in this test')),
    } as AgentAdapter;
    const r = rig({ adapter, now: () => now });
    const { w } = r;
    const me = w.chat(w.root, new Date(now - 60 * 60_000));
    // One start of this caller four minutes ago.
    w.chat(me, new Date(now - 4 * 60_000));
    const token = await r.tokenOf(me);
    const post = () =>
      r.call('POST', '/chats', token, {
        request_id: randomUUID().replace(/-/g, '').slice(0, 20),
        account: 'fixture',
      });

    w.profiles.patchSettings(w.profile.id, { peerLimits: { maxStartsPer10Min: 1 } });
    const before = r.written();
    const rate = await post();
    expect(rate.status).toBe(429);
    // The window frees its place when the start four minutes ago leaves it.
    expect(rate.headers.get('retry-after')).toBe(String(6 * 60));
    expect(await rate.json()).toEqual({
      error: {
        code: 'start_rate_exceeded',
        message: PEER_ROUTE_ERRORS.start_rate_exceeded.message,
      },
    });

    w.profiles.patchSettings(w.profile.id, {
      peerLimits: { maxStartsPer10Min: null, maxStartsPerDay: 2 },
    });
    const daily = await post();
    expect(daily.status).toBe(429);
    // The root's oldest start of the day, an hour ago, leaves it in 23 hours.
    expect(daily.headers.get('retry-after')).toBe(String(23 * 60 * 60));
    expect(await daily.json()).toEqual({
      error: {
        code: 'budget_exhausted',
        message: PEER_ROUTE_ERRORS.budget_exhausted.message,
      },
    });
    expect(r.create).not.toHaveBeenCalled();
    expect(r.written()).toEqual(before);
  });
});

describe('addressing asks (X13)', () => {
  it('answers ask, wait, reply, ack and interrupt outside the caller’s own asks with the same 404', async () => {
    const x = peerAskWorld(ASK_PORT);
    askWorld = x;
    // root -> me -> mine -> grandchild, root -> sibling -> nephew, and a chat in
    // another project and in another profile, as above.
    const me = x.chat(x.root);
    const mine = x.child(me);
    const grandchild = x.chat(mine.id);
    const sibling = x.chat(x.root);
    const nephew = x.child(sibling);
    const ownersOwn = x.chat();
    const elsewhere = otherProject(x);
    const foreign = foreignProfile(x).id;
    const token = await x.tokenOf(me);
    const siblingToken = await x.tokenOf(sibling);

    // The sibling's own ask on its child, with a request id the caller reuses.
    const theirs = await x.call('POST', `/chats/${nephew.id}/asks`, siblingToken, {
      request_id: 'shared-id',
      prompt: 'Theirs.',
    });
    expect(theirs.status).toBe(202);
    const theirAsk = ((await theirs.json()) as { ask_id: string }).ask_id;
    await x.settle();
    const ownAsk = await x.call('POST', `/chats/${mine.id}/asks`, token, {
      request_id: 'mine-id',
      prompt: 'Mine.',
    });
    expect(ownAsk.status).toBe(202);
    await x.settle();

    const before = x.written();
    const read = async (response: Response) => ({
      status: response.status,
      text: await response.text(),
      reply: response.headers.get(PEER_REPLY_HEADER),
    });
    const chats: Array<Awaited<ReturnType<typeof read>>> = [];
    const askTargets = [nephew.id, grandchild, ownersOwn, x.root, sibling, elsewhere, foreign];
    for (const id of [...askTargets, randomUUID()])
      chats.push(
        await read(
          await x.call('POST', `/chats/${id}/asks`, token, {
            request_id: 'shared-id',
            prompt: 'Hi.',
          }),
        ),
      );
    expect(chats).toHaveLength(8);
    expect(chats[0]!.status).toBe(404);
    expect(JSON.parse(chats[0]!.text)).toEqual({
      error: { code: 'unknown_chat', message: PEER_ROUTE_ERRORS.unknown_chat.message },
    });
    for (const answer of chats) expect(answer).toEqual(chats[0]);

    const asks: Array<Awaited<ReturnType<typeof read>>> = [];
    for (const id of [theirAsk, randomUUID(), 'not-a-uuid']) {
      asks.push(await read(await x.call('GET', `/asks/${id}`, token)));
      asks.push(await read(await x.call('GET', `/asks/${id}?wait=5`, token)));
      asks.push(await read(await x.call('POST', `/asks/${id}/ack`, token, {})));
      asks.push(
        await read(await x.call('POST', `/asks/${id}/cancel`, token, { request_id: 'stop-it' })),
      );
    }
    expect(asks[0]!.status).toBe(404);
    expect(JSON.parse(asks[0]!.text)).toEqual({
      error: { code: 'unknown_ask', message: PEER_ROUTE_ERRORS.unknown_ask.message },
    });
    for (const answer of asks) expect(answer).toEqual(asks[0]);

    // Another caller's request id observes as a missing one.
    const observed = [
      await read(await x.call('GET', '/requests/shared-id', token)),
      await read(await x.call('GET', '/requests/nobody-sent-this', token)),
    ];
    expect(observed[0]!.status).toBe(404);
    expect(JSON.parse(observed[0]!.text)).toEqual({
      error: { code: 'unknown_request', message: PEER_ROUTE_ERRORS.unknown_request.message },
    });
    expect(observed[1]).toEqual(observed[0]);
    // The listing holds only the caller's own ask.
    const listed = (await (await x.call('GET', '/asks', token)).json()) as {
      asks: Array<{ chat_id: string }>;
    };
    expect(listed.asks.map((entry) => entry.chat_id)).toEqual([mine.id]);
    expect(x.written()).toEqual(before);
    expect(nephew.requests.filter((request) => request.t === 'cancel-turn')).toEqual([]);
  });
});

describe('addressing set, steer and stop (X14)', () => {
  it('answers set and stop outside the caller’s own children with the same 404, writing and stopping nothing', async () => {
    const x = peerAskWorld(ASK_PORT);
    askWorld = x;
    // root -> me -> mine -> grandchild, root -> sibling -> nephew, and a chat in
    // another project and in another profile, as above.
    const me = x.chat(x.root);
    const mine = x.child(me);
    const grandchild = x.child(mine.id);
    const sibling = x.chat(x.root);
    const nephew = x.child(sibling);
    const ownersOwn = x.child(x.chat());
    const elsewhere = otherProject(x);
    const foreign = foreignProfile(x).id;
    const token = await x.tokenOf(me);
    const siblingToken = await x.tokenOf(sibling);
    // The sibling's own stop of its child, with a request id the caller reuses.
    const theirs = await x.call('POST', `/chats/${nephew.id}/stop`, siblingToken, {
      request_id: 'their-stop',
    });
    expect(theirs.status).toBe(200);
    const theirAsk = await x.call('POST', `/chats/${mine.id}/asks`, token, {
      request_id: 'mine-ask',
      prompt: 'Mine.',
    });
    expect(theirAsk.status).toBe(202);
    await x.settle();
    const stopsBefore = x.stops.length;
    const before = x.written();
    const read = async (response: Response) => ({
      status: response.status,
      text: await response.text(),
      reply: response.headers.get(PEER_REPLY_HEADER),
    });
    const targets = [
      nephew.id,
      grandchild.id,
      ownersOwn.id,
      x.root,
      sibling,
      elsewhere,
      foreign,
      randomUUID(),
    ];
    const answers: Array<Awaited<ReturnType<typeof read>>> = [];
    for (const id of targets) {
      answers.push(
        await read(
          await x.call('PUT', `/chats/${id}/settings`, token, {
            request_id: 'their-stop',
            model: 'sonnet',
            apply: 'now',
          }),
        ),
      );
      answers.push(
        await read(await x.call('POST', `/chats/${id}/stop`, token, { request_id: 'their-stop' })),
      );
      // Steer's new ask after its interrupt: the helper finds no open ask of
      // its own on the chat, and the ask is refused the same way.
      answers.push(
        await read(
          await x.call('POST', `/chats/${id}/asks`, token, {
            request_id: 'their-stop-ask',
            prompt: 'Steer.',
          }),
        ),
      );
    }
    expect(x.written()).toEqual(before);
    expect(x.stops).toHaveLength(stopsBefore);
    expect(x.settings.size).toBe(0);
    expect(answers).toHaveLength(targets.length * 3);
    expect(answers[0]!.status).toBe(404);
    expect(JSON.parse(answers[0]!.text)).toEqual({
      error: { code: 'unknown_chat', message: PEER_ROUTE_ERRORS.unknown_chat.message },
    });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    const open = (await (await x.call('GET', '/asks?open=1', token)).json()) as {
      asks: Array<{ chat_id: string }>;
    };
    expect(open.asks.map((entry) => entry.chat_id)).toEqual([mine.id]);
    // The sibling's stop request id observes as a missing one.
    const observed = await read(await x.call('GET', '/requests/their-stop', token));
    expect(observed.status).toBe(404);
    expect(JSON.parse(observed.text)).toEqual({
      error: { code: 'unknown_request', message: PEER_ROUTE_ERRORS.unknown_request.message },
    });
    // Stop all reaches only the caller's own children.
    const all = await x.call('POST', '/chats/stop', token, { request_id: 'stop-mine' });
    expect(all.status).toBe(200);
    const stopped = ((await all.json()) as { chats: Array<{ chat_id: string }> }).chats;
    expect(stopped.map((entry) => entry.chat_id).sort()).toEqual([mine.id, grandchild.id].sort());
    expect(
      x.stops
        .slice(stopsBefore)
        .map((entry) => entry.chatId)
        .sort(),
    ).toEqual([mine.id, grandchild.id].sort());
    expect(x.runtimes.ownerOf(ownersOwn.id)?.runtime_id).toBe(ownersOwn.runtimeId);
    expect(x.runtimes.ownerOf(sibling)).not.toBeNull();
    expect(nephew.requests.filter((request) => request.t === 'cancel-turn')).toEqual([]);
  });
});

describe('addressing relay and report (X15)', () => {
  const read = async (response: Response) => ({
    status: response.status,
    text: await response.text(),
    reply: response.headers.get(PEER_REPLY_HEADER),
  });
  const starts = (child: { requests: Array<{ t: string }> }) =>
    child.requests.filter((request) => request.t === 'start-turn').length;

  it('answers a relay outside the caller’s own asks and children with the same 404, writing and sending nothing', async () => {
    const x = peerAskWorld(ASK_PORT);
    askWorld = x;
    // root -> me -> source, target, mine -> grandchild, root -> sibling ->
    // nephew, and a chat in another project and in another profile, as above.
    const me = x.chat(x.root);
    const source = x.child(me);
    const target = x.child(me);
    const grandchild = x.child(source.id);
    const sibling = x.chat(x.root);
    const nephew = x.child(sibling);
    const ownersOwn = x.child(x.chat());
    const elsewhere = otherProject(x);
    const far = foreignProfile(x);
    const foreign = far.id;
    const token = await x.tokenOf(me);
    const siblingToken = await x.tokenOf(sibling);

    // A completed ask of the caller's own, and one of the sibling's.
    const completed = async (callerToken: string, child: typeof source) => {
      const sent = await x.call('POST', `/chats/${child.id}/asks`, callerToken, {
        request_id: randomUUID().replace(/-/g, '').slice(0, 24),
        prompt: 'Review the plan.',
      });
      expect(sent.status).toBe(202);
      const askId = ((await sent.json()) as { ask_id: string }).ask_id;
      await x.settle();
      const turn = child.requests.filter((request) => request.t === 'start-turn').at(-1)!.turn!;
      child.result(turn, { status: 'completed', reply: 'Done.' });
      await x.settle();
      expect(x.row(askId)).toMatchObject({ status: 'completed' });
      return askId;
    };
    const mine = await completed(token, source);
    const theirs = await completed(siblingToken, nephew);
    // Completed asks of another profile, written by hand: one from that
    // profile's own chat, and one that names the caller under that profile.
    const foreignProfileId = far.account.profile_id;
    const handWritten = (caller: string) => {
      const id = randomUUID();
      const at = new Date(x.now()).toISOString();
      x.db
        .prepare(
          `INSERT INTO peer_turns (ask_id, profile_id, caller_session_id, root_session_id,
          request_id, intent_digest, target_session_id, created_at, deadline_at, status)
          VALUES (?, ?, ?, ?, ?, 'digest', ?, ?, ?, 'completed')`,
        )
        .run(id, foreignProfileId, caller, caller, randomUUID(), target.id, at, at);
      return id;
    };
    const foreignAsk = handWritten(foreign);
    const crossedAsk = handWritten(me);

    const before = x.written();
    const sentBefore = [source, target, grandchild, nephew, ownersOwn].map(starts);
    const relay = (askId: string, chatId: string) =>
      x.call('POST', '/relays', token, {
        request_id: randomUUID().replace(/-/g, '').slice(0, 24),
        ask_id: askId,
        chat_id: chatId,
        instruction: 'Check this.',
      });

    const chats: Array<Awaited<ReturnType<typeof read>>> = [];
    const targets = [
      nephew.id,
      grandchild.id,
      ownersOwn.id,
      x.root,
      sibling,
      me,
      elsewhere,
      foreign,
      randomUUID(),
    ];
    for (const id of targets) chats.push(await read(await relay(mine, id)));
    expect(chats).toHaveLength(targets.length);
    expect(chats[0]!.status).toBe(404);
    expect(chats[0]!.reply).not.toBeNull();
    expect(JSON.parse(chats[0]!.text)).toEqual({
      error: { code: 'unknown_chat', message: PEER_ROUTE_ERRORS.unknown_chat.message },
    });
    for (const answer of chats) expect(answer).toEqual(chats[0]);

    const asks: Array<Awaited<ReturnType<typeof read>>> = [];
    for (const id of [theirs, foreignAsk, crossedAsk, randomUUID()])
      asks.push(await read(await relay(id, target.id)));
    expect(asks[0]!.status).toBe(404);
    expect(asks[0]!.reply).not.toBeNull();
    expect(JSON.parse(asks[0]!.text)).toEqual({
      error: { code: 'unknown_ask', message: PEER_ROUTE_ERRORS.unknown_ask.message },
    });
    for (const answer of asks) expect(answer).toEqual(asks[0]);

    expect(x.written()).toEqual(before);
    expect([source, target, grandchild, nephew, ownersOwn].map(starts)).toEqual(sentBefore);
    // The caller's own ask to its own child is accepted, so the refusals above
    // are about the address and nothing else.
    expect((await relay(mine, target.id)).status).toBe(202);
  });

  it('answers a report from the root and from an adopted chat the same way, writing nothing', async () => {
    const x = peerAskWorld(ASK_PORT);
    askWorld = x;
    const me = x.chat(x.root);
    // The adopt route comes later, so this row is written by hand.
    const adopted = x.chat();
    x.db
      .prepare(
        `INSERT INTO peer_links (session_id, profile_id, caller_session_id, root_session_id,
        depth, kind, pattern, access, lifetime, created_at)
        VALUES (?, ?, ?, ?, 2, 'adopted', 'adopted', 'read', 'caller', ?)`,
      )
      .run(adopted, x.profile.id, me, x.root, new Date(x.now()).toISOString());
    const rootToken = await x.tokenOf(x.root);
    const adoptedToken = await x.tokenOf(adopted);
    const before = x.written();
    const report = (token: string) =>
      x.call('POST', '/report', token, {
        request_id: randomUUID().replace(/-/g, '').slice(0, 24),
        text: 'Hello.',
      });
    const answers = [await read(await report(rootToken)), await read(await report(adoptedToken))];
    expect(answers[0]!.status).toBe(403);
    expect(JSON.parse(answers[0]!.text)).toEqual({
      error: { code: 'not_permitted', message: PEER_REPORT_NOT_PERMITTED },
    });
    expect({ ...answers[1]!, reply: null }).toEqual({ ...answers[0]!, reply: null });
    expect(answers[0]!.reply).not.toBeNull();
    expect(answers[1]!.reply).not.toBeNull();
    expect(x.written()).toEqual(before);
    expect(x.links.get(adopted)?.report).toBeNull();
  });
});

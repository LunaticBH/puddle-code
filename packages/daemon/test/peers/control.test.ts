/**
 * Set, steer, stop, lifetimes and the off switch (peer agents X14, roadmap
 * 3.9, 3.10, 3.11, 3.12 and 3.17, D17).
 *
 * Set runs on the real session service, with a recorded runtime launcher, so
 * the stored pair is the one the next launch and every later resume carry.
 * Stops run in the peer ask world: real stores, grants, guard, routes, asks
 * and `PeerControl`, with a recorded queued runtime stop. Every clock, sleep
 * and timer is the test's own.
 *
 * One case runs the real pinned helper (`windowsHide`) against the real
 * routes on a loopback server this test starts and closes.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createAdaptorServer, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PEER_STOP_LISTED,
  peerSetRequestSchema,
  peerStopResponseSchema,
  sessionPeersStopResponseSchema,
} from '@puddle/shared';
import type { AgentAdapter, LaunchOpts } from '../../src/agents/adapter.js';
import { PeerLinkStore } from '../../src/db/stores/peer-links.js';
import { ApiError } from '../../src/http/errors.js';
import { PeerRouteError } from '../../src/http/routes/agent-peer/guard.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { PeerControl } from '../../src/peers/control.js';
import { peerCreationCaller } from '../../src/peers/creation-caller.js';
import { PEER_HELPER_ASSET, PEER_HELPER_TEXT } from '../../src/peers/helper/assets.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import {
  disposeFixture,
  fakeAdapter,
  fixture,
  fixtureDatabase,
  type Fixture,
} from '../helpers/daemon-fixtures.js';
import { peerAskWorld, type Child, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_541;
const fixtures: Fixture[] = [];
let world: PeerAskWorld | null = null;
let server: ServerType | null = null;
afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
  await world?.close();
  world = null;
  for (const f of fixtures.splice(0)) disposeFixture(f);
});

// ---- Set, on the real session service ----

function settingsWorld() {
  const calls: Array<{ kind: 'launch' | 'resume'; opts: LaunchOpts }> = [];
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    scriptedTurns: true,
    launchOptions: { models: [{ value: 'sonnet', label: 'Sonnet' }], efforts: ['low', 'high'] },
    launchArgs: (opts) => {
      calls.push({ kind: 'launch', opts });
      return base.launchArgs(opts);
    },
    resumeArgs: (ref, opts) => {
      calls.push({ kind: 'resume', opts });
      return base.resumeArgs(ref, opts);
    },
  } as AgentAdapter;
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported: () => true } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const db = fixtureDatabase(f);
  const links = new PeerLinkStore(db);
  const { accounts, sessions, profiles, events } = f.stores;
  accounts.setLoggedIn(f.ids.account, true);
  accounts.setPeerSettings(f.ids.account, { peer_access: 'full' });
  profiles.patchSettings(f.ids.profile, { peerControl: true });
  const chat = (caller?: string): string => {
    const id = randomUUID();
    sessions.create(
      {
        id,
        project_id: f.ids.project,
        account_id: f.ids.account,
        worktree_path: f.repoPath,
        base_branch: 'main',
        branch: 'main',
        separate_branch: false,
        kind: 'agent',
        agent_type: adapter.id,
        title: caller ? null : 'Main chat',
        skip_permissions: false,
      },
      undefined,
      caller
        ? peerCreationCaller(links, {
            kind: 'child',
            profileId: f.ids.profile,
            callerSessionId: caller,
            pattern: 'delegate',
            access: 'read',
            lifetime: 'caller',
            requestId: randomUUID(),
            intentDigest: 'a'.repeat(64),
          })
        : undefined,
    );
    sessions.setStatus(id, 'waiting_input');
    return id;
  };
  const root = chat();
  const kid = chat(root);
  const state = {
    owner: 'runtime-1' as string | null,
    openAsk: null as string | null,
    /** The live terminals the inspection lists: the agent's alone by default. */
    terminals: [{ term: 'agent' }] as Array<{ term: string }> | null,
  };
  const fingerprint = 'c'.repeat(64);
  const inspect = vi.fn(async () => ({
    runtime: { terminals: state.terminals },
    restart: { available: true as const, fingerprint },
  }));
  /**
   * Keeps `SessionRuntimeService.restart`'s order: authority, the stop of the
   * inspected runtime (whose clean exit leaves the chat with no runtime),
   * authority again, the launch guard's authority, then the new runtime.
   */
  const restart = vi.fn(
    async (_id: string, _request: { fingerprint: string }, authorised: () => boolean) => {
      const expired = () => new ApiError(401, 'upstream_expired', 'Connection authority expired');
      if (!authorised()) throw expired();
      state.owner = null;
      if (!authorised()) throw expired();
      if (!authorised()) throw expired();
      state.owner = 'runtime-2';
      return {};
    },
  );
  const control = new PeerControl({
    sessions,
    accounts,
    profiles,
    links,
    runtimes: {
      get: () => null,
      ownerOf: () => (state.owner ? ({ runtime_id: state.owner } as never) : null),
      stopRequested: () => false,
    },
    events,
    asks: {
      store: { byRequest: () => null, byCancelRequest: () => null } as never,
      openOn: () => state.openAsk,
      endOnStop: () => false,
      attachControl: () => {},
      requestTaken: () => false,
    },
    controls: { stop: vi.fn(async () => {}) },
    service: {
      agentSettings: (id) => f.service.agentSettings(id),
      updateAgentSettings: (id, request) => f.service.updateAgentSettings(id, request),
      inspectRuntime: inspect as never,
      restartRuntime: restart,
    },
  });
  const caller = { profileId: f.ids.profile, sessionId: root };
  const set = (body: Record<string, unknown>) =>
    control.set(caller, kid, peerSetRequestSchema.parse({ request_id: randomUUID(), ...body }));
  const refusal = async (body: Record<string, unknown>) => {
    try {
      await set(body);
      return null;
    } catch (error) {
      if (error instanceof PeerRouteError) return error.code;
      throw error;
    }
  };
  const eventsOf = (type: string) =>
    (
      db
        .prepare('SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = ?')
        .get(kid, type) as { n: number }
    ).n;
  return {
    f,
    adapter,
    calls,
    launch,
    root,
    kid,
    state,
    inspect,
    restart,
    fingerprint,
    set,
    refusal,
    eventsOf,
  };
}

describe('set', () => {
  it('stores the pair on a busy child without a restart, and the next launch and every resume carry it', async () => {
    const t = settingsWorld();
    t.f.stores.sessions.setStatus(t.kid, 'running');
    expect(await t.set({ model: 'sonnet', effort: 'high' })).toEqual({
      chat_id: t.kid,
      model: 'sonnet',
      effort: 'high',
      applied: 'next_launch',
      reason: 'peer_busy',
    });
    // An open ask is busy too, however idle the child reads.
    t.f.stores.sessions.setStatus(t.kid, 'waiting_input');
    t.state.openAsk = randomUUID();
    expect((await t.set({ effort: 'low' })).reason).toBe('peer_busy');
    expect(t.inspect).not.toHaveBeenCalled();
    expect(t.restart).not.toHaveBeenCalled();
    // A model left out keeps the stored one.
    expect(t.f.service.get(t.kid)).toMatchObject({ agent_model: 'sonnet', agent_effort: 'low' });
    expect(t.eventsOf('peer_settings')).toBe(2);

    t.f.stores.sessions.setAgentSessionRef(t.kid, 'exact-ref');
    writeFileSync(join(t.f.stores.accounts.get(t.f.ids.account).config_dir, 'conv-exact-ref'), '');
    for (const round of [0, 1, 2]) {
      t.f.stores.sessions.setStatus(t.kid, 'exited');
      await t.f.service.resume(t.kid);
      expect(t.launch.mock.calls[round]![2]!.provider).toMatchObject({
        resume_ref: 'exact-ref',
        model: 'sonnet',
        effort: 'low',
      });
      expect(t.calls.at(-1)).toMatchObject({
        kind: 'resume',
        opts: { model: 'sonnet', effort: 'low' },
      });
    }
  });

  it('restarts an idle child with the fingerprint its inspection gave', async () => {
    const t = settingsWorld();
    expect(await t.set({ model: 'sonnet' })).toMatchObject({
      applied: 'restarted',
      reason: null,
    });
    expect(t.inspect).toHaveBeenCalledTimes(1);
    expect(t.restart).toHaveBeenCalledTimes(1);
    expect(t.restart.mock.calls[0]![0]).toBe(t.kid);
    expect(t.restart.mock.calls[0]![1]).toEqual({ fingerprint: t.fingerprint });
    // The restart's own stop left the chat with no runtime, and its authority
    // still held, so the chat runs again on its new runtime (review fix).
    expect(t.state.owner).toBe('runtime-2');
    // `next` stores only, and a chat with no runtime waits for its launch.
    expect(await t.set({ effort: 'high', apply: 'next' })).toMatchObject({
      applied: 'next_launch',
      reason: 'requested',
    });
    t.state.owner = null;
    expect(await t.set({ effort: 'low' })).toMatchObject({ reason: 'not_running' });
    expect(t.restart).toHaveBeenCalledTimes(1);
  });

  it('does not restart when the child took an ask while it was inspected', async () => {
    const t = settingsWorld();
    t.inspect.mockImplementationOnce(async () => {
      t.state.openAsk = randomUUID();
      return { restart: { available: true as const, fingerprint: t.fingerprint } };
    });
    expect(await t.set({ model: 'sonnet' })).toMatchObject({
      applied: 'next_launch',
      reason: 'peer_busy',
    });
    expect(t.restart).not.toHaveBeenCalled();
  });

  it('never restarts a chat with a live shell besides the agent, or with unknown terminals', async () => {
    const t = settingsWorld();
    // A restart does not recreate the owner's extra shell, and nobody reviews its loss.
    t.state.terminals = [{ term: 'agent' }, { term: 'shell-1' }];
    expect(await t.set({ model: 'sonnet' })).toMatchObject({
      applied: 'next_launch',
      reason: 'restart_unavailable',
    });
    t.state.terminals = null;
    expect(await t.set({ effort: 'low' })).toMatchObject({
      applied: 'next_launch',
      reason: 'restart_unavailable',
    });
    expect(t.restart).not.toHaveBeenCalled();
    expect(t.state.owner).toBe('runtime-1');
  });

  it('refuses an effort outside the adapter’s list, writing nothing', async () => {
    const t = settingsWorld();
    expect(await t.refusal({ effort: 'max' })).toBe('effort_unsupported');
    expect(t.f.service.agentSettings(t.kid)).toMatchObject({ model: null, effort: null });
    expect(t.eventsOf('peer_settings')).toBe(0);
    expect(t.restart).not.toHaveBeenCalled();
  });

  it('refuses peer_off and account_peer_off after the owner lowered the child, writing nothing', async () => {
    const t = settingsWorld();
    t.f.service.setPeerControl(t.kid, false);
    expect(await t.refusal({ model: 'sonnet' })).toBe('peer_off');
    t.f.service.setPeerControl(t.kid, null);
    t.f.stores.accounts.setPeerSettings(t.f.ids.account, { peer_access: 'off' });
    expect(await t.refusal({ model: 'sonnet' })).toBe('account_peer_off');
    expect(t.f.service.agentSettings(t.kid)).toMatchObject({ model: null, effort: null });
    expect(t.eventsOf('peer_settings')).toBe(0);
    expect(t.inspect).not.toHaveBeenCalled();
  });
});

// ---- The caller-end rule and the owner's route, on the real session service ----

/** The session routes behind the daemon's own error answer. */
function sessionsApp(routes: Hono): Hono {
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  // A held local lease, as the bearer middleware sets it.
  app.use('*', async (c, next) => {
    c.set('authorityValid' as never, (() => true) as never);
    await next();
  });
  return app.route('/api/sessions', routes);
}

describe('the kill and archive paths', () => {
  it('end the caller on the owner’s kill and every archive, never on a plain kill', async () => {
    const t = settingsWorld();
    const ended: string[] = [];
    t.f.service.setPeerLifetimes({
      callerEnded: async (id) => {
        ended.push(id);
      },
    });
    await t.f.service.kill(t.root);
    expect(ended).toEqual([]);
    const app = sessionsApp(
      sessionRoutes({
        service: t.f.service,
        scanner: t.f.scanner,
        transcripts: { page: async () => ({}) as never },
      }),
    );
    const killed = await app.request(`/api/sessions/${t.root}/kill`, { method: 'POST' });
    expect(killed.status, await killed.clone().text()).toBe(200);
    expect(ended).toEqual([t.root]);
    await t.f.service.archive(t.kid);
    expect(ended).toEqual([t.root, t.kid]);
  });

  it('pass the request’s authority to the caller-end, and never wait for its stops', async () => {
    const t = settingsWorld();
    const seen: Array<() => boolean> = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let called!: () => void;
    const reached = new Promise<void>((resolve) => (called = resolve));
    t.f.service.setPeerLifetimes({
      callerEnded: async (_id, authorised) => {
        seen.push(authorised);
        called();
        // Each stop may take seconds to confirm: the archive must not wait.
        await held;
      },
    });
    let lease = true;
    const archived = t.f.service.archive(t.kid, () => lease).then(() => 'archived');
    await reached;
    const outcome = await Promise.race([
      archived,
      new Promise<string>((resolve) => setImmediate(() => setImmediate(() => resolve('waiting')))),
    ]);
    expect(outcome).toBe('archived');
    expect(seen).toHaveLength(1);
    expect(seen[0]!()).toBe(true);
    lease = false;
    expect(seen[0]!()).toBe(false);
    release();
  });

  it('serves the owner’s stop of the chats a chat started, and 404 without peer control', async () => {
    const t = settingsWorld();
    const ownerStop = vi.fn(async () => ({
      chats: [{ chat_id: t.kid, outcome: 'stopped' as const }],
    }));
    const routes = (withControl: boolean) =>
      sessionsApp(
        sessionRoutes({
          service: t.f.service,
          scanner: t.f.scanner,
          transcripts: { page: async () => ({}) as never },
          ...(withControl ? { peerControl: { ownerStop } } : {}),
        }),
      );
    const served = await routes(true).request(`/api/sessions/${t.root}/peers/stop`, {
      method: 'POST',
    });
    expect(served.status).toBe(200);
    expect(sessionPeersStopResponseSchema.parse(await served.json())).toEqual({
      chats: [{ chat_id: t.kid, outcome: 'stopped' }],
    });
    // The request's lease goes with it, for each stop's dispatch check.
    expect(ownerStop).toHaveBeenCalledWith(t.root, expect.any(Function));
    const unknown = await routes(true).request(`/api/sessions/${randomUUID()}/peers/stop`, {
      method: 'POST',
    });
    expect(unknown.status).toBe(404);
    expect(
      (await routes(false).request(`/api/sessions/${t.root}/peers/stop`, { method: 'POST' }))
        .status,
    ).toBe(404);
    expect(ownerStop).toHaveBeenCalledTimes(1);
  });
});

// ---- Stops, in the peer ask world ----

const startTurns = (child: Child) => child.requests.filter((r) => r.t === 'start-turn');
const cancelTurns = (child: Child) => child.requests.filter((r) => r.t === 'cancel-turn');

async function stopWorld(port = PORT) {
  const x = peerAskWorld(port);
  world = x;
  const tokenOfChild = async (child: Child) => (await x.attach(child.runtimeId))!.token;
  const ask = async (token: string, chatId: string) => {
    const response = await x.call('POST', `/chats/${chatId}/asks`, token, {
      request_id: randomUUID(),
      prompt: 'Work on it.',
    });
    expect(response.status).toBe(202);
    await x.settle();
    return ((await response.json()) as { ask_id: string }).ask_id;
  };
  const settledEvents = (askId: string) =>
    (
      x.db
        .prepare(
          "SELECT COUNT(*) AS n FROM events WHERE type = 'peer_ask_settled' AND payload LIKE ?",
        )
        .get(`%${askId}%`) as { n: number }
    ).n;
  const stop = async (token: string, chatId: string | null, requestId = randomUUID()) => {
    const response = await x.call(
      'POST',
      chatId === null ? '/chats/stop' : `/chats/${chatId}/stop`,
      token,
      { request_id: requestId },
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { x, tokenOfChild, ask, settledEvents, stop };
}

/**
 * root (depth 0) -> one (1) -> two (2), root -> free (1, independent) ->
 * below (2). Open asks: root on one and on free, one on two.
 */
async function tree(port = PORT) {
  const s = await stopWorld(port);
  const { x } = s;
  const one = x.child(x.root);
  const two = x.child(one.id);
  const free = x.child(x.root, 'independent');
  const below = x.child(free.id);
  const rootRuntime = x.launch(x.root);
  const rootToken = (await x.attach(rootRuntime))!.token;
  const oneToken = await s.tokenOfChild(one);
  const asks = {
    one: await s.ask(rootToken, one.id),
    two: await s.ask(oneToken, two.id),
    free: await s.ask(rootToken, free.id),
  };
  return { ...s, one, two, free, below, rootRuntime, rootToken, oneToken, asks };
}

describe('set, in the peer ask world', () => {
  it('does not restart a child whose turn runs on after its ask ended in Puddle only', async () => {
    const { x } = await stopWorld();
    const me = x.chat(x.root);
    const kid = x.child(me);
    const token = await x.tokenOf(me);
    const asked = await x.call('POST', `/chats/${kid.id}/asks`, token, {
      request_id: randomUUID(),
      prompt: 'Work on it.',
      deadline_seconds: 120,
    });
    expect(asked.status).toBe(202);
    const askId = ((await asked.json()) as { ask_id: string }).ask_id;
    await x.settle();
    const turn = startTurns(kid)[0]!.turn!;
    // The child works, then stops on a dialogue for its owner, and the
    // deadline ends the ask in Puddle only: its turn runs on.
    x.sessions.setStatus(kid.id, 'running');
    await x.call('GET', `/asks/${askId}`, token);
    x.sessions.setStatus(kid.id, 'waiting_input');
    await x.call('GET', `/asks/${askId}`, token);
    await x.advance(120_000);
    expect(x.row(askId)).toMatchObject({ status: 'deadline', cancellation_attempted: 0 });
    const set = async () => {
      const response = await x.call('PUT', `/chats/${kid.id}/settings`, token, {
        request_id: randomUUID(),
        model: 'sonnet',
      });
      expect(response.status).toBe(200);
      return (await response.json()) as { applied: string; reason: string | null };
    };
    // No ask is open and the chat reads idle, but its turn still runs.
    expect(await set()).toEqual(expect.objectContaining({ reason: 'peer_busy' }));
    // A question the adapter reports for the owner is busy too.
    kid.result(turn, { status: 'completed', reply: 'done anyway' });
    x.pending.add(kid.id);
    expect(await set()).toEqual(expect.objectContaining({ reason: 'peer_busy' }));
    expect(x.service.inspections).toEqual([]);
    expect(x.service.restarts).toEqual([]);
    expect(kid.writes).toEqual([]);
    // Once the turn settled and nothing waits on the owner, it restarts.
    x.pending.delete(kid.id);
    expect(await set()).toEqual(expect.objectContaining({ applied: 'restarted' }));
    expect(x.service.restarts).toHaveLength(1);
  });
});

describe('stop', () => {
  it('stops the exact runtime once, and its caller-lifetime chats below', async () => {
    const t = await tree();
    const answer = await t.stop(t.rootToken, t.one.id, 'stop-one');
    expect(answer).toEqual({
      status: 200,
      body: {
        chats: [
          { chat_id: t.one.id, outcome: 'stopped' },
          { chat_id: t.two.id, outcome: 'stopped' },
        ],
      },
    });
    expect(t.x.stops).toEqual([
      { chatId: t.one.id, runtimeId: t.one.runtimeId },
      { chatId: t.two.id, runtimeId: t.two.runtimeId },
    ]);
    expect(t.x.links.get(t.one.id)).toMatchObject({ stop_attempted: true });
    // The open asks ended once, in Puddle only: the stop ends the turn.
    for (const id of [t.asks.one, t.asks.two]) {
      expect(t.x.row(id)).toMatchObject({ status: 'cancelled', error_code: 'peer_stopped' });
      expect(t.settledEvents(id)).toBe(1);
    }
    expect(cancelTurns(t.one)).toEqual([]);
    expect(cancelTurns(t.two)).toEqual([]);
    // A repeat of the request id answers the same and sends nothing.
    expect(await t.stop(t.rootToken, t.one.id, 'stop-one')).toEqual(answer);
    expect(t.x.stops).toHaveLength(2);
    const observed = await t.x.call('GET', '/requests/stop-one', t.rootToken);
    expect(await observed.json()).toEqual({ request_id: 'stop-one', kind: 'stop', ...answer.body });
  });

  it('never stops a replacement runtime', async () => {
    const t = await tree();
    let release!: () => void;
    t.x.stopGate.hold = new Promise<void>((resolve) => (release = resolve));
    const pending = t.stop(t.rootToken, t.free.id);
    await t.x.settle();
    // The chat moved to a new runtime while its stop waited in the queue: the
    // old one ended and the replacement is the chat's runtime at dispatch.
    // The recorder reads the target then and has no fence of its own, so only
    // PeerControl's own check keeps the replacement running.
    t.x.runtimes.finish(t.free.runtimeId, 'exited', () => {});
    const replacement = t.x.launch(t.free.id);
    expect(t.x.runtimes.ownerOf(t.free.id)?.runtime_id).toBe(replacement);
    release();
    const answer = await pending;
    expect(t.x.stops.map((entry) => entry.runtimeId)).not.toContain(replacement);
    expect(t.x.runtimes.stopRequested(replacement)).toBe(false);
    expect(t.x.runtimes.get(replacement)!.state).toBe('prepared');
    expect(answer.body).toMatchObject({
      chats: expect.arrayContaining([{ chat_id: t.free.id, outcome: 'stopped' }]),
    });
    // Nothing was sent for it, so nothing was written for it either.
    expect(t.x.links.get(t.free.id)).toMatchObject({ stop_attempted: false });
  });

  it('writes nothing for a stop refused at dispatch, and answers not_stopped', async () => {
    const t = await tree();
    // A maintenance pause, a changed runtime or lost authority refuses the
    // queued stop before its durable intent and its one send.
    t.x.stopGate.refuse = true;
    const answer = await t.stop(t.rootToken, t.one.id);
    expect(answer.body).toMatchObject({
      chats: expect.arrayContaining([{ chat_id: t.one.id, outcome: 'not_stopped' }]),
    });
    expect(t.x.runtimes.stopRequested(t.one.runtimeId)).toBe(false);
    expect(t.x.links.get(t.one.id)).toMatchObject({ stop_attempted: false });
    // The caller's open ask goes on: the child's turn was never stopped.
    expect(t.x.row(t.asks.one)).toMatchObject({ status: 'running' });
    expect(t.settledEvents(t.asks.one)).toBe(0);
    const stopped = t.x.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'peer_stopped' AND session_id = ?")
      .get(t.one.id) as { n: number };
    expect(stopped.n).toBe(0);
  });

  it('answers not_stopped for a chat still on legacy terminals, writing nothing', async () => {
    const t = await tree();
    // A chat on daemon-owned legacy terminals has no runtime to stop.
    const old = t.x.chat(t.x.root);
    t.x.legacy.add(old);
    const answer = await t.stop(t.rootToken, old);
    expect(answer).toEqual({
      status: 200,
      body: { chats: [{ chat_id: old, outcome: 'not_stopped' }] },
    });
    expect(t.x.stops).toEqual([]);
  });

  it('never reaches a chat below that the owner took over, nor what is below it', async () => {
    const t = await tree();
    const three = t.x.child(t.two.id);
    // The owner typed into `two` and took it over.
    t.x.db
      .prepare('UPDATE peer_links SET owner_took_over_at = ? WHERE session_id = ?')
      .run(new Date(t.x.now()).toISOString(), t.two.id);
    const answer = await t.stop(t.rootToken, t.one.id);
    expect(answer.body).toEqual({ chats: [{ chat_id: t.one.id, outcome: 'stopped' }] });
    expect(t.x.stops).toEqual([{ chatId: t.one.id, runtimeId: t.one.runtimeId }]);
    // Stop all and the caller-end rule leave it too.
    await t.stop(t.rootToken, null);
    await t.x.control.callerEnded(t.x.root);
    const stopped = t.x.stops.map((entry) => entry.runtimeId);
    expect(stopped).not.toContain(t.two.runtimeId);
    expect(stopped).not.toContain(three.runtimeId);
    expect(t.x.runtimes.ownerOf(t.two.id)?.runtime_id).toBe(t.two.runtimeId);
    // The owner's own stop is the owner's: it reaches the taken-over chat.
    await t.x.control.ownerStop(t.x.root);
    expect(t.x.stops.map((entry) => entry.runtimeId)).toContain(t.two.runtimeId);
    expect(t.x.stops.map((entry) => entry.runtimeId)).toContain(three.runtimeId);
  });

  it('dispatches no owner stop once the owner request’s lease is gone', async () => {
    const t = await tree();
    let lease = true;
    let release!: () => void;
    t.x.stopGate.hold = new Promise<void>((resolve) => (release = resolve));
    const pending = t.x.control.ownerStop(t.x.root, () => lease);
    await t.x.settle();
    lease = false;
    release();
    const answer = await pending;
    expect(t.x.stops).toEqual([]);
    expect(answer.chats.every((entry) => entry.outcome === 'not_stopped')).toBe(true);
    for (const id of Object.values(t.asks)) expect(t.settledEvents(id)).toBe(0);
  });

  it('sends no second stop after a lost reply', async () => {
    const t = await tree();
    t.one.loseNextStop = true;
    const first = await t.stop(t.rootToken, t.one.id);
    expect(first.body).toMatchObject({
      chats: expect.arrayContaining([{ chat_id: t.one.id, outcome: 'stop_sent' }]),
    });
    const sent = () => t.x.stops.filter((entry) => entry.runtimeId === t.one.runtimeId);
    expect(sent()).toHaveLength(1);
    // A new request id, and stop all, only observe the recorded stop.
    expect((await t.stop(t.rootToken, t.one.id)).body).toMatchObject({
      chats: expect.arrayContaining([{ chat_id: t.one.id, outcome: 'stop_sent' }]),
    });
    expect((await t.stop(t.rootToken, null)).body).toMatchObject({
      chats: expect.arrayContaining([{ chat_id: t.one.id, outcome: 'stop_sent' }]),
    });
    expect(sent()).toHaveLength(1);
    expect(t.x.runtimes.stopRequested(t.one.runtimeId)).toBe(true);
  });

  it('stops all of the caller’s children and the caller-lifetime chats below them', async () => {
    const t = await tree();
    const answer = await t.stop(t.rootToken, null);
    expect(answer.status).toBe(200);
    const chats = (answer.body as { chats: Array<{ chat_id: string }> }).chats.map(
      (entry) => entry.chat_id,
    );
    // The independent child is the caller's own child: stop all reaches it, and
    // its own caller-lifetime child goes with it.
    expect(chats.sort()).toEqual([t.one.id, t.two.id, t.free.id, t.below.id].sort());
    expect(t.x.stops).toHaveLength(4);
  });
});

describe('the stop answer', () => {
  it('stops every chat found and lists at most the schema’s bound', async () => {
    const root = randomUUID();
    const found = Array.from({ length: PEER_STOP_LISTED + 1 }, (_, n) => ({
      session_id: randomUUID(),
      caller_session_id: root,
      root_session_id: root,
      profile_id: 'p',
      depth: 1,
      lifetime: 'caller',
      owner_took_over_at: null,
      created_at: `2026-12-22T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
    }));
    const stopped: string[] = [];
    const control = new PeerControl({
      sessions: { get: () => ({ status: 'waiting_input' }) } as never,
      accounts: {} as never,
      profiles: {} as never,
      links: {
        get: () => null,
        position: () => ({ root_session_id: root }) as never,
        byRequest: () => null,
        inTree: () => found as never,
        markStop: () => {},
        profileOf: () => 'p',
      },
      runtimes: {
        get: () => null,
        ownerOf: (id: string) => ({ runtime_id: `r-${id}` }) as never,
        stopRequested: () => false,
      },
      events: { record: () => 0 },
      asks: {
        store: {} as never,
        openOn: () => null,
        endOnStop: () => false,
        attachControl: () => {},
        requestTaken: () => false,
      },
      controls: {
        stop: async (id, authorised, review) => {
          if (!authorised()) throw new Error('refused');
          review?.({}, 0);
          stopped.push(id);
        },
      },
      service: {} as never,
    });
    const answer = await control.ownerStop(root);
    expect(stopped).toHaveLength(PEER_STOP_LISTED + 1);
    expect(answer.chats).toHaveLength(PEER_STOP_LISTED);
    expect(() => peerStopResponseSchema.parse(answer)).not.toThrow();
  });
});

describe('the caller-end rule', () => {
  it('stops depth 1 and depth 2 caller-lifetime chats once, and leaves independent ones', async () => {
    const t = await tree();
    await t.x.control.callerEnded(t.x.root);
    expect(t.x.stops.map((entry) => entry.runtimeId).sort()).toEqual(
      [t.one.runtimeId, t.two.runtimeId].sort(),
    );
    for (const id of [t.asks.one, t.asks.two]) {
      expect(t.x.row(id)).toMatchObject({ status: 'cancelled', error_code: 'peer_stopped' });
      expect(t.settledEvents(id)).toBe(1);
    }
    // The independent child, its own child and its ask stay.
    expect(t.x.row(t.asks.free)).toMatchObject({ status: 'running' });
    expect(t.x.runtimes.ownerOf(t.free.id)?.runtime_id).toBe(t.free.runtimeId);
    expect(t.x.runtimes.ownerOf(t.below.id)?.runtime_id).toBe(t.below.runtimeId);
    const stopped = t.x.db
      .prepare("SELECT payload FROM events WHERE type = 'peer_stopped' AND session_id = ?")
      .all(t.two.id) as Array<{ payload: string }>;
    expect(stopped.map((row) => JSON.parse(row.payload))).toEqual([
      { by: 'lifetime', outcome: 'stopped', reason: 'caller_ended' },
    ]);
    // An archive after the kill ends it again: nothing more is sent or settled.
    await t.x.control.callerEnded(t.x.root);
    expect(t.x.stops).toHaveLength(2);
    for (const id of [t.asks.one, t.asks.two]) expect(t.settledEvents(id)).toBe(1);
    expect(cancelTurns(t.one)).toEqual([]);
    expect(cancelTurns(t.two)).toEqual([]);
  });

  it('lets the owner stop the whole subtree, independent chats included', async () => {
    const t = await tree();
    const other = t.x.child(t.x.chat());
    const answer = await t.x.control.ownerStop(t.x.root);
    expect(answer.chats.map((entry) => entry.chat_id).sort()).toEqual(
      [t.one.id, t.two.id, t.free.id, t.below.id].sort(),
    );
    expect(answer.chats.every((entry) => entry.outcome === 'stopped')).toBe(true);
    for (const id of Object.values(t.asks)) expect(t.settledEvents(id)).toBe(1);
    // The owner's other chats stay.
    expect(t.x.runtimes.ownerOf(other.id)?.runtime_id).toBe(other.runtimeId);
    expect(t.x.runtimes.ownerOf(t.x.root)?.runtime_id).toBe(t.rootRuntime);
  });
});

describe('the off switch', () => {
  it('ends each open ask once: one cancel, or nothing written for a child waiting on its owner', async () => {
    const t = await tree();
    // `two` stops on a dialogue for its owner; `one` and `free` work.
    t.x.pending.add(t.two.id);
    t.x.profiles.patchSettings(t.x.profile.id, { peerControl: false });
    await t.x.settle();
    for (const id of Object.values(t.asks)) {
      expect(t.x.row(id)).toMatchObject({ status: 'cancelled', error_code: 'peer_control_off' });
      expect(t.settledEvents(id)).toBe(1);
    }
    expect(cancelTurns(t.one)).toHaveLength(1);
    expect(cancelTurns(t.free)).toHaveLength(1);
    expect(cancelTurns(t.two)).toEqual([]);
    expect(t.two.writes).toEqual([]);
    // Off again, and on and off: nothing is ended twice.
    t.x.profiles.patchSettings(t.x.profile.id, { peerControl: false });
    t.x.profiles.patchSettings(t.x.profile.id, { peerControl: true });
    t.x.profiles.patchSettings(t.x.profile.id, { peerControl: false });
    await t.x.settle();
    for (const id of Object.values(t.asks)) expect(t.settledEvents(id)).toBe(1);
    expect(cancelTurns(t.one)).toHaveLength(1);
    expect(t.x.stops).toEqual([]);
  });
});

describe('steer', () => {
  it('sends no new ask when its interrupt does not settle within 15 seconds', async () => {
    // The server comes first: the grants and the guard take its port.
    let app: { fetch(request: Request): Response | Promise<Response> } | null = null;
    server = createAdaptorServer({ fetch: (request: Request) => app!.fetch(request) });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const { x, ask } = await stopWorld(port);
    app = x.app;
    const me = x.chat(x.root);
    const kid = x.child(me);
    const runtimeId = x.launch(me);
    const token = (await x.attach(runtimeId))!.token;
    const askId = await ask(token, kid.id);
    expect(startTurns(kid)).toHaveLength(1);
    // The interrupt reaches the child, but its turn goes on.
    kid.cancelSettles = false;
    const helpers = join(runtimeDirectory(x.home, runtimeId), 'helpers');
    mkdirSync(helpers, { recursive: true, mode: 0o700 });
    const script = join(helpers, PEER_HELPER_ASSET);
    writeFileSync(script, PEER_HELPER_TEXT);
    const file = join(x.home, 'steer.txt');
    writeFileSync(file, 'Change course.\n');
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (value !== undefined && !/^(CLAUDE|ANTHROPIC|PUDDLE_)/i.test(key)) env[key] = value;
    let output = '';
    let closed = false;
    const exited = new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, [script, 'steer', kid.id, '--prompt-file', file], {
        cwd: x.home,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => {
        closed = true;
        resolve(code);
      });
    });
    // The helper's wait runs on the test's clock: end its sleeps as they come.
    while (!closed) {
      await x.drive(() => closed, 1);
      // The helper is a real process: yield to it, never to a clock the test reads.
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    expect(await exited).toBe(5);
    expect(output).toContain('peer_busy');
    expect(cancelTurns(kid)).toHaveLength(1);
    expect(startTurns(kid)).toHaveLength(1);
    expect(x.row(askId)).toMatchObject({ status: 'running' });
    expect((x.db.prepare('SELECT COUNT(*) AS n FROM peer_turns').get() as { n: number }).n).toBe(1);
  });
});

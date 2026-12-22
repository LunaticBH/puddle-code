import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  PEER_REPLY_HEADER,
  PEER_ROUTE_ERRORS,
  peerChatsResponseSchema,
  peerWhoamiResponseSchema,
} from '@puddle/shared';
import { agentPeerRoutes } from '../../src/http/routes/agent-peer/guard.js';
import { agentPeerReadRoutes, type PeerReadDeps } from '../../src/http/routes/agent-peer/read.js';
import { peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * The read verbs of the agent peer routes (peer agents X11): whoami's depth
 * and limits, and `chats`, which lists only the caller's own children in its
 * profile, live ones and those archived in the last day, newest first.
 */

const PORT = 40_512;
let world: PeerGrantWorld | null = null;
afterEach(async () => {
  await world?.dispose();
  world = null;
});

function rig(override: Partial<PeerReadDeps> = {}) {
  const w = peerGrantWorld(PORT);
  world = w;
  const app = new Hono();
  app.route(
    '/agent-peer',
    agentPeerRoutes(
      { grants: w.grants, runtimes: w.runtimes },
      agentPeerReadRoutes({
        sessions: w.sessions,
        accounts: w.accounts,
        profiles: w.profiles,
        links: w.links,
        adapters: { has: () => false, get: () => ({ id: 'none', displayName: 'None' }) },
        ...override,
      }),
    ),
  );
  const get = (path: string, token: string) =>
    app.request(`/agent-peer${path}`, {
      headers: {
        host: `127.0.0.1:${PORT}`,
        authorization: `Bearer ${token}`,
        'puddle-peer-helper': '1',
      },
    });
  const tokenOf = async (sessionId: string) => {
    const route = await w.attach(w.launch(sessionId));
    return route!.token;
  };
  return { w, get, tokenOf };
}

describe('whoami', () => {
  it('names the chat, its account, depth and the limits with what is left where it is counted', async () => {
    const { w, get, tokenOf } = rig();
    w.profiles.patchSettings(w.profile.id, {
      peerLimits: {
        maxStartsPerDay: 5,
        maxDepth: 4,
        maxChildren: 3,
        maxLive: 10,
        maxAsksPerDay: 7,
      },
    });
    const kid = w.chat(w.root);
    w.chat(w.root);
    const ended = w.chat(w.root);
    w.sessions.setStatus(ended, 'exited');
    w.chat(kid);
    const token = await tokenOf(kid);
    const who = peerWhoamiResponseSchema.parse(await (await get('/whoami', token)).json());
    expect(who).toMatchObject({
      chat_id: kid,
      account: 'fixture',
      account_id: w.account!.id,
      provider: 'runtime-test',
      depth: 1,
      scope: 'caller',
    });
    // Four starts in the root's tree, one of them ended.
    expect(who.limits.maxStartsPerDay).toEqual({ limit: 5, left: 1 });
    // Depth 1 of 4.
    expect(who.limits.maxDepth).toEqual({ limit: 4, left: 3 });
    // One live child of this chat.
    expect(who.limits.maxChildren).toEqual({ limit: 3, left: 2 });
    // Three live peer chats in the profile: the ended one does not count.
    expect(who.limits.maxLive).toEqual({ limit: 10, left: 7 });
    // Asks are not counted before they exist, so no `left` is sent at all.
    expect(who.limits.maxAsksPerDay).toEqual({ limit: 7 });
    // An unset limit sends no `left` either.
    expect(who.limits.maxOpenAsks).toEqual({ limit: null });
  });

  it("counts what is left of the ten-minute start window from the caller's stored starts", async () => {
    const now = Date.parse('2026-12-22T12:00:00.000Z');
    const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000);
    const { w, get, tokenOf } = rig({ now: () => now });
    w.profiles.patchSettings(w.profile.id, { peerLimits: { maxStartsPer10Min: 3 } });
    const kid = w.chat(w.root, minutesAgo(60));
    // Two starts in the window, one before it, and one by another caller.
    w.chat(kid, minutesAgo(2));
    w.chat(kid, minutesAgo(5));
    w.chat(kid, minutesAgo(12));
    w.chat(w.root, minutesAgo(1));
    const who = peerWhoamiResponseSchema.parse(
      await (await get('/whoami', await tokenOf(kid))).json(),
    );
    expect(who.limits.maxStartsPer10Min).toEqual({ limit: 3, left: 1 });
  });

  it('never sends more left than the limit, or less than none', async () => {
    const { w, get, tokenOf } = rig();
    w.profiles.patchSettings(w.profile.id, { peerLimits: { maxDepth: 1, maxChildren: 1 } });
    const kid = w.chat(w.root);
    const grandchild = w.chat(kid);
    w.chat(grandchild);
    w.chat(grandchild);
    const who = peerWhoamiResponseSchema.parse(
      await (await get('/whoami', await tokenOf(grandchild))).json(),
    );
    expect(who.depth).toBe(2);
    expect(who.limits.maxDepth).toEqual({ limit: 1, left: 0 });
    expect(who.limits.maxChildren).toEqual({ limit: 1, left: 0 });
  });
});

describe('chats', () => {
  it("lists only the caller's own children, live or archived in the last day, newest first", async () => {
    // Every time is fixed, so the order never rests on the clock or a random id.
    const now = Date.parse('2026-12-22T12:00:00.000Z');
    const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000);
    const { w, get, tokenOf } = rig({ now: () => now });
    const first = w.chat(w.root, hoursAgo(4));
    const old = w.chat(w.root, hoursAgo(3));
    const recent = w.chat(w.root, hoursAgo(2));
    const second = w.chat(w.root, hoursAgo(1));
    const grandchild = w.chat(first, hoursAgo(1));
    const touched = (id: string, at: Date) =>
      w.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(at.toISOString(), id);
    w.sessions.setStatus(old, 'archived');
    touched(old, hoursAgo(48));
    w.sessions.setStatus(recent, 'archived');
    touched(recent, hoursAgo(0.5));
    const token = await tokenOf(w.root);
    const reply = peerChatsResponseSchema.parse(await (await get('/chats', token)).json());
    const ids = reply.chats.map((chat) => chat.chat_id);
    expect(ids).toEqual([second, recent, first]);
    expect(reply.more).toBe(false);
    expect(reply.chats.find((chat) => chat.chat_id === recent)).toMatchObject({
      status: 'archived',
      access: 'write',
      lifetime: 'caller',
      account: 'fixture',
      open_ask: null,
      owner_took_over: false,
    });
    const childToken = await tokenOf(first);
    const own = peerChatsResponseSchema.parse(await (await get('/chats', childToken)).json());
    expect(own.chats.map((chat) => chat.chat_id)).toEqual([grandchild]);
  });

  it('breaks a tie in creation time by chat id, newest id first', async () => {
    const at = new Date('2026-12-22T11:00:00.000Z');
    const { w, get, tokenOf } = rig({ now: () => at.getTime() + 1000 });
    const ids = [w.chat(w.root, at), w.chat(w.root, at), w.chat(w.root, at)];
    const reply = peerChatsResponseSchema.parse(
      await (await get('/chats', await tokenOf(w.root))).json(),
    );
    expect(reply.chats.map((chat) => chat.chat_id)).toEqual([...ids].sort().reverse());
  });

  it('answers 409 peer_control_off for the list when the owner turned peers off', async () => {
    const { w, get, tokenOf } = rig({
      profiles: {
        getSettings: (id) => ({ ...world!.profiles.getSettings(id), peerControl: false }),
      },
    });
    const token = await tokenOf(w.root);
    const response = await get('/peers', token);
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('peer_control_off');
  });
});

describe("the caller's profile", () => {
  /** A second profile with an account of the fixture's agent. */
  function otherProfile(w: PeerGrantWorld) {
    const profile = w.profiles.create({ name: 'other', branch_prefix: '' });
    const account = w.accounts.create({
      profile_id: profile.id,
      agent_type: 'runtime-test',
      label: 'elsewhere',
      config_dir: join(w.home, 'elsewhere'),
      skip_permissions_default: false,
    });
    return { profile, account };
  }

  it('answers the fixed 401 when the runtime binding now sits in another profile', async () => {
    const { w, get } = rig();
    const other = otherProfile(w);
    const runtime = w.launch(w.root);
    const route = await w.attach(runtime);
    expect((await get('/whoami', route!.token)).status).toBe(200);
    w.db
      .prepare('UPDATE runtime_bindings SET profile_id = ? WHERE runtime_id = ?')
      .run(other.profile.id, runtime);
    const moved = await get('/whoami', route!.token);
    expect(moved.status).toBe(401);
    expect(moved.headers.get(PEER_REPLY_HEADER)).toBeNull();
    expect(await moved.json()).toEqual({
      error: { code: 'not_set_up', message: PEER_ROUTE_ERRORS.not_set_up.message },
    });
  });

  it('names no account of another profile in whoami or chats', async () => {
    const { w, get, tokenOf } = rig();
    const other = otherProfile(w);
    const kid = w.chat(w.root);
    const token = await tokenOf(kid);
    w.db.prepare('UPDATE sessions SET account_id = ? WHERE id = ?').run(other.account.id, kid);
    const who = peerWhoamiResponseSchema.parse(await (await get('/whoami', token)).json());
    expect(who).toMatchObject({ chat_id: kid, account: null, account_id: null });
    const chats = peerChatsResponseSchema.parse(
      await (await get('/chats', await tokenOf(w.root))).json(),
    );
    expect(chats.chats.map((chat) => [chat.chat_id, chat.account, chat.account_id])).toEqual([
      [kid, null, null],
    ]);
  });

  it('never lists a link row of another profile, even one naming the caller', async () => {
    const { w, get, tokenOf } = rig();
    const other = otherProfile(w);
    const mine = w.chat(w.root);
    const stray = w.chat();
    // The store refuses this row, so it is written by hand as a damaged row would be.
    w.db
      .prepare(
        `INSERT INTO peer_links (session_id, profile_id, caller_session_id, root_session_id,
        depth, kind, pattern, access, lifetime, created_at)
        VALUES (?, ?, ?, ?, 1, 'child', 'delegate', 'read', 'caller', ?)`,
      )
      .run(stray, other.profile.id, w.root, w.root, new Date().toISOString());
    const chats = peerChatsResponseSchema.parse(
      await (await get('/chats', await tokenOf(w.root))).json(),
    );
    expect(chats.chats.map((chat) => chat.chat_id)).toEqual([mine]);
  });
});

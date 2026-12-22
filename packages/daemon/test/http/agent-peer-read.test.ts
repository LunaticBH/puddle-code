import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { peerChatsResponseSchema, peerWhoamiResponseSchema } from '@puddle/shared';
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
    const { w, get, tokenOf } = rig();
    // Rows keep their creation time, so the chats are made a few milliseconds apart.
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    const first = w.chat(w.root);
    await tick();
    const old = w.chat(w.root);
    await tick();
    const recent = w.chat(w.root);
    await tick();
    const second = w.chat(w.root);
    const grandchild = w.chat(first);
    w.sessions.setStatus(old, 'archived');
    w.db
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), old);
    w.sessions.setStatus(recent, 'archived');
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

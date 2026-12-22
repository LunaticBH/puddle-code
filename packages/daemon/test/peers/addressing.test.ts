import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PEER_REPLY_HEADER,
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
import { peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * Addressing a tree (peer agents X12, roadmap 3.3 and 3.11). A caller reaches
 * only its own children. Its sibling's child, its grandchild, the owner's own
 * chat, a chat in another project or profile and an unknown id all get the
 * same 404 `unknown_chat`, byte for byte, so nothing tells a model that the
 * chat exists. Start answers another profile's account as a missing one. No
 * refusal writes a session event, a session row or a turn row.
 */
const PORT = 40_517;
let world: PeerGrantWorld | null = null;
afterEach(async () => {
  await world?.dispose();
  world = null;
});

interface RigOptions {
  /** The start's agent: absent, every account answers as unavailable. */
  adapter?: AgentAdapter;
  now?: () => number;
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

  /** A chat with no caller in its own project of another profile. */
  const foreignProfile = () => {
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
  };

  /** A chat with no caller in another project of the same profile. */
  const otherProject = () => {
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
  };
  return { w, call, tokenOf, written, foreignProfile, otherProject, create };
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

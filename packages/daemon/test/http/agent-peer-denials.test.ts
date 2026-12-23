import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppDeps } from '../../src/http/app.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * Where a peer token and the peer routes do not reach (peer agents X11,
 * roadmap 3.11 and the same-user ceiling of 2.7). The composed daemon app
 * answers here. `/agent-peer` takes a peer grant's token and nothing else: a
 * remote or local lease, an `/agent-signal` nonce and a path under `/api` are
 * all refused. A peer token, for its part, is only a stranger's credential to
 * the owner's routes: it gets the ordinary 401 on the prompt answer and the
 * agent settings routes, and `/agent-signal` refuses it as any unknown nonce.
 */

const PORT = 40_513;
const HOST = `127.0.0.1:${PORT}`;
const NONCE = 'n'.repeat(32);

let world: PeerGrantWorld | null = null;
afterEach(async () => {
  await world?.dispose();
  world = null;
});

async function daemon() {
  const w = peerGrantWorld(PORT);
  world = w;
  const service = {
    signalAgentStatus: vi.fn((nonce: string) => nonce === NONCE),
    signalAgentTurn: vi.fn(() => false),
    signalAgentLifecycle: vi.fn(async () => false),
  };
  const authority = new LeaseRegistry();
  // Route factories only read the dependencies inside their handlers, and this
  // test reaches no handler but the signal and peer routes.
  const api = {
    service,
    paths: {},
    agentPeer: {
      grants: w.grants,
      runtimes: w.runtimes,
      reads: {
        sessions: w.sessions,
        accounts: w.accounts,
        profiles: w.profiles,
        links: w.links,
        adapters: { has: () => false, get: () => ({ id: 'none', displayName: 'None' }) },
      },
    },
  } as unknown as NonNullable<AppDeps['api']>;
  const app = buildApp({ version: 'test', authority, api });
  const runtime = w.launch(w.root);
  const route = await w.attach(runtime);
  const request = (path: string, init: { method?: string; token?: string; body?: unknown } = {}) =>
    app.request(path, {
      method: init.method ?? 'GET',
      headers: {
        host: HOST,
        'puddle-peer-helper': '1',
        ...(init.token !== undefined ? { authorization: `Bearer ${init.token}` } : {}),
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  return { w, app, authority, service, token: route!.token, request };
}

describe('the agent peer routes in the daemon app', () => {
  it('answers the probe with a peer token', async () => {
    const { request, token } = await daemon();
    const probe = await request('/agent-peer', { token });
    expect(probe.status).toBe(200);
    expect(await probe.json()).toEqual({ helpers: [1, 2, 3, 4, 5] });
  });

  it('refuses a remote lease, a local lease and an /agent-signal nonce with the fixed 401', async () => {
    const { request, authority, w } = await daemon();
    const remote = authority.create(w.profile.id).token;
    const local = authority.create().token;
    const bodies = new Set<string>();
    for (const credential of [remote, local, NONCE]) {
      for (const path of ['/agent-peer', '/agent-peer/whoami', '/agent-peer/chats']) {
        const response = await request(path, { token: credential });
        expect(response.status, path).toBe(401);
        bodies.add(await response.text());
      }
    }
    expect(bodies.size).toBe(1);
    expect(JSON.parse([...bodies][0]!).error.code).toBe('not_set_up');
  });

  it('serves nothing of it under /api', async () => {
    const { request, token, authority } = await daemon();
    for (const path of ['/api/agent-peer', '/api/agent-peer/whoami']) {
      const peer = await request(path, { token });
      expect(peer.status, path).toBe(401);
      expect((await peer.json()).error.code).toBe('upstream_expired');
      // With a real local lease the path is simply not there.
      const lease = await request(path, { token: authority.create().token });
      expect(lease.status, path).toBe(404);
    }
  });

  it("gives a peer token the ordinary 401 on the owner's prompt answer and agent settings routes", async () => {
    const { request, token, w } = await daemon();
    const stranger = `pp_${'0'.repeat(64)}`;
    for (const [method, path, body] of [
      ['POST', `/api/sessions/${w.root}/prompt/answer`, { choice: 'allow' }],
      ['PATCH', `/api/sessions/${w.root}/agent-settings`, { model: null }],
      ['GET', `/api/sessions/${w.root}/agent-settings`, undefined],
    ] as const) {
      const peer = await request(path, { method, token, body });
      const unknown = await request(path, { method, token: stranger, body });
      expect(peer.status, `${method} ${path}`).toBe(401);
      expect(await peer.text()).toEqual(await unknown.text());
    }
  });

  it('refuses a peer token used as an /agent-signal nonce as any unknown nonce', async () => {
    const { request, token, service } = await daemon();
    const stranger = `pp_${'0'.repeat(64)}`;
    const peer = await request('/agent-signal', {
      method: 'POST',
      body: { nonce: token, state: 'running' },
    });
    const unknown = await request('/agent-signal', {
      method: 'POST',
      body: { nonce: stranger, state: 'running' },
    });
    expect(peer.status).toBeGreaterThanOrEqual(400);
    expect(peer.status).toBe(unknown.status);
    expect(await peer.text()).toEqual(await unknown.text());
    // The bearer form is not a nonce either.
    const bearer = await request('/agent-signal', {
      method: 'POST',
      token,
      body: { nonce: stranger, state: 'running' },
    });
    expect(bearer.status).toBe(unknown.status);
    expect(service.signalAgentStatus.mock.calls.every(([nonce]) => nonce !== NONCE)).toBe(true);
  });
});

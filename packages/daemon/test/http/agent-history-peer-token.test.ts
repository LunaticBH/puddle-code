import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_HISTORY_REPLY_HEADER, PEER_REPLY_HEADER } from '@puddle/shared';
import { buildApp, type AppDeps } from '../../src/http/app.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { grantWorld, type GrantWorld } from '../helpers/history-grants.js';
import { peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * The two agent grants have separate audiences (peer agents X11, roadmap
 * 3.11): a peer token gets the history routes' fixed 401 and a history token
 * gets the peer routes' fixed 401, each without the other's reply key. Both
 * stores listen on the same daemon port, as they do in production.
 */

const PORT = 40_514;
const HOST = `127.0.0.1:${PORT}`;

let peers: PeerGrantWorld | null = null;
let history: GrantWorld | null = null;
afterEach(async () => {
  await peers?.dispose();
  await history?.dispose();
  peers = null;
  history = null;
});

async function daemon() {
  const p = peerGrantWorld(PORT);
  peers = p;
  const h = grantWorld(PORT);
  history = h;
  const searched = vi.fn();
  const api = {
    service: {},
    paths: {},
    historyGrants: h.grants,
    historySearch: {
      agentAdmit: () => ({ release: () => undefined }),
      agentSearch: (...args: unknown[]) => {
        searched(...args);
        return Promise.resolve({
          v: 1,
          conversations: [],
          coverage: { known: 0, searched: 0, building: false },
          incomplete: false,
          trimmed: false,
        });
      },
      agentContext: () => Promise.reject(new Error('not used')),
    },
    agentPeer: {
      grants: p.grants,
      runtimes: p.runtimes,
      reads: {
        sessions: p.sessions,
        accounts: p.accounts,
        profiles: p.profiles,
        links: p.links,
        adapters: { has: () => false, get: () => ({ id: 'none', displayName: 'None' }) },
      },
    },
  } as unknown as NonNullable<AppDeps['api']>;
  const app = buildApp({ version: 'test', authority: new LeaseRegistry(), api });
  const peerRoute = await p.attach(p.launch(p.root));
  const historyRuntime = await h.runtime(p.profile.id);
  const get = (path: string, token: string) =>
    app.request(path, {
      headers: { host: HOST, authorization: `Bearer ${token}`, 'puddle-peer-helper': '1' },
    });
  return { get, searched, peer: peerRoute!, history: historyRuntime };
}

describe('peer and history tokens', () => {
  it('gives a peer token the history 401 and a history token the peer 401', async () => {
    const { get, searched, peer, history: past } = await daemon();
    // Each token works on its own routes.
    expect((await get('/agent-history/search?q=ab', past.token)).status).toBe(200);
    expect((await get('/agent-peer/whoami', peer.token)).status).toBe(200);
    expect(searched).toHaveBeenCalledTimes(1);

    const crossHistory = await get('/agent-history/search?q=ab', peer.token);
    expect(crossHistory.status).toBe(401);
    expect(crossHistory.headers.get(AGENT_HISTORY_REPLY_HEADER)).toBeNull();
    expect(crossHistory.headers.get(PEER_REPLY_HEADER)).toBeNull();
    expect((await crossHistory.json()).error.code).toBe('history_grant_refused');
    const strangerHistory = await get('/agent-history/search?q=ab', `ph_${'0'.repeat(64)}`);
    expect(await (await get('/agent-history/search?q=ab', peer.token)).text()).toEqual(
      await strangerHistory.text(),
    );
    expect(searched).toHaveBeenCalledTimes(1);

    for (const path of ['/agent-peer', '/agent-peer/whoami', '/agent-peer/peers']) {
      const crossPeer = await get(path, past.token);
      expect(crossPeer.status, path).toBe(401);
      expect(crossPeer.headers.get(PEER_REPLY_HEADER)).toBeNull();
      expect(crossPeer.headers.get(AGENT_HISTORY_REPLY_HEADER)).toBeNull();
      expect((await crossPeer.json()).error.code).toBe('not_set_up');
    }
    // The reply keys are not credentials either.
    expect((await get('/agent-peer/whoami', peer.reply)).status).toBe(401);
    expect((await get('/agent-history/search?q=ab', past.reply)).status).toBe(401);
  });
});

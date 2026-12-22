import { afterEach, expect, it } from 'vitest';
import { sessionPeersResponseSchema } from '@puddle/shared';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { buildApp, type AppDeps } from '../../src/http/app.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

/**
 * The owner's list of the chats a chat started (`GET /api/sessions/:id/peers`,
 * X12) names each child's open ask (X13), as the caller's `chats` does. The
 * composed daemon app answers here, so the wiring in `buildApp` is what runs.
 */
const PORT = 40_535;
let world: PeerAskWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});

it('shows the open ask of a child in the owner peer list', async () => {
  const x = peerAskWorld(PORT);
  world = x;
  const me = x.chat(x.root);
  const kid = x.child(me);
  const token = await x.tokenOf(me);
  const posted = await x.call('POST', `/chats/${kid.id}/asks`, token, {
    request_id: 'owner-list-ask',
    prompt: 'Look at it.',
  });
  expect(posted.status).toBe(202);
  const askId = ((await posted.json()) as { ask_id: string }).ask_id;
  await x.settle();

  const authority = new LeaseRegistry();
  const reads = {
    sessions: x.sessions,
    accounts: x.accounts,
    profiles: x.profiles,
    links: x.links,
    adapters: { has: () => true, get: () => ({ id: 'runtime-test', displayName: 'Runtime test' }) },
    asks: x.asks,
  };
  // Route factories only read the dependencies inside their handlers, and this
  // test reaches only the owner peer list.
  const api = {
    service: {},
    paths: {},
    sessions: x.sessions,
    accounts: x.accounts,
    projects: new ProjectStore(x.db),
    agentPeer: {
      grants: x.grants,
      runtimes: x.runtimes,
      reads,
      chats: { ...reads, starts: { start: () => Promise.reject(new Error('no')) } },
      asks: { asks: x.asks },
    },
  } as unknown as NonNullable<AppDeps['api']>;
  const app = buildApp({ version: 'test', authority, api });
  const list = async () => {
    const response = await app.request(`/api/sessions/${me}/peers`, {
      headers: { host: 'localhost:7434', authorization: `Bearer ${authority.create().token}` },
    });
    expect(response.status).toBe(200);
    return sessionPeersResponseSchema.parse(await response.json());
  };
  try {
    expect((await list()).chats).toEqual([
      expect.objectContaining({ chat_id: kid.id, open_ask: askId }),
    ]);
    kid.result(kid.requests.find((request) => request.t === 'start-turn')!.turn!, {
      status: 'completed',
      reply: 'Seen.',
    });
    await x.settle();
    expect((await list()).chats).toEqual([
      expect.objectContaining({ chat_id: kid.id, open_ask: null }),
    ]);
  } finally {
    authority.dispose();
  }
});

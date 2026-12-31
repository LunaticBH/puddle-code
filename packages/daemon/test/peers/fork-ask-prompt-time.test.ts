import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

/**
 * A peer turn is a prompt the child chat receives, so it counts for the child's
 * prompt time (upstream 054), as a typed prompt does. The ask service says so
 * once the prompt has left, through `onSent`, which the daemon points at
 * `SessionService.recordPrompt`.
 */
const PORT = 40_597;
let world: PeerAskWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});

it('tells the daemon once when a peer turn has left for the child', async () => {
  const x = peerAskWorld(PORT);
  world = x;
  const me = x.chat(x.root);
  const kid = x.child(me);
  const sent = vi.fn();
  x.asks.onSent = sent;
  const token = await x.tokenOf(me);
  const accepted = await x.call('POST', `/chats/${kid.id}/asks`, token, {
    request_id: randomUUID().replace(/-/g, '').slice(0, 24),
    prompt: 'Review the plan.',
  });
  expect(accepted.status).toBe(202);
  await x.settle();
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent).toHaveBeenCalledWith(kid.id);
});

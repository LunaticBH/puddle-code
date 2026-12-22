/**
 * The longest peer wait for a chat's provider (roadmap 3.6 and D7): 50 seconds
 * for every provider until XF8 records that CLI's shell tool time limit. An
 * adapter may lower it with `peerWaitCapSeconds`. The live guide prints it
 * (X27), and the wait route will hold to it (X13).
 */
import type { AgentAdapter } from '../agents/adapter.js';

export const PEER_WAIT_CAP_SECONDS = 50;

/** The cap for an adapter, or the default when it names none or an unusable one. */
export function peerWaitCap(adapter: Pick<AgentAdapter, 'peerWaitCapSeconds'> | null): number {
  const own = adapter?.peerWaitCapSeconds;
  return typeof own === 'number' &&
    Number.isInteger(own) &&
    own >= 1 &&
    own <= PEER_WAIT_CAP_SECONDS
    ? own
    : PEER_WAIT_CAP_SECONDS;
}

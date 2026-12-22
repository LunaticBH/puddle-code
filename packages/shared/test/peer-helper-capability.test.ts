import { describe, expect, it } from 'vitest';
import {
  PEER_HELPER_VERSION,
  PEER_SERVED_HELPERS,
  runtimeAgentCapabilities,
  runtimeAgentCapabilitiesSchema,
} from '../src/index.js';

// Peer agents X9: `peerHelper` in RUNTIME_AGENT_CAPABILITIES.json.
describe('peerHelper', () => {
  it('is written by this build and read back', () => {
    const written = runtimeAgentCapabilities('1.2.3', ['codex']);
    expect(written.peerHelper).toBe(PEER_HELPER_VERSION);
    expect(runtimeAgentCapabilitiesSchema.parse(JSON.parse(JSON.stringify(written)))).toEqual(
      written,
    );
  });

  it('is optional, so a release from before it still reads', () => {
    const { peerHelper: _omitted, ...older } = runtimeAgentCapabilities('1.2.3');
    expect(runtimeAgentCapabilitiesSchema.parse(older).peerHelper).toBeUndefined();
  });

  it('is helper 3 (X39), and the daemon still serves helpers 1 and 2', () => {
    // Helper 3 prints an action line after a failed ask with a reason. A chat
    // keeps the helper it pinned until it restarts, so 1 and 2 stay served.
    expect(PEER_HELPER_VERSION).toBe(3);
    expect(runtimeAgentCapabilities('1.2.3').peerHelper).toBe(3);
    expect(PEER_SERVED_HELPERS).toEqual([1, 2, 3]);
  });

  it('accepts a later helper number and refuses anything but a positive integer', () => {
    const base = runtimeAgentCapabilities('1.2.3');
    expect(runtimeAgentCapabilitiesSchema.parse({ ...base, peerHelper: 7 }).peerHelper).toBe(7);
    for (const peerHelper of [0, -1, 1.5, '1', null])
      expect(runtimeAgentCapabilitiesSchema.safeParse({ ...base, peerHelper }).success).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { FORK_FLOORS } from '../../src/fork/floors.js';
import {
  daemonVersionResponse,
  FORK_PROTOCOL_VERSION,
  peerProtocol,
  readPeerVersion,
  SELF_PROTOCOL,
  supportsForkFeature,
  type PeerProtocol,
} from '../../src/fork/protocol.js';
import * as shared from '../../src/index.js';
import { PROTOCOL_VERSION, supportsApplicationFeature } from '../../src/protocol.js';
import type { VersionResponse } from '../../src/api/connection/version.js';

// The fork protocol counter (docs/roadmap/fork-protocol-counter.md 5.1, D6 and D13).
const peer = (major: number, minor: number, fork: number): PeerProtocol => ({ major, minor, fork });

describe('the fork feature comparator', () => {
  it('counts fork features from 121, the introduction', () => {
    expect(FORK_PROTOCOL_VERSION).toBe(121);
    expect(SELF_PROTOCOL).toEqual({ ...PROTOCOL_VERSION, fork: FORK_PROTOCOL_VERSION });
  });

  it('grants a floor at or below the peer counter and refuses one above', () => {
    expect(supportsForkFeature(peer(28, 46, 121), { fork: 121 })).toBe(true);
    expect(supportsForkFeature(peer(28, 46, 121), { fork: 67 })).toBe(true);
    expect(supportsForkFeature(peer(28, 46, 66), { fork: 67 })).toBe(false);
    expect(supportsForkFeature(peer(28, 46, 0), { fork: 47 })).toBe(false);
  });

  it('needs the same application major as the client', () => {
    expect(supportsForkFeature(peer(29, 0, 200), { fork: 67 })).toBe(false);
    expect(supportsForkFeature(peer(27, 90, 200), { fork: 67 })).toBe(false);
    expect(supportsForkFeature(peer(29, 0, 200), { fork: 67 }, peer(29, 0, 200))).toBe(true);
  });

  it('refuses a missing peer', () => {
    expect(supportsForkFeature(undefined, { fork: 47 })).toBe(false);
    expect(supportsForkFeature(null, { fork: 47 })).toBe(false);
  });

  it('ignores the official minor', () => {
    expect(supportsForkFeature(peer(28, 0, 72), { fork: 72 })).toBe(true);
    expect(supportsForkFeature(peer(28, 200, 71), { fork: 72 })).toBe(false);
  });

  it('holds every entry of the mapping table in this build', () => {
    for (const { fork } of FORK_FLOORS)
      expect(supportsForkFeature(SELF_PROTOCOL, { fork }), `fork ${fork}`).toBe(true);
  });
});

describe('official gates on a normalised peer', () => {
  it('refuses an official floor above the normalised minor', () => {
    const preMerge = peerProtocol('0.5.29', { major: 28, minor: 109 });
    expect(supportsApplicationFeature(preMerge, { major: 28, minor: 37 })).toBe(false);
    expect(supportsApplicationFeature(preMerge, { major: 28, minor: 36 })).toBe(true);
    const merged = peerProtocol('0.6.4', { major: 28, minor: 120 });
    expect(supportsApplicationFeature(merged, { major: 28, minor: 46 })).toBe(true);
    expect(supportsApplicationFeature(merged, { major: 28, minor: 47 })).toBe(false);
  });
});

describe('the fail-safe of official gates (D13)', () => {
  it('refuses an official floor at 28.37 or above for a peer nobody normalised', () => {
    expect(supportsApplicationFeature({ major: 28, minor: 120 }, { major: 28, minor: 37 })).toBe(
      false,
    );
    expect(supportsApplicationFeature({ major: 28, minor: 46 }, { major: 28, minor: 46 })).toBe(
      false,
    );
    expect(supportsApplicationFeature({ ...PROTOCOL_VERSION }, { major: 28, minor: 37 })).toBe(
      false,
    );
  });

  it('accepts an official floor at 28.36 or below for a raw peer', () => {
    expect(supportsApplicationFeature({ major: 28, minor: 109 }, { major: 28, minor: 36 })).toBe(
      true,
    );
    expect(supportsApplicationFeature({ major: 28, minor: 46 }, { major: 25, minor: 7 })).toBe(
      true,
    );
  });

  it('accepts an official floor for a normalised peer that holds it', () => {
    expect(supportsApplicationFeature(SELF_PROTOCOL, { major: 28, minor: 46 })).toBe(true);
    const official = readPeerVersion({ version: '0.6.4', protocol: { major: 28, minor: 46 } });
    expect(supportsApplicationFeature(official.protocol, { major: 28, minor: 46 })).toBe(true);
    expect(supportsApplicationFeature(official.protocol, { major: 28, minor: 47 })).toBe(false);
  });

  it('reads a merged 28.119 peer as holding official 36 only', () => {
    const merged = readPeerVersion({ version: '0.6.2', protocol: { major: 28, minor: 119 } });
    expect(supportsApplicationFeature(merged.protocol, { major: 28, minor: 37 })).toBe(false);
    expect(supportsApplicationFeature(merged.protocol, { major: 28, minor: 36 })).toBe(true);
  });
});

describe('reading a peer version', () => {
  const raw: VersionResponse = {
    version: '0.5.29',
    remote_notifications: true,
    protocol: { major: 28, minor: 109 },
  };

  it('replaces the protocol with its normalised reading and keeps every other field', () => {
    expect(readPeerVersion(raw)).toEqual({
      version: '0.5.29',
      remote_notifications: true,
      protocol: { major: 28, minor: 36, fork: 109 },
    });
  });

  it('is idempotent', () => {
    const responses = [
      raw,
      { version: '0.6.4', protocol: { major: 28, minor: 120 } },
      { version: '0.6.2', protocol: { major: 28, minor: 119 } },
      { version: '0.6.9', protocol: { major: 28, minor: 50 } },
      { version: '0.6.1000', protocol: { major: 28, minor: 46, fork: 121 } },
      { version: '0.4.9', protocol: { major: 26, minor: 3 } },
    ];
    for (const response of responses) {
      const once = readPeerVersion(response);
      expect(readPeerVersion(once), response.version).toEqual(once);
      expect(readPeerVersion(readPeerVersion(once)), response.version).toEqual(once);
    }
  });

  it('does not change the response it was given', () => {
    const copy = structuredClone(raw);
    readPeerVersion(raw);
    expect(raw).toEqual(copy);
  });

  it('drops unknown keys of the reported protocol', () => {
    const extra = { version: '0.6.9', protocol: { major: 28, minor: 50, patch: 3 } };
    expect(readPeerVersion(extra).protocol).toEqual({ major: 28, minor: 50, fork: 0 });
  });
});

describe('the daemon version response', () => {
  it('reports this build with both counters', () => {
    expect(daemonVersionResponse('1.2.3')).toEqual({
      version: '1.2.3',
      protocol: { ...PROTOCOL_VERSION, fork: FORK_PROTOCOL_VERSION },
    });
  });

  it('reads back as itself', () => {
    const response = daemonVersionResponse('1.2.3');
    expect(readPeerVersion(response)).toEqual(response);
  });
});

describe('the package entry', () => {
  it('exports the fork counter modules', () => {
    expect(shared.FORK_PROTOCOL_VERSION).toBe(121);
    expect(shared.supportsForkFeature).toBe(supportsForkFeature);
    expect(shared.readPeerVersion).toBe(readPeerVersion);
    expect(shared.legacyPeerProtocol).toBeTypeOf('function');
    expect(shared.FORK_FLOORS).toBe(FORK_FLOORS);
  });
});

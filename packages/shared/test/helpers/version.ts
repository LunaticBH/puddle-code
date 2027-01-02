import {
  SELF_PROTOCOL,
  daemonVersionResponse,
  type PeerProtocol,
} from '../../src/fork/protocol.js';
import { hostReleaseCapabilities } from '../../src/installation/capabilities.js';

/**
 * A daemon's version response for a test, as a fork daemon reports it
 * (docs/roadmap/fork-protocol-counter.md 5.2). Both counters are explicit, so the response
 * reads back as itself and an older daemon is older for the right reason: `fork` for fork
 * features, `official` for official ones. Each defaults to this build's own counter, and
 * `major` to this build's application major.
 */
export interface VersionFixture {
  fork?: number;
  official?: number;
  major?: number;
  version?: string;
}

export function versionFixture({ fork, official, major, version = '0.0.0' }: VersionFixture = {}): {
  version: string;
  protocol: PeerProtocol;
} {
  const response = daemonVersionResponse(version);
  return {
    ...response,
    protocol: {
      ...response.protocol,
      ...(major === undefined ? {} : { major }),
      ...(official === undefined ? {} : { minor: official }),
      ...(fork === undefined ? {} : { fork }),
    },
  };
}

/** The protocol of a daemon at fork counter `fork`, official minor as this build's. */
export function forkPeer(fork: number, official?: number): PeerProtocol {
  return versionFixture({ fork, ...(official === undefined ? {} : { official }) }).protocol;
}

/** Seeds the `['version']` query with what the shared fetcher would store for the fixture. */
export function seedVersion(
  client: { setQueryData(key: readonly unknown[], data: unknown): unknown },
  fixture: VersionFixture = {},
): void {
  client.setQueryData(['version'], versionFixture(fixture));
}

/** The fixture options that reproduce a normalised peer exactly. */
export function peerFixture(peer: PeerProtocol): VersionFixture {
  return { major: peer.major, official: peer.minor, fork: peer.fork };
}

/**
 * A host release's metadata as an offline gate reads it: `HOST_CAPABILITIES.json` and, unless
 * `fork` is null, the `FORK_CAPABILITIES.json` beside it stating that fork counter. The
 * defaults are this build's. A pre-merge release has no fork file and its old number as
 * `application`, and an official one no fork file and its official minor.
 */
export interface ReleaseFixture {
  version?: string;
  application?: { major: number; minor: number };
  fork?: number | null;
}

export function releaseFiles({
  version = '0.4.37',
  application = { major: SELF_PROTOCOL.major, minor: SELF_PROTOCOL.minor },
  fork = SELF_PROTOCOL.fork,
}: ReleaseFixture = {}): Record<
  'HOST_CAPABILITIES.json' | 'FORK_CAPABILITIES.json',
  string | null
> {
  return {
    'HOST_CAPABILITIES.json': JSON.stringify({ ...hostReleaseCapabilities(version), application }),
    'FORK_CAPABILITIES.json':
      fork === null
        ? null
        : JSON.stringify({
            format: 1,
            version,
            database: { upstream: 1, fork: 1 },
            protocol: { fork },
          }),
  };
}

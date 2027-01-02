import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PROJECT_MEMORY_FEATURE, SELF_PROTOCOL, type PeerProtocol } from '@puddle/shared';
import { forkPeer, peerFixture, seedVersion } from '../../../shared/test/helpers/version';

// A remote transport for the hook's case below, switched per call.
const transport = vi.hoisted(() => ({ remote: false }));
vi.mock('../../src/lib/transport/browser-transport', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  browserTransport: () => (transport.remote ? {} : null),
}));

const { memoryOffered, useProjectMemoryOffered } =
  await import('../../src/features/project-memory/availability');

const at = forkPeer(PROJECT_MEMORY_FEATURE.fork);
const below = forkPeer(PROJECT_MEMORY_FEATURE.fork - 1);
const above = forkPeer(PROJECT_MEMORY_FEATURE.fork + 1);
const nextMajor = { ...at, major: SELF_PROTOCOL.major + 1, minor: 0 };

describe('memoryOffered', () => {
  it('is false without a version, below the feature, on another major and remotely', () => {
    expect(memoryOffered(undefined, false)).toBe(false);
    expect(memoryOffered(null, false)).toBe(false);
    expect(memoryOffered(below, false)).toBe(false);
    expect(memoryOffered(nextMajor, false)).toBe(false);
    expect(memoryOffered(at, true)).toBe(false);
  });

  it('is true at the feature and above it on a local or SSH transport', () => {
    expect(memoryOffered(at, false)).toBe(true);
    expect(memoryOffered(above, false)).toBe(true);
  });
});

describe('useProjectMemoryOffered', () => {
  /** The hook's answer for a host at `protocol`, rendered once with no effects. */
  function offeredAt(protocol: PeerProtocol | null, remote = false): boolean {
    transport.remote = remote;
    const client = new QueryClient();
    if (protocol) seedVersion(client, peerFixture(protocol));
    let seen: boolean | undefined;
    const Probe = () => {
      seen = useProjectMemoryOffered();
      return null;
    };
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
    transport.remote = false;
    client.clear();
    return seen!;
  }

  it('offers nothing before the version is read, on an older host or remotely', () => {
    expect(offeredAt(null)).toBe(false);
    expect(offeredAt(below)).toBe(false);
    expect(offeredAt(at, true)).toBe(false);
  });

  it('offers the view on a host with the feature', () => {
    expect(offeredAt(at)).toBe(true);
  });
});

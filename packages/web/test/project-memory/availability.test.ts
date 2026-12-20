import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { PROJECT_MEMORY_FEATURE } from '@puddle/shared';

// A remote transport for the hook's case below, switched per call.
const transport = vi.hoisted(() => ({ remote: false }));
vi.mock('../../src/lib/transport/browser-transport', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  browserTransport: () => (transport.remote ? {} : null),
}));

const { memoryOffered, useProjectMemoryOffered } =
  await import('../../src/features/project-memory/availability');

const at = PROJECT_MEMORY_FEATURE;

describe('memoryOffered', () => {
  it('is false without a version, below the feature, on another major and remotely', () => {
    expect(memoryOffered(undefined, false)).toBe(false);
    expect(memoryOffered(null, false)).toBe(false);
    expect(memoryOffered({ major: at.major, minor: at.minor - 1 }, false)).toBe(false);
    expect(memoryOffered({ major: at.major + 1, minor: at.minor }, false)).toBe(false);
    expect(memoryOffered(at, true)).toBe(false);
  });

  it('is true at the feature and above it on a local or SSH transport', () => {
    expect(memoryOffered(at, false)).toBe(true);
    expect(memoryOffered({ major: at.major, minor: at.minor + 1 }, false)).toBe(true);
  });
});

describe('useProjectMemoryOffered', () => {
  /** The hook's answer for a host at `protocol`, rendered once with no effects. */
  function offeredAt(protocol: { major: number; minor: number } | null, remote = false): boolean {
    transport.remote = remote;
    const client = new QueryClient();
    if (protocol) client.setQueryData(['version'], { version: '0.0.0', protocol });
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
    expect(offeredAt({ major: at.major, minor: at.minor - 1 })).toBe(false);
    expect(offeredAt(at, true)).toBe(false);
  });

  it('offers the view on a host with the feature', () => {
    expect(offeredAt(at)).toBe(true);
  });
});

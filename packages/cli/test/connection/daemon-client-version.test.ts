import { afterEach, expect, it, vi } from 'vitest';
import { DaemonClient } from '../../src/lib/connection/daemon-client.js';
import type { ConnectionAuthority } from '../../src/lib/auth/connection-authority.js';

/**
 * `DaemonClient.version()` feeds puddlang and huddle clients, so it returns the daemon's
 * protocol as two counters (docs/roadmap/fork-protocol-counter.md 5.1). No socket is opened.
 */
afterEach(() => vi.unstubAllGlobals());

async function versionOf(body: object) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
  const authority = { credential: () => 'test-credential' } as unknown as ConnectionAuthority;
  return new DaemonClient(1, authority).version();
}

it('keeps an explicit fork counter', async () => {
  expect(
    await versionOf({ version: '0.6.1000', protocol: { major: 28, minor: 46, fork: 121 } }),
  ).toEqual({ version: '0.6.1000', protocol: { major: 28, minor: 46, fork: 121 } });
});

it('reads an older daemon by its release version', async () => {
  // A pre-merge fork build held none of upstream's 37 to 46 under its old number.
  expect(
    (await versionOf({ version: '0.5.29', protocol: { major: 28, minor: 109 } })).protocol,
  ).toEqual({ major: 28, minor: 36, fork: 109 });
  expect(
    (await versionOf({ version: '0.6.4', protocol: { major: 28, minor: 46 } })).protocol,
  ).toEqual({ major: 28, minor: 46, fork: 0 });
});

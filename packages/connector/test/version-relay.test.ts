import { afterEach, expect, it, vi } from 'vitest';
import { RemoteUpstream } from '../src/upstream.js';

/**
 * The connector relays its daemon's version response to the remote app
 * (docs/roadmap/fork-protocol-counter.md 5.1 and 5.7). It parses the response with the shared
 * schema and spreads it, so the fork counter reaches the app beside the application number.
 */
const upstreams: RemoteUpstream[] = [];
afterEach(() => {
  for (const upstream of upstreams.splice(0)) upstream.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function relay(version: object) {
  const send = vi.fn().mockResolvedValue(undefined);
  const upstream = new RemoteUpstream(
    '/tmp/unused-version-relay-test',
    { send },
    () => true,
    vi.fn(),
    '0123456789',
  );
  upstreams.push(upstream);
  vi.spyOn(upstream.authority, 'credential').mockReturnValue('test-credential');
  vi.spyOn(upstream.authority, 'resource').mockReturnValue({
    id: 'resource',
    release: vi.fn(),
    valid: () => true,
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(version)));
  await upstream.request({
    t: 'request',
    id: crypto.randomUUID(),
    method: 'GET',
    path: '/api/version',
  });
  return send.mock.calls.at(-1)![0] as { status: number; body: { protocol: object } };
}

it('keeps the fork counter of its daemon', async () => {
  const reply = await relay({ version: '0.6.1000', protocol: { major: 28, minor: 46, fork: 121 } });
  expect(reply.status).toBe(200);
  expect(reply.body.protocol).toEqual({ major: 28, minor: 46, fork: 121 });
});

it('adds no fork counter to a daemon that reports none', async () => {
  const reply = await relay({ version: '0.5.29', protocol: { major: 28, minor: 109 } });
  expect(reply.body.protocol).toEqual({ major: 28, minor: 109 });
});

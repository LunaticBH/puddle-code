import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_CONTINUE_FEATURE,
  supportsApplicationFeature,
  supportsForkFeature,
} from '@puddle/shared';

// The daemon's reply, switched per case. Nothing leaves the process.
const reply = vi.hoisted(() => ({ body: {} as unknown }));
vi.mock('../../../src/lib/transport/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  api: vi.fn(async () => reply.body),
}));

const { fetchDaemonVersion } = await import('../../../src/lib/queries/queries');

afterEach(() => vi.clearAllMocks());

/**
 * The one fetcher of the `['version']` query reads the daemon's protocol as two counters
 * (docs/roadmap/fork-protocol-counter.md 5.1 and 5.7), so every web gate fed by the cache
 * reads a normalised peer.
 */
describe('fetchDaemonVersion', () => {
  const at = async (version: string, protocol: object) => {
    reply.body = { version, protocol };
    return (await fetchDaemonVersion()).protocol;
  };

  it('keeps the counters of this build', async () => {
    expect(await at('0.6.1000', { major: 28, minor: 46, fork: 121 })).toEqual({
      major: 28,
      minor: 46,
      fork: 121,
    });
  });

  it('reads each older daemon by its release version', async () => {
    // Official 0.6.4: official 46, no fork feature.
    const official = await at('0.6.4', { major: 28, minor: 46 });
    expect(official).toEqual({ major: 28, minor: 46, fork: 0 });
    expect(supportsForkFeature(official, HISTORY_CONTINUE_FEATURE)).toBe(false);
    expect(supportsApplicationFeature(official, { major: 28, minor: 46 })).toBe(true);
    // A future official build: official as reported, no fork feature.
    const future = await at('0.6.9', { major: 28, minor: 50 });
    expect(future).toEqual({ major: 28, minor: 50, fork: 0 });
    expect(supportsForkFeature(future, HISTORY_CONTINUE_FEATURE)).toBe(false);
    // A pre-merge fork build: official 36, fork features up to its old number.
    const preMerge = await at('0.5.29', { major: 28, minor: 109 });
    expect(preMerge).toEqual({ major: 28, minor: 36, fork: 109 });
    expect(supportsForkFeature(preMerge, HISTORY_CONTINUE_FEATURE)).toBe(true);
    expect(supportsApplicationFeature(preMerge, { major: 28, minor: 37 })).toBe(false);
    // A merged build that reported minor 120: official 46, no fork feature.
    const merged = await at('0.6.4', { major: 28, minor: 120 });
    expect(merged).toEqual({ major: 28, minor: 46, fork: 0 });
    expect(supportsForkFeature(merged, HISTORY_CONTINUE_FEATURE)).toBe(false);
  });

  it('keeps every other field of the reply', async () => {
    reply.body = {
      version: '0.6.1000',
      protocol: { major: 28, minor: 46, fork: 121 },
      remote_image_uploads: true,
    };
    expect(await fetchDaemonVersion()).toEqual(reply.body);
  });
});

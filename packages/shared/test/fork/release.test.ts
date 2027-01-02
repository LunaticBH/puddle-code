import { describe, expect, it } from 'vitest';
import { releasePeerProtocol } from '../../src/fork/release.js';

/**
 * A host release read as two counters from its metadata, without running it
 * (docs/roadmap/fork-protocol-counter.md 5.1 and 5.7): the offline gates of Windows Shut down
 * and the purge history line read this.
 */
const host = (version: string, minor: number) => ({
  version,
  application: { major: 28, minor },
});
const fork = (version: string, extra: object = {}) =>
  JSON.stringify({
    format: 1,
    version,
    database: { upstream: 56, fork: 20 },
    protocol: { fork: 121 },
    ...extra,
  });

describe('releasePeerProtocol', () => {
  it('reads a release without a fork file by the legacy rule', () => {
    expect(releasePeerProtocol(host('0.5.29', 109), null)).toEqual({
      major: 28,
      minor: 36,
      fork: 109,
    });
    expect(releasePeerProtocol(host('0.6.4', 46), null)).toEqual({ major: 28, minor: 46, fork: 0 });
    expect(releasePeerProtocol(host('0.6.4', 120), null)).toEqual({
      major: 28,
      minor: 46,
      fork: 0,
    });
  });

  it('takes the fork counter a fork file for the same release states', () => {
    expect(releasePeerProtocol(host('0.6.1000', 46), fork('0.6.1000'))).toEqual({
      major: 28,
      minor: 46,
      fork: 121,
    });
  });

  it('accepts an unknown extra key and drops it', () => {
    expect(
      releasePeerProtocol(host('0.6.1000', 46), fork('0.6.1000', { later: { field: true } })),
    ).toEqual({ major: 28, minor: 46, fork: 121 });
  });

  it('reads a fork file without the counter by the legacy rule', () => {
    const without = JSON.stringify({
      format: 1,
      version: '0.6.4',
      database: { upstream: 56, fork: 20 },
    });
    expect(releasePeerProtocol(host('0.6.4', 120), without)).toEqual({
      major: 28,
      minor: 46,
      fork: 0,
    });
  });

  it('reads a fork file for another release, or one it cannot parse, as fork 0', () => {
    for (const text of [
      fork('0.6.999'),
      '{',
      '',
      fork('0.6.1000', { database: { upstream: 56, fork: 20, third: 1 } }),
      fork('0.6.1000', { protocol: { fork: -1 } }),
    ])
      expect(releasePeerProtocol(host('0.6.1000', 46), text), text).toEqual({
        major: 28,
        minor: 46,
        fork: 0,
      });
  });
});

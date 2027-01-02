import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hostReleaseCapabilities } from '../../src/installation/capabilities.js';
import { forkReleaseCapabilitiesSchema } from '../../src/installation/fork-capabilities.js';
import { readInstalledForkCapabilities } from '../../src/node/installation/capabilities.js';

// FORK_CAPABILITIES.json with the optional fork protocol counter
// (docs/roadmap/fork-protocol-counter.md D4). The outer object and `protocol` drop unknown keys,
// so later fields never block an update. `database` stays strict, since an unknown field there
// would mean a third migration track.
const database = { upstream: 52, fork: 15 };
const base = { format: 1, version: '2.0.0', database };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function release(metadata: unknown): string {
  const root = mkdtempSync(join(tmpdir(), 'puddle-fork-capabilities-'));
  dirs.push(root);
  writeFileSync(join(root, 'FORK_CAPABILITIES.json'), JSON.stringify(metadata));
  return root;
}

describe('the FORK_CAPABILITIES.json schema', () => {
  it('reads a release without the fork counter as before', () => {
    expect(forkReleaseCapabilitiesSchema.parse(base)).toEqual(base);
  });

  it('reads the optional fork counter', () => {
    const value = forkReleaseCapabilitiesSchema.parse({ ...base, protocol: { fork: 121 } });
    expect(value).toEqual({ ...base, protocol: { fork: 121 } });
    expect(value.protocol?.fork).toBe(121);
  });

  it('accepts and drops an unknown key outside database', () => {
    expect(forkReleaseCapabilitiesSchema.parse({ ...base, later: { anything: true } })).toEqual(
      base,
    );
  });

  it('accepts and drops an unknown key inside protocol', () => {
    expect(
      forkReleaseCapabilitiesSchema.parse({ ...base, protocol: { fork: 130, runtime: 2 } }),
    ).toEqual({ ...base, protocol: { fork: 130 } });
  });

  it('refuses an unknown key inside database', () => {
    expect(
      forkReleaseCapabilitiesSchema.safeParse({ ...base, database: { ...database, third: 1 } })
        .success,
    ).toBe(false);
  });

  it('refuses a fork counter that is not a non-negative integer', () => {
    for (const fork of [-1, 1.5, '121', null, 2 ** 31])
      expect(
        forkReleaseCapabilitiesSchema.safeParse({ ...base, protocol: { fork } }).success,
        String(fork),
      ).toBe(false);
    expect(forkReleaseCapabilitiesSchema.safeParse({ ...base, protocol: {} }).success).toBe(false);
  });

  it('refuses another format', () => {
    expect(forkReleaseCapabilitiesSchema.safeParse({ ...base, format: 2 }).success).toBe(false);
  });
});

describe('an installed release', () => {
  const host = hostReleaseCapabilities('2.0.0', 67);

  it('returns the fork counter beside the database pair', async () => {
    const root = release({ ...base, protocol: { fork: 121 } });
    expect(await readInstalledForkCapabilities(root, host)).toEqual({
      ...base,
      protocol: { fork: 121 },
    });
  });

  it('reads a release without the counter, and one with a later key', async () => {
    expect(await readInstalledForkCapabilities(release(base), host)).toEqual(base);
    expect(await readInstalledForkCapabilities(release({ ...base, later: 1 }), host)).toEqual(base);
  });

  it('reads no file as no fork metadata', async () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-fork-capabilities-'));
    dirs.push(root);
    expect(await readInstalledForkCapabilities(root, host)).toBeNull();
  });

  it('refuses an unknown key inside database', async () => {
    const root = release({ ...base, database: { ...database, third: 1 } });
    await expect(readInstalledForkCapabilities(root, host)).rejects.toThrow();
  });

  it('refuses metadata of another release', async () => {
    const root = release({ ...base, version: '2.0.1', protocol: { fork: 121 } });
    await expect(readInstalledForkCapabilities(root, host)).rejects.toThrow(
      'Fork capabilities do not match the release',
    );
  });
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hostReleaseCapabilities } from '@puddle/shared';
import { releaseForkCeiling } from '../../src/lib/installation/windows/upgrade-steps.js';

/**
 * The Windows upgrade's database pair from a release tree's FORK_CAPABILITIES.json
 * (docs/roadmap/fork-protocol-counter.md D4). From the fork protocol counter on, the file
 * may carry an optional `protocol` object and later keys, which must not make a merged
 * release read as a pre-merge one. An unknown database field or another release's file is
 * never support. Plain files in a temporary folder, so it runs on every platform.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const database = { upstream: 52, fork: 15 };
const base = { format: 1, version: '2.0.0', database };

function tree(fork: unknown, version = '2.0.0'): string {
  const root = mkdtempSync(join(tmpdir(), 'puddle-release-metadata-'));
  dirs.push(root);
  writeFileSync(
    join(root, 'HOST_CAPABILITIES.json'),
    JSON.stringify(hostReleaseCapabilities(version, 67)),
  );
  if (fork !== undefined) writeFileSync(join(root, 'FORK_CAPABILITIES.json'), JSON.stringify(fork));
  return root;
}

describe('releaseForkCeiling', () => {
  it('reads the pair of a release without the fork counter', () => {
    expect(releaseForkCeiling(tree(base))).toEqual(database);
  });

  it('reads the pair of a release with the fork counter', () => {
    expect(releaseForkCeiling(tree({ ...base, protocol: { fork: 121 } }))).toEqual(database);
  });

  it('reads the pair past an unknown key outside database', () => {
    expect(releaseForkCeiling(tree({ ...base, later: { anything: true } }))).toEqual(database);
    expect(releaseForkCeiling(tree({ ...base, protocol: { fork: 130, runtime: 2 } }))).toEqual(
      database,
    );
  });

  it('reads no pair past an unknown key inside database', () => {
    expect(releaseForkCeiling(tree({ ...base, database: { ...database, third: 1 } }))).toBeNull();
  });

  it('reads no pair from a malformed fork counter', () => {
    expect(releaseForkCeiling(tree({ ...base, protocol: { fork: -1 } }))).toBeNull();
  });

  it('reads no pair from metadata of another release', () => {
    expect(releaseForkCeiling(tree({ ...base, protocol: { fork: 121 } }, '2.0.1'))).toBeNull();
  });

  it('reads no pair from a pre-merge release', () => {
    expect(releaseForkCeiling(tree(undefined))).toBeNull();
  });
});

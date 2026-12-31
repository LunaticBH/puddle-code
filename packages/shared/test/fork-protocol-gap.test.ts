import { describe, expect, it } from 'vitest';
import { supportsApplicationFeature } from '../src/protocol.js';

// The fork's application minors moved from 37..109 to 47..119 (docs/roadmap/upstream-merge.md
// 2.1 and 2.3). A peer from 47 to 118 is a fork build from before the upstream merge, which
// gave 37..46 its own meanings, so it never counts as holding upstream's 37..46. A peer at 119
// is a build of the first merge (upstream 0.6.2), which holds 37 and none of 38..46.
const at = (minor: number) => ({ major: 28, minor });
const client = at(120);
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe('the gap between upstream and fork application minors', () => {
  it('refuses an upstream floor from 37 to 46 to a peer from 47 to 118', () => {
    for (const floor of range(37, 46))
      for (const peer of range(47, 118))
        expect(supportsApplicationFeature(at(peer), at(floor), client), `${peer} ${floor}`).toBe(
          false,
        );
  });

  it('grants 37 and refuses 38 to 46 to a peer of the first merge at 119', () => {
    for (const floor of range(37, 46))
      expect(supportsApplicationFeature(at(119), at(floor), client), `${floor}`).toBe(floor === 37);
  });

  it('grants an upstream floor to a merged peer at 120 or above', () => {
    for (const floor of range(37, 46))
      for (const peer of [120, 121, 150, 999])
        expect(supportsApplicationFeature(at(peer), at(floor), client), `${peer} ${floor}`).toBe(
          true,
        );
  });

  it('compares an upstream floor with an upstream peer as before', () => {
    for (const floor of range(37, 46))
      for (const peer of range(36, 46))
        expect(supportsApplicationFeature(at(peer), at(floor), client), `${peer} ${floor}`).toBe(
          peer >= floor,
        );
  });

  it('compares every fork floor and every older floor as before', () => {
    for (const floor of [...range(0, 36), ...range(47, 120)])
      for (const peer of range(0, 130))
        expect(supportsApplicationFeature(at(peer), at(floor), client), `${peer} ${floor}`).toBe(
          peer >= floor,
        );
  });

  it('leaves other majors alone', () => {
    const next = { major: 29, minor: 0 };
    expect(supportsApplicationFeature({ major: 29, minor: 50 }, at(40), next)).toBe(true);
    expect(
      supportsApplicationFeature(
        { major: 27, minor: 50 },
        { major: 27, minor: 40 },
        { major: 27, minor: 60 },
      ),
    ).toBe(true);
    expect(supportsApplicationFeature(undefined, at(40), client)).toBe(false);
    expect(supportsApplicationFeature(null, at(50), client)).toBe(false);
  });
});

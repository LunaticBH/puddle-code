import { describe, expect, it } from 'vitest';
import { HISTORY_LINKS_FEATURE } from '@puddle/shared';
import { linksOffered, linksState } from '../../src/features/past-chats/archive/availability';

const at = (minor: number) => ({ major: HISTORY_LINKS_FEATURE.major, minor });
const below = at(HISTORY_LINKS_FEATURE.minor - 1);
const feature = at(HISTORY_LINKS_FEATURE.minor);
const later = at(HISTORY_LINKS_FEATURE.minor + 3);
const nextMajor = { major: HISTORY_LINKS_FEATURE.major + 1, minor: 0 };

describe('past-chat links and the conversation view (memory and history M10b)', () => {
  it('are offered on a local or SSH host with the links feature', () => {
    expect(linksOffered(feature, false)).toBe(true);
    expect(linksOffered(later, false)).toBe(true);
  });

  it('are not offered below the feature, on another major, before the version or remotely', () => {
    expect(linksOffered(below, false)).toBe(false);
    expect(linksOffered(nextMajor, false)).toBe(false);
    expect(linksOffered(null, false)).toBe(false);
    expect(linksOffered(undefined, false)).toBe(false);
    expect(linksOffered(feature, true)).toBe(false);
    expect(linksOffered(later, true)).toBe(false);
  });

  it('say why they are not offered, naming an older host only once its version is known', () => {
    const rows: Array<[Parameters<typeof linksState>, ReturnType<typeof linksState>]> = [
      [[feature, true, false], 'remote'],
      [[undefined, true, false], 'remote'],
      [[undefined, true, true], 'remote'],
      [[undefined, false, false], 'unknown'],
      [[null, false, false], 'unknown'],
      [[undefined, false, true], 'failed'],
      [[below, false, false], 'old'],
      [[feature, false, false], 'yes'],
      [[later, false, false], 'yes'],
      [[feature, false, true], 'yes'],
    ];
    for (const [input, expected] of rows)
      expect(linksState(...input), String(input)).toBe(expected);
  });

  it('agree with each other', () => {
    for (const protocol of [below, feature, later, null, undefined])
      for (const remote of [false, true])
        expect(linksOffered(protocol, remote)).toBe(linksState(protocol, remote, false) === 'yes');
  });
});

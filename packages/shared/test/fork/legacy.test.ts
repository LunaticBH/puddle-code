import { describe, expect, it } from 'vitest';
import { legacyPeerProtocol, unreadPeerLacksOfficialFeature } from '../../src/fork/legacy.js';
import { peerProtocol } from '../../src/fork/protocol.js';
import { supportsApplicationFeature } from '../../src/protocol.js';

// How a peer that reports no fork counter is read (docs/roadmap/fork-protocol-counter.md D5
// and 5.7). Each row is a build, the release version and protocol it reports, and the official
// minor and fork counter it reads as.
type Row = readonly [
  build: string,
  version: string,
  reported: { major: number; minor: number },
  expected: { major: number; minor: number; fork: number },
];
const at = (minor: number) => ({ major: 28, minor });
const read = (minor: number, fork: number) => ({ major: 28, minor, fork });

const ROWS: readonly Row[] = [
  ['official 0.4.9', '0.4.9', { major: 26, minor: 3 }, { major: 26, minor: 3, fork: 0 }],
  ['official 0.5.0', '0.5.0', { major: 26, minor: 22 }, { major: 26, minor: 22, fork: 0 }],
  ['official 0.5.12 development tree', '0.5.12', at(37), read(37, 0)],
  ['official 0.5.13', '0.5.13', at(37), read(37, 0)],
  ['official 0.6.4', '0.6.4', at(46), read(46, 0)],
  ['future official 0.6.9', '0.6.9', at(50), read(50, 0)],
  ['future official at 118', '0.7.0', at(118), read(118, 0)],
  ['future official at 119, the 119 rule', '0.7.0', at(119), read(36, 0)],
  ['future official at 120, the 120 rule', '0.7.0', at(120), read(46, 0)],
  ['future official at 121', '0.7.0', at(121), read(121, 0)],
  ['pre-merge 0.5.11', '0.5.11', at(63), read(36, 63)],
  ['pre-merge 0.5.12', '0.5.12', at(68), read(36, 68)],
  ['pre-merge 0.5.29', '0.5.29', at(109), read(36, 109)],
  ['early pre-merge 0.5.14', '0.5.14', at(40), read(36, 40)],
  ['early pre-merge 0.5.10 at 37', '0.5.10', at(37), read(36, 37)],
  ['early pre-merge 0.5.11 at 37', '0.5.11', at(37), read(36, 37)],
  ['first merge M119', '0.6.2', at(119), read(36, 0)],
  ['second merge M120', '0.6.4', at(120), read(46, 0)],
  ['second merge M120 test build', '0.6.1000', at(120), read(46, 0)],
  ['development daemon', '0.0.0', at(109), read(109, 0)],
  ['N with the field stripped', '0.6.1000', at(46), read(46, 0)],
];

describe('the legacy reading of a peer without a fork counter', () => {
  it.each(ROWS)('reads %s', (_build, version, reported, expected) => {
    expect(legacyPeerProtocol(version, reported)).toEqual(expected);
    expect(peerProtocol(version, reported)).toEqual(expected);
  });

  it('reads N with the field as reported', () => {
    expect(peerProtocol('0.6.1000', { major: 28, minor: 46, fork: 121 })).toEqual(read(46, 121));
  });

  it('lets an explicit fork counter win over every legacy rule', () => {
    expect(peerProtocol('0.5.29', { major: 28, minor: 109, fork: 7 })).toEqual(read(109, 7));
    expect(peerProtocol('0.6.2', { major: 28, minor: 119, fork: 119 })).toEqual(read(119, 119));
    expect(peerProtocol('0.6.4', { major: 28, minor: 120, fork: 0 })).toEqual(read(120, 0));
  });

  it('keeps an official 0.5.x build at 37 or below as reported', () => {
    expect(legacyPeerProtocol('0.5.13', at(37))).toEqual(read(37, 0));
    expect(legacyPeerProtocol('0.5.11', at(36))).toEqual(read(36, 0));
    expect(legacyPeerProtocol('0.5.12-dev.1', at(37))).toEqual(read(37, 0));
    expect(legacyPeerProtocol('0.5.5', at(30))).toEqual(read(30, 0));
  });

  it('reads a pre-merge build with a pre-release suffix as pre-merge', () => {
    expect(legacyPeerProtocol('0.5.12-dev.3', at(68))).toEqual(read(36, 68));
  });

  it('does not take 0.50.x or 10.5.x for a pre-merge build', () => {
    expect(legacyPeerProtocol('0.50.1', at(63))).toEqual(read(63, 0));
    expect(legacyPeerProtocol('10.5.1', at(63))).toEqual(read(63, 0));
  });

  it('reads a peer with no release version by its protocol alone', () => {
    expect(legacyPeerProtocol(undefined, at(63))).toEqual(read(63, 0));
    expect(legacyPeerProtocol(undefined, at(119))).toEqual(read(36, 0));
    expect(legacyPeerProtocol(undefined, at(120))).toEqual(read(46, 0));
  });

  it('ignores a fork field that is not a counter', () => {
    const bad = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '121', null];
    for (const fork of bad)
      expect(
        peerProtocol('0.6.4', { major: 28, minor: 120, fork } as unknown as {
          major: number;
          minor: number;
          fork?: number;
        }),
        String(fork),
      ).toEqual(read(46, 0));
  });

  it('leaves other majors alone', () => {
    expect(legacyPeerProtocol('0.5.20', { major: 27, minor: 80 })).toEqual({
      major: 27,
      minor: 80,
      fork: 0,
    });
    expect(legacyPeerProtocol('0.8.0', { major: 29, minor: 120 })).toEqual({
      major: 29,
      minor: 120,
      fork: 0,
    });
  });
});

describe('official gates against legacy peers', () => {
  const row = (name: string) => {
    const found = ROWS.find(([build]) => build === name);
    if (!found) throw new Error(name);
    return peerProtocol(found[1], found[2]);
  };
  const nPrime = at(60);

  it("refuses an N' client's official floor 28.55 to M120", () => {
    expect(supportsApplicationFeature(row('second merge M120'), at(55), nPrime)).toBe(false);
    expect(supportsApplicationFeature(row('second merge M120 test build'), at(55), nPrime)).toBe(
      false,
    );
  });

  it("refuses an N' client's official floor 28.55 to official 0.6.9 at 28.50", () => {
    expect(supportsApplicationFeature(row('future official 0.6.9'), at(55), nPrime)).toBe(false);
  });

  it("grants an N' client's official floor 28.55 to an official build at 28.60", () => {
    expect(supportsApplicationFeature(peerProtocol('0.6.12', at(60)), at(55), nPrime)).toBe(true);
  });

  it("never grants an N' client official 47 to 60 on a pre-merge or merged peer", () => {
    for (const name of ['pre-merge 0.5.29', 'first merge M119', 'second merge M120'])
      for (let floor = 47; floor <= 60; floor++)
        expect(supportsApplicationFeature(row(name), at(floor), nPrime), `${name} ${floor}`).toBe(
          false,
        );
  });

  it('refuses official 37 to the early pre-merge builds that reported 28.37', () => {
    for (const name of ['early pre-merge 0.5.10 at 37', 'early pre-merge 0.5.11 at 37'])
      expect(supportsApplicationFeature(row(name), at(37)), name).toBe(false);
    expect(supportsApplicationFeature(row('official 0.5.12 development tree'), at(37))).toBe(true);
  });

  it('refuses official 37 to 46 to a pre-merge peer and grants them to M120', () => {
    for (let floor = 37; floor <= 46; floor++) {
      expect(supportsApplicationFeature(row('pre-merge 0.5.29'), at(floor)), `${floor}`).toBe(
        false,
      );
      expect(supportsApplicationFeature(row('second merge M120'), at(floor)), `${floor}`).toBe(
        true,
      );
    }
  });
});

describe('the fail-safe for a peer nobody normalised', () => {
  it('refuses an official floor at 28.37 or above to a peer object with no fork key', () => {
    for (const floor of [37, 40, 46, 47, 60, 120])
      for (const peer of [36, 46, 109, 120, 200])
        expect(unreadPeerLacksOfficialFeature(at(peer), at(floor)), `${peer} ${floor}`).toBe(true);
  });

  it('accepts an official floor at 28.36 or below for a raw peer', () => {
    for (const floor of [0, 22, 35, 36])
      expect(unreadPeerLacksOfficialFeature(at(120), at(floor)), `${floor}`).toBe(false);
  });

  it('leaves a normalised peer to the minor comparison', () => {
    for (const floor of [37, 46, 60])
      expect(unreadPeerLacksOfficialFeature(read(46, 0), at(floor)), `${floor}`).toBe(false);
    expect(unreadPeerLacksOfficialFeature(peerProtocol('0.5.29', at(109)), at(40))).toBe(false);
  });

  it('takes a fork field that is not a counter as no fork key', () => {
    const raw = { major: 28, minor: 120, fork: undefined };
    expect(unreadPeerLacksOfficialFeature(raw, at(40))).toBe(true);
  });

  it('leaves other majors alone', () => {
    expect(unreadPeerLacksOfficialFeature({ major: 29, minor: 5 }, { major: 29, minor: 40 })).toBe(
      false,
    );
    expect(unreadPeerLacksOfficialFeature({ major: 29, minor: 50 }, at(40))).toBe(false);
  });
});

/**
 * How a peer that reports no fork counter is read (docs/roadmap/fork-protocol-counter.md D5).
 * The application minor means official features only, and fork features follow a separate
 * counter. Builds from before that change reported one number for both, so their number is
 * split here by a small fixed rule that uses the release version to recognise the pre-merge
 * test builds. This module imports nothing, so `protocol.ts` can use its fail-safe.
 */
export const FORK_LEGACY = {
  major: 28,
  /**
   * Official 0.5.x never passed 28.37 and official never returns to 0.5.x, so a 0.5.x peer at
   * 38 or above is a pre-merge fork build. It holds official features up to 36 and fork
   * features up to its reported minor, which reads each ten below its real level.
   */
  preMerge: { release: /^0\.5\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$/, from: 38, holds: 36 },
  /**
   * Official 0.5.0 to 0.5.11 reported 28.36 or below, and official first reported 28.37 in the
   * 0.5.12 tree. So a 0.5.x peer at exactly 37 whose release is 0.5.11 or older is a pre-merge
   * fork build too (two of them reported 37 with their own feature), read the same way.
   */
  earlyPreMerge: { minor: 37, lastRelease: 11 },
  /** Every 28.119 build lacks some of official 37 to 46. Its fork features read as none. */
  firstMerge: { minor: 119, holds: 36 },
  /** A 28.120 build holds official 37 to 46 and nothing above. Its fork features read as none. */
  secondMerge: { minor: 120, holds: 46 },
  /**
   * The first official minor a pre-merge build lacks. Every 28.x build that reports 36 or more
   * holds official 1 to 36, so an unread peer is safe below it. Fixed for good.
   */
  failSafeFrom: 37,
} as const;

/** A fork counter as the wire carries it: a non-negative safe integer. */
export function isForkCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The official minor and fork counter of a peer that reports no fork counter. */
export function legacyPeerProtocol(
  version: string | undefined,
  reported: { major: number; minor: number },
): { major: number; minor: number; fork: number } {
  const { major, minor } = reported;
  const { preMerge, earlyPreMerge, firstMerge, secondMerge } = FORK_LEGACY;
  if (major !== FORK_LEGACY.major) return { major, minor, fork: 0 };
  const release = version === undefined ? null : preMerge.release.exec(version);
  if (release !== null) {
    const early = minor === earlyPreMerge.minor && Number(release[1]) <= earlyPreMerge.lastRelease;
    if (minor >= preMerge.from || early) return { major, minor: preMerge.holds, fork: minor };
  }
  if (minor === firstMerge.minor) return { major, minor: firstMerge.holds, fork: 0 };
  if (minor === secondMerge.minor) return { major, minor: secondMerge.holds, fork: 0 };
  return { major, minor, fork: 0 };
}

/**
 * Whether an official floor must read as unsupported because nobody normalised the peer
 * (D13): a peer object without a fork counter, asked for an official 28.37 or above. It hides
 * a feature and never claims one.
 */
export function unreadPeerLacksOfficialFeature(
  peer: { major: number; minor: number; fork?: unknown },
  introduced: { major: number; minor: number },
): boolean {
  return (
    !isForkCounter(peer.fork) &&
    peer.major === FORK_LEGACY.major &&
    introduced.major === FORK_LEGACY.major &&
    introduced.minor >= FORK_LEGACY.failSafeFrom
  );
}

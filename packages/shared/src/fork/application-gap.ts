/**
 * The fork's application minors sit above upstream's (docs/roadmap/upstream-merge.md 2.1 and
 * 2.3). Upstream gave 28.37 to 28.46 its own features. Fork builds from before the upstream
 * merge gave the same numbers other meanings and reported 28.47 to 28.118 after the move, so
 * such a peer holds none of upstream's 37 to 46. Builds of the first merge (upstream 0.6.2)
 * report 28.119 and hold upstream's 37 only. Builds from the second merge on (upstream 0.6.4)
 * report 28.120 or later and hold all of 37 to 46.
 */
export const UPSTREAM_GAP = {
  major: 28,
  /** Upstream's own minors, in the tree from the first merge on. */
  upstream: { from: 37, to: 46 },
  /** A peer here is a pre-merge fork build. */
  forkOnly: { from: 47, to: 118 },
  /** A peer at `minor` holds upstream's minors up to `holds` and none above. */
  firstMerge: { minor: 119, holds: 37 },
} as const;

/** Whether `peer` is a fork build asked about one of upstream's 37 to 46 it does not hold. */
export function forkPeerLacksUpstreamFeature(
  peer: { major: number; minor: number },
  introduced: { major: number; minor: number },
): boolean {
  const { major, upstream, forkOnly, firstMerge } = UPSTREAM_GAP;
  if (peer.major !== major || introduced.major !== major) return false;
  if (introduced.minor < upstream.from || introduced.minor > upstream.to) return false;
  if (peer.minor >= forkOnly.from && peer.minor <= forkOnly.to) return true;
  return peer.minor === firstMerge.minor && introduced.minor > firstMerge.holds;
}

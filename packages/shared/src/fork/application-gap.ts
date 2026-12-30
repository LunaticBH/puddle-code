/**
 * The fork's application minors sit above upstream's (docs/roadmap/upstream-merge.md 2.1 and
 * 2.3). Upstream gave 28.37 to 28.46 its own features. Fork builds from before the upstream
 * merge gave the same numbers other meanings and reported 28.47 to 28.118 after the move, so
 * such a peer holds none of upstream's 37 to 46. Merged builds report 28.119 or later.
 */
export const UPSTREAM_GAP = {
  major: 28,
  /** Upstream's own minors, in the tree from the first merge on. */
  upstream: { from: 37, to: 46 },
  /** A peer here is a pre-merge fork build. */
  forkOnly: { from: 47, to: 118 },
} as const;

/** Whether `peer` is a pre-merge fork build asked about one of upstream's 37 to 46. */
export function forkPeerLacksUpstreamFeature(
  peer: { major: number; minor: number },
  introduced: { major: number; minor: number },
): boolean {
  const { major, upstream, forkOnly } = UPSTREAM_GAP;
  return (
    peer.major === major &&
    introduced.major === major &&
    introduced.minor >= upstream.from &&
    introduced.minor <= upstream.to &&
    peer.minor >= forkOnly.from &&
    peer.minor <= forkOnly.to
  );
}

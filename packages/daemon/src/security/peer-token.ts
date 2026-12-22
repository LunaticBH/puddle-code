/**
 * The shapes of a peer token and its reply key (peer agents X10, roadmap
 * 3.3). This module imports nothing from this package, as `history-token.ts`
 * does: `peers/route-file.ts` and `security/peer-grants.ts` both read these
 * patterns, and the grant store imports the route file. The pinned helper
 * (`peers/helper/puddle-peer.mjs`) holds the same two patterns.
 */
export const PEER_TOKEN_PREFIX = 'pp_';
export const PEER_TOKEN_PATTERN = /^pp_[a-f0-9]{64}$/;
/** A reply key never matches the token pattern: `r` is not hex. */
export const PEER_REPLY_PREFIX = 'ppr_';
export const PEER_REPLY_PATTERN = /^ppr_[a-f0-9]{64}$/;

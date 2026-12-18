/**
 * The shapes of a history search token and its reply key (memory and history
 * M12a). This module imports nothing from this package: `history/route-file.ts`
 * and `security/history-grants.ts` both read these patterns, and the grant store
 * imports the route file, so declaring them in either would make an import
 * cycle that throws when the grant store loads first.
 */
export const HISTORY_TOKEN_PREFIX = 'ph_';
export const HISTORY_TOKEN_PATTERN = /^ph_[a-f0-9]{64}$/;
/** A reply key never matches the token pattern: `r` is not hex. */
export const HISTORY_REPLY_PREFIX = 'phr_';
export const HISTORY_REPLY_PATTERN = /^phr_[a-f0-9]{64}$/;

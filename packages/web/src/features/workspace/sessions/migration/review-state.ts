import type { MigrationHost } from './preflight';

/**
 * A review is kept this long after the Continue on dialog closes, so the next opening shows it
 * at once while it checks again (roadmap responsiveness L5). It is never what the move acts on.
 */
export const MIGRATION_REVIEW_KEEP_MS = 5 * 60_000;

/** Where the dialog's preflight read stands. */
export interface MigrationReviewQuery {
  /** A review is held, from this opening or kept from an earlier one. */
  hasData: boolean;
  /** The preflight was read, or failed, since this opening. */
  fetchedAfterMount: boolean;
  fetching: boolean;
  error: boolean;
}

export interface MigrationReviewState {
  phase: 'checking' | 'rechecking' | 'fresh' | 'failed' | 'legacy' | 'unknown';
  /** The move may be sent. Only a review read in this opening, and not being read again. */
  ready: boolean;
  /**
   * What the review's place holds: `reserved` keeps its lines empty until a review arrives,
   * `kept` shows an earlier review marked as being checked again, `fresh` the current one.
   */
  review: 'none' | 'reserved' | 'kept' | 'fresh';
}

/**
 * The consent rule of the move (SPEC §5) in one place: an earlier review may be shown while the
 * preflight is read again, but only a review read in this opening enables the confirm.
 */
export function migrationReviewState(
  host: MigrationHost,
  query: MigrationReviewQuery,
): MigrationReviewState {
  if (host === 'legacy') return { phase: 'legacy', ready: true, review: 'none' };
  if (host === 'unknown') return { phase: 'unknown', ready: false, review: 'none' };
  if (host === 'checking') return { phase: 'checking', ready: false, review: 'reserved' };
  const held = query.hasData ? 'kept' : 'reserved';
  if (query.fetching)
    return { phase: query.hasData ? 'rechecking' : 'checking', ready: false, review: held };
  if (query.error) return { phase: 'failed', ready: false, review: held };
  if (query.hasData && query.fetchedAfterMount)
    return { phase: 'fresh', ready: true, review: 'fresh' };
  // Kept from an earlier opening and not asked again yet: the read is about to start.
  return { phase: query.hasData ? 'rechecking' : 'checking', ready: false, review: held };
}

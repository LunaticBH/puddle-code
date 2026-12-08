import { describe, expect, it } from 'vitest';
import {
  MIGRATION_REVIEW_KEEP_MS,
  migrationReviewState,
} from '../../../../src/features/workspace/sessions/migration/review-state';

const query = {
  hasData: false,
  fetchedAfterMount: false,
  fetching: false,
  error: false,
};

describe('the Continue on review (responsiveness L5)', () => {
  it('waits for the host version before anything', () => {
    expect(migrationReviewState('checking', query)).toEqual({
      phase: 'checking',
      ready: false,
      review: 'reserved',
    });
    // A failed version read offers no confirm at all, as before.
    expect(migrationReviewState('unknown', query).ready).toBe(false);
  });

  it('confirms on a host before the preflight without a review', () => {
    expect(migrationReviewState('legacy', query)).toEqual({
      phase: 'legacy',
      ready: true,
      review: 'none',
    });
  });

  it('reserves the review while the first check runs', () => {
    expect(migrationReviewState('preflight', { ...query, fetching: true })).toEqual({
      phase: 'checking',
      ready: false,
      review: 'reserved',
    });
  });

  it('shows the last review while it checks again, and never confirms on it', () => {
    // Kept from an earlier opening: shown, marked, and the confirm stays off.
    const kept = { ...query, hasData: true, fetching: true };
    expect(migrationReviewState('preflight', kept)).toEqual({
      phase: 'rechecking',
      ready: false,
      review: 'kept',
    });
    // Kept and not yet asked again in this opening is still not fresh.
    expect(migrationReviewState('preflight', { ...kept, fetching: false }).ready).toBe(false);
  });

  it('confirms only on a review read in this opening', () => {
    const fresh = { hasData: true, fetchedAfterMount: true, fetching: false, error: false };
    expect(migrationReviewState('preflight', fresh)).toEqual({
      phase: 'fresh',
      ready: true,
      review: 'fresh',
    });
    // A Refresh, or a review the daemon found changed, reads again: the confirm goes off.
    expect(migrationReviewState('preflight', { ...fresh, fetching: true })).toEqual({
      phase: 'rechecking',
      ready: false,
      review: 'kept',
    });
  });

  it('never confirms on a kept review whose recheck failed', () => {
    const failed = { hasData: true, fetchedAfterMount: true, fetching: false, error: true };
    expect(migrationReviewState('preflight', failed)).toEqual({
      phase: 'failed',
      ready: false,
      review: 'kept',
    });
    expect(migrationReviewState('preflight', { ...failed, hasData: false })).toEqual({
      phase: 'failed',
      ready: false,
      review: 'reserved',
    });
  });

  it('keeps a review five minutes after the dialog closes', () => {
    expect(MIGRATION_REVIEW_KEEP_MS).toBe(5 * 60_000);
  });
});

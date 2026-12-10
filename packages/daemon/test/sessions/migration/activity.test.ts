import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '@puddle/shared';
import { activitySince, transcriptActivity } from '../../../src/sessions/migration/activity.js';

/**
 * K2 review: a failed switch keeps its continue message only when the
 * conversation gained no record since the switch's launch. A record (a prompt
 * Claude submitted, a message the owner typed) means the target may already
 * have it. A page that cannot say keeps nothing.
 */
const LAUNCH = Date.parse('2026-12-10T10:00:00.000Z');
const entry = (at: string | null) => ({ at }) as Partial<TranscriptEntry> as TranscriptEntry;

describe('conversation activity since a switch launched', () => {
  it('is new for a record at or after the launch, none when every dated record is older', () => {
    expect(activitySince([entry('2026-12-10T09:59:00.000Z')], LAUNCH)).toBe('none');
    expect(
      activitySince([entry('2026-12-10T09:59:00.000Z'), entry('2026-12-10T10:00:00.000Z')], LAUNCH),
    ).toBe('new');
    // Undated records say nothing either way.
    expect(activitySince([entry(null), entry('2026-12-10T09:00:00.000Z')], LAUNCH)).toBe('none');
  });

  it('is unknown when no record is dated, or the page is empty', () => {
    expect(activitySince([entry(null), entry('not a time')], LAUNCH)).toBe('unknown');
    expect(activitySince([], LAUNCH)).toBe('unknown');
  });

  it('reads the newest page, and a pending line or a failed read is unknown', async () => {
    const pages: Array<{ pending: boolean; entries: TranscriptEntry[] } | Error> = [
      { pending: false, entries: [entry('2026-12-10T09:59:00.000Z')] },
      { pending: true, entries: [entry('2026-12-10T09:59:00.000Z')] },
      new Error('unreadable'),
    ];
    const limits: Array<number | undefined> = [];
    const reader = transcriptActivity({
      page: async (_id, query) => {
        limits.push(query.limit);
        const next = pages.shift()!;
        if (next instanceof Error) throw next;
        return next as never;
      },
    });
    await expect(reader('s', LAUNCH)).resolves.toBe('none');
    await expect(reader('s', LAUNCH)).resolves.toBe('unknown');
    await expect(reader('s', LAUNCH)).resolves.toBe('unknown');
    expect(limits).toEqual([16, 16, 16]);
  });
});

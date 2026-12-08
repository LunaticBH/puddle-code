import { describe, expect, it } from 'vitest';
import {
  REMOTE_STATUS_KEEP_MS,
  remoteControlsDisabled,
  remoteStatusInterval,
  remoteStatusRechecking,
} from '../../src/features/settings/remote-access/status-policy';

describe('Remote & Sync status reads (responsiveness L5)', () => {
  it('polls every 30 seconds, faster only while an invitation waits for a browser', () => {
    expect(remoteStatusInterval({ busy: false, pairing: false })).toBe(30_000);
    expect(remoteStatusInterval({ busy: false, pairing: true })).toBe(5_000);
  });

  it('never polls during an explicit operation', () => {
    expect(remoteStatusInterval({ busy: true, pairing: false })).toBe(false);
    expect(remoteStatusInterval({ busy: true, pairing: true })).toBe(false);
  });

  it('keeps the last status for the next opening', () => {
    expect(REMOTE_STATUS_KEEP_MS).toBe(30 * 60_000);
  });

  it('leaves the controls alone when a background poll fails', () => {
    expect(remoteControlsDisabled({ busy: false, hasStatus: true, failed: true })).toBe(false);
    expect(remoteControlsDisabled({ busy: false, hasStatus: true, failed: false })).toBe(false);
  });

  it('disables them for an explicit operation, or with no status at all', () => {
    expect(remoteControlsDisabled({ busy: true, hasStatus: true, failed: false })).toBe(true);
    expect(remoteControlsDisabled({ busy: false, hasStatus: false, failed: true })).toBe(true);
  });

  it('marks a kept status while it is read again after the section opens', () => {
    const openedAt = 1_000_000;
    // Read before this opening: shown at once, marked until the new read answers.
    const kept = { hasStatus: true, updatedAt: openedAt - 20 * 60_000, openedAt, now: openedAt };
    expect(remoteStatusRechecking({ ...kept, fetching: true })).toBe(true);
    expect(remoteStatusRechecking({ ...kept, fetching: false })).toBe(false);
  });

  it('does not mark an ordinary poll of a status read in this opening', () => {
    const openedAt = 1_000_000;
    const now = openedAt + 30_000;
    const fresh = { hasStatus: true, updatedAt: openedAt + 1_000, openedAt, now, fetching: true };
    expect(remoteStatusRechecking(fresh)).toBe(false);
    // Older than a poll interval, as after a failed poll, it is marked again.
    expect(remoteStatusRechecking({ ...fresh, now: openedAt + 1_000 + 30_001 })).toBe(true);
    // With no status yet the label already says it is checking.
    expect(remoteStatusRechecking({ ...fresh, hasStatus: false, updatedAt: 0 })).toBe(false);
  });
});

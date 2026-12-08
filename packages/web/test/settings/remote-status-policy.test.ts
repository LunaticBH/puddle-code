import { describe, expect, it } from 'vitest';
import {
  REMOTE_STATUS_KEEP_MS,
  remoteControlsDisabled,
  remoteStatusInterval,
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
});

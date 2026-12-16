import { describe, expect, it } from 'vitest';
import {
  deletionHistory,
  historyLine,
} from '../../src/features/settings/sections/profile-deletion';
import { ApiError } from '../../src/lib/transport/api';

/**
 * The profile deletion dialog's two states (memory and history M5, 28.77): a
 * plain refusal or an older host keeps today's behaviour, and only a
 * `profile_has_history` refusal from a 28.77 host turns the same dialog into
 * its history state, with one plain line naming both counts.
 */
const current = { major: 28, minor: 77 };
const older = { major: 28, minor: 76 };
const refusal = (details: unknown) =>
  new ApiError(409, 'profile_has_history', 'This profile holds conversations', details as never);

describe('deletionHistory', () => {
  it('turns a profile_has_history refusal into the history state', () => {
    expect(deletionHistory(refusal({ conversations: 2, archived_chats: 5 }), current)).toEqual({
      conversations: 2,
      archived_chats: 5,
    });
  });

  it('keeps the plain state for every other outcome', () => {
    const counts = { conversations: 2, archived_chats: 5 };
    // An older host never sends this refusal, and the dialog sends what it sent before.
    expect(deletionHistory(refusal(counts), older)).toBeNull();
    expect(deletionHistory(refusal(counts), null)).toBeNull();
    expect(
      deletionHistory(new ApiError(409, 'profile_in_use', 'archive them first'), current),
    ).toBeNull();
    expect(deletionHistory(refusal({ conversations: -1, archived_chats: 0 }), current)).toBeNull();
    expect(deletionHistory(refusal(undefined), current)).toBeNull();
    expect(deletionHistory(new Error('offline'), current)).toBeNull();
  });
});

describe('historyLine', () => {
  it('names both counts and that they go with the profile', () => {
    expect(historyLine({ conversations: 2, archived_chats: 5 })).toBe(
      'It also holds 2 agent conversations and 5 archived Claude app chats. ' +
        'They are deleted with it and cannot be recovered.',
    );
  });

  it('names only what the profile holds, in the singular for one', () => {
    expect(historyLine({ conversations: 1, archived_chats: 0 })).toBe(
      'It also holds 1 agent conversation. They are deleted with it and cannot be recovered.',
    );
    expect(historyLine({ conversations: 0, archived_chats: 1 })).toContain(
      '1 archived Claude app chat.',
    );
  });

  it('says at least when a count stopped at its bound', () => {
    const counts = { conversations: 997, archived_chats: 4, partial: true as const };
    expect(deletionHistory(refusal(counts), current)).toEqual(counts);
    expect(historyLine(counts)).toBe(
      'It also holds at least 997 agent conversations and at least 4 archived Claude app chats. ' +
        'They are deleted with it and cannot be recovered.',
    );
  });
});

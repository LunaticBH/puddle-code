import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import {
  deletionFilesLeft,
  deletionHistory,
  historyLine,
  LEFTOVER_LINE,
} from '../../src/features/settings/sections/profile-deletion';
import { profileDeletionSettled } from '../../src/lib/queries/queries';
import { ApiError } from '../../src/lib/transport/api';

import { forkPeer } from '../../../shared/test/helpers/version';
/**
 * The profile deletion dialog's two states (memory and history M5, fork 87): a
 * plain refusal or an older host keeps today's behaviour, and only a
 * `profile_has_history` refusal from a fork 87 host turns the same dialog into
 * its history state, with one plain line naming both counts.
 */
const current = forkPeer(87);
const older = forkPeer(86);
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
    // An import still under way holds the profile with nothing counted yet (X3).
    expect(
      deletionHistory(refusal({ conversations: 0, archived_chats: 0, importing: true }), current),
    ).toEqual({ conversations: 0, archived_chats: 0, importing: true });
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

describe('a deletion that left files behind (X3)', () => {
  it("reads only the host's files_left reply as files left", () => {
    expect(deletionFilesLeft({ files_left: true })).toBe(true);
    // 204 has no body, and anything else is an ordinary deletion.
    expect(deletionFilesLeft(undefined)).toBe(false);
    expect(deletionFilesLeft({ files_left: false })).toBe(false);
    expect(deletionFilesLeft({ files_left: true, more: 1 })).toBe(false);
  });

  it('says the profile is gone and when the rest goes, in plain words', () => {
    expect(LEFTOVER_LINE).toBe(
      'The profile is deleted, but some of its files could not be removed yet. ' +
        'Puddle removes them the next time a profile is deleted.',
    );
  });
});

describe('historyLine for an import under way', () => {
  it('names the import when nothing is counted yet', () => {
    expect(historyLine({ conversations: 0, archived_chats: 0, importing: true })).toBe(
      'It also has a history import under way. The import is cancelled, and what it brought in ' +
        'is deleted with the profile and cannot be recovered.',
    );
  });

  it('adds the import to the counts', () => {
    expect(historyLine({ conversations: 2, archived_chats: 0, importing: true })).toBe(
      'It also holds 2 agent conversations. They are deleted with it and cannot be recovered. ' +
        'Its history import under way is cancelled.',
    );
  });
});

describe('profileDeletionSettled (X3 review)', () => {
  const cached = () => {
    const qc = new QueryClient();
    qc.setQueryData(['profiles'], [{ id: 'a1b2c3d4e5' }]);
    return qc;
  };

  it('forgets a profile whose files were left once no dialog is there to say so', () => {
    const gone = cached();
    profileDeletionSettled(gone, { deleted: true, filesLeft: true }, () => false);
    expect(gone.getQueryData(['profiles'])).toBeUndefined();
    const unasked = cached();
    profileDeletionSettled(unasked, { deleted: true, filesLeft: true });
    expect(unasked.getQueryData(['profiles'])).toBeUndefined();
  });

  it('leaves the forgetting to the open dialog, and forgets a plain deletion at once', () => {
    const shown = cached();
    profileDeletionSettled(shown, { deleted: true, filesLeft: true }, () => true);
    expect(shown.getQueryData(['profiles'])).toEqual([{ id: 'a1b2c3d4e5' }]);
    const plain = cached();
    profileDeletionSettled(plain, { deleted: true, filesLeft: false }, () => true);
    expect(plain.getQueryData(['profiles'])).toBeUndefined();
  });

  it('keeps the cache when nothing was deleted', () => {
    const qc = cached();
    profileDeletionSettled(qc, { deleted: false });
    expect(qc.getQueryData(['profiles'])).toEqual([{ id: 'a1b2c3d4e5' }]);
  });
});

/**
 * The history side of a profile's deletion (memory and history M5, 28.77):
 * the counts the guard names, and the ending of the profile's import and
 * history worker before its folder is removed. One composition, used by the
 * daemon's app and by the deletion tests, so both run the same order.
 */
import type { ProfileHistoryCounts } from '@puddle/shared';
import type { RemovalStore } from '../db/stores/removals.js';
import { profileHistoryCounts, type HistoryCountLimits } from './counts.js';
import type { HistoryImports } from './import/coordinator.js';

export interface ProfileDeletionHistory {
  counts(profile: string): Promise<ProfileHistoryCounts>;
  /** Ends the import, then the worker. Resolves with the release of the refusal of new uploads. */
  end(profile: string): Promise<() => void>;
}

export function profileDeletionHistory(options: {
  profilesDir: string;
  removals: Pick<RemovalStore, 'countConversations'>;
  /** Absent when imports are not wired: there is then nothing to end. */
  historyImports?: Pick<HistoryImports, 'endProfile'>;
  /** The counts' walk bounds. Tests shrink them. */
  limits?: HistoryCountLimits;
}): ProfileDeletionHistory {
  return {
    counts: (profile) =>
      profileHistoryCounts({
        profilesDir: options.profilesDir,
        profile,
        catalogued: () => options.removals.countConversations(profile),
        ...(options.limits ? { limits: options.limits } : {}),
      }),
    end: (profile) =>
      options.historyImports
        ? options.historyImports.endProfile(profile)
        : Promise.resolve(() => {}),
  };
}

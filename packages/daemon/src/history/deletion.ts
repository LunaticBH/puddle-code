/**
 * The history side of a profile's deletion (memory and history M5, 28.77):
 * the counts the guard names, and the ending of the profile's archive reads
 * (M6), import and history worker before its folder is removed. One composition, used by the
 * daemon's app and by the deletion tests, so both run the same order.
 */
import type { ProfileHistoryCounts } from '@puddle/shared';
import type { RemovalStore } from '../db/stores/removals.js';
import { profileHistoryCounts, type HistoryCountLimits } from './counts.js';
import type { HistoryArchive } from './archive/service.js';
import type { HistoryImports } from './import/coordinator.js';

export interface ProfileDeletionHistory {
  counts(profile: string): Promise<ProfileHistoryCounts>;
  /**
   * Ends archive reads, then the import, then the worker. Resolves with the
   * release of the refusal of new reads and uploads.
   */
  end(profile: string): Promise<() => void>;
}

export function profileDeletionHistory(options: {
  profilesDir: string;
  removals: Pick<RemovalStore, 'countConversations'>;
  /** Absent when imports are not wired: there is then nothing to end. */
  historyImports?: Pick<HistoryImports, 'endProfile'>;
  /** Absent when archive reads are not wired. */
  historyArchive?: Pick<HistoryArchive, 'end'>;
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
    end: async (profile) => {
      // Reads first: a rebuild they start needs the worker the import ending then drains.
      const archive = options.historyArchive ? await options.historyArchive.end(profile) : () => {};
      try {
        const imports = options.historyImports
          ? await options.historyImports.endProfile(profile)
          : () => {};
        return () => {
          imports();
          archive();
        };
      } catch (error) {
        archive();
        throw error;
      }
    },
  };
}

/**
 * The history side of a profile's deletion (memory and history M5, fork 87):
 * the counts the guard names, and the ending of the profile's archive reads
 * (M6), continue (M16c), import and history worker before its folder is removed. One composition, used by the
 * daemon's app and by the deletion tests, so both run the same order.
 */
import type { ProfileHistoryCounts } from '@puddle/shared';
import type { RemovalStore } from '../db/stores/removals.js';
import { profileHistoryCounts, type HistoryCountLimits } from './counts.js';
import type { HistoryArchive } from './archive/service.js';
import type { HistoryContinues } from './continue/service.js';
import type { HistoryImports } from './import/coordinator.js';
import type { HistoryIndexService } from './index/service.js';
import type { HistorySearch } from './search-service.js';
import type { HistoryGrants } from '../security/history-grants.js';
import type { PeerGrants } from '../security/peer-grants.js';
import type { HistorySkillInstaller } from '../agents/accounts/history-skill-installer.js';

export interface ProfileDeletionHistory {
  /**
   * Refuses new uploads and continues of the profile at once, until
   * released. Taken before the counts, so no import or continue starts
   * between the count and `end` (X3, V9).
   */
  hold(profile: string): () => void;
  /** The counts, with `importing` when an import is staged, uploading or running (X3). */
  counts(profile: string): Promise<ProfileHistoryCounts>;
  /**
   * Ends the profile's search grants (M12a), then its history skill runs
   * (M14a), then its continue (M16c), then archive reads, then
   * searches (M9a), then the index's window, then the import, then the
   * worker. Resolves with the release of the refusal of new grants, reads,
   * demands and uploads.
   */
  end(profile: string): Promise<() => void>;
}

export function profileDeletionHistory(options: {
  profilesDir: string;
  removals: Pick<RemovalStore, 'countConversations'>;
  /** Absent when imports are not wired: there is then nothing to end. */
  historyImports?: Pick<HistoryImports, 'endProfile' | 'holdUploads' | 'busy'>;
  /**
   * Absent when continues are not wired (M16c). A profile's end cancels its
   * continue (V9): ended before the archive reads, so the build stops before
   * the worker drains. It adds no count.
   */
  historyContinues?: Pick<HistoryContinues, 'hold' | 'endProfile'>;
  /** Absent when archive reads are not wired. */
  historyArchive?: Pick<HistoryArchive, 'end'>;
  /** Absent when the search index is not wired (M8b). */
  historyIndex?: Pick<HistoryIndexService, 'end'>;
  /** Absent when search is not wired (M9a). */
  historySearch?: Pick<HistorySearch, 'end'>;
  /**
   * Absent when search grants are not wired (M12a). Ended first, so a deleted
   * profile leaves no live token, and released last.
   */
  historyGrants?: Pick<HistoryGrants, 'endProfile'>;
  /**
   * Absent when peer grants are not wired (peer agents X10). Ended beside the
   * search grants, so a deleted profile leaves no live peer token, and released
   * last with them.
   */
  peerGrants?: Pick<PeerGrants, 'endProfile'>;
  /**
   * Absent when the history skill installer is not wired (M14a). Ended after
   * the grants, so no skill run holds a file in the profile's folders when
   * they are renamed aside, and released just before them.
   */
  historySkill?: Pick<HistorySkillInstaller, 'endProfile'>;
  /** The counts' walk bounds. Tests shrink them. */
  limits?: HistoryCountLimits;
}): ProfileDeletionHistory {
  return {
    hold: (profile) => {
      const uploads = options.historyImports?.holdUploads(profile) ?? (() => {});
      const continues = options.historyContinues?.hold(profile) ?? (() => {});
      return () => {
        continues();
        uploads();
      };
    },
    counts: async (profile) => {
      const counts = await profileHistoryCounts({
        profilesDir: options.profilesDir,
        profile,
        catalogued: () => options.removals.countConversations(profile),
        ...(options.limits ? { limits: options.limits } : {}),
      });
      // Read after the counts' awaits: an import is history whatever they say.
      return options.historyImports?.busy(profile) ? { ...counts, importing: true } : counts;
    },
    end: async (profile) => {
      // Grants first: every token of the profile dies, and no new one is minted.
      const grants = options.historyGrants
        ? await options.historyGrants.endProfile(profile)
        : () => {};
      let peers = () => {};
      let skill = () => {};
      let continues = () => {};
      let archive = () => {};
      let search = () => {};
      let index = () => {};
      try {
        // Peer grants with them: no peer token of the profile stays live either.
        if (options.peerGrants) peers = await options.peerGrants.endProfile(profile);
        // The skill copies next: no run is left, and none starts, in the profile's accounts.
        if (options.historySkill) skill = await options.historySkill.endProfile(profile);
        // The continue next: its build stops and its folder goes before the
        // reads end and the import's end drains the worker.
        if (options.historyContinues)
          continues = await options.historyContinues.endProfile(profile);
        // Reads next: a rebuild they start needs the worker the import ending then drains.
        if (options.historyArchive) archive = await options.historyArchive.end(profile);
        // Searches before the index's window: none is left to open the index
        // once the window has closed it.
        if (options.historySearch) search = await options.historySearch.end(profile);
        // Then the index's window (M8b): its slice is cancelled and no demand
        // opens another. The import's end drains the worker after the import's
        // own cancel, which closes the index file before the folder is moved.
        // Without imports wired, the index's end drains the worker itself.
        if (options.historyIndex)
          index = await options.historyIndex.end(profile, { worker: !options.historyImports });
        const imports = options.historyImports
          ? await options.historyImports.endProfile(profile)
          : () => {};
        return () => {
          imports();
          index();
          search();
          archive();
          continues();
          skill();
          peers();
          grants();
        };
      } catch (error) {
        index();
        search();
        archive();
        continues();
        skill();
        peers();
        grants();
        throw error;
      }
    },
  };
}

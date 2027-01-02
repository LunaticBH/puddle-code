import { useQuery } from '@tanstack/react-query';
import { historySkillReportSchema, type ProfileSettings } from '@puddle/shared';
import { api } from '../transport/api';

/** One cache entry per profile. `history-skill` is a shared root (window-invalidation.ts, T14). */
export const historySkillReportKey = (profileId: string) => ['history-skill', profileId] as const;

/**
 * The history skill report (fork 94). Read when the Sessions section mounts (each opening), after
 * a settings change in any window that alters it, and after a failed toggle in this window.
 * Never on a timer, on focus or as a retry. Its own reconnect read is off. Like every open query, it is read once
 * more when a stopped host resumes, and after an outage when its last read failed.
 */
export function useHistorySkillReport(profileId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: historySkillReportKey(profileId ?? ''),
    queryFn: async ({ signal }) =>
      historySkillReportSchema.parse(
        await api('GET', `/api/profiles/${profileId}/history-skill`, undefined, signal),
      ),
    enabled: enabled && profileId !== undefined,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

type ReportKeys = Pick<ProfileSettings, 'historySkill' | 'sharedAgentConfig'>;

/**
 * True when a settings change can change the report: either key differs. False when nothing was
 * cached before (contract T26), so a settings sync reaching a window with no cached settings causes
 * no read. The report's own `enabled` check in onSuccess still covers a cached report.
 */
export function historySkillReportStale(
  before: ReportKeys | undefined,
  after: ReportKeys,
): boolean {
  if (before === undefined) return false;
  return (
    before.historySkill !== after.historySkill ||
    before.sharedAgentConfig !== after.sharedAgentConfig
  );
}

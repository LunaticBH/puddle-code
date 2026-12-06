import { useQuery } from '@tanstack/react-query';
import { profileParitySchema } from '@puddle/shared';
import { api } from '../transport/api';

/** One cache entry per (profile, agent), shared by the Settings panel and the move dialog. */
export const parityQueryKey = (profileId: string, agent: string) =>
  ['profile-parity', profileId, agent] as const;

/**
 * The parity report of one (profile, agent) (28.44). Each read starts the agent's login
 * check, and its usage probe at most every five minutes, for every account. So it is read
 * only while `enabled` (the panel is open, or the move dialog is showing) and on an explicit
 * refetch: no polling, no read on focus or reconnect, no retry. A minute of staleness lets
 * the panel and repeated move dialogs share one read.
 */
export function useProfileParity(
  profileId: string | undefined,
  agent: string | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: parityQueryKey(profileId ?? '', agent ?? ''),
    queryFn: async ({ signal }) =>
      profileParitySchema.parse(
        await api(
          'GET',
          `/api/profiles/${profileId}/parity?agent=${encodeURIComponent(agent ?? '')}`,
          undefined,
          signal,
        ),
      ),
    enabled: enabled && profileId !== undefined && agent !== undefined,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

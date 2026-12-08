import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';
import { profileParitySchema, type ProfileParity } from '@puddle/shared';
import { api } from '../transport/api';

/** One cache entry per (profile, agent), shared by the Settings panel and the move dialog. */
export const parityQueryKey = (profileId: string, agent: string) =>
  ['profile-parity', profileId, agent] as const;

/**
 * Marks a profile's parity reports stale after a login, an account added or deleted, or a
 * profile settings change, without reading them: each read starts the agent for every
 * account. The next opening of the panel or the move dialog reads afresh. Without a profile
 * (a delete that only knows the account id) every profile's reports are marked.
 */
export function markProfileParityStale(client: QueryClient, profileId?: string): Promise<void> {
  return client.invalidateQueries({
    queryKey: profileId === undefined ? ['profile-parity'] : ['profile-parity', profileId],
    refetchType: 'none',
  });
}

/**
 * The parity report of one (profile, agent) as the cache holds it, never read: the move dialog
 * shows the target's capacity only when the report is already there (roadmap responsiveness
 * L5), since a read starts the agent for every account.
 */
export function useCachedProfileParity(profileId: string | undefined, agent: string | undefined) {
  return useQuery<ProfileParity>({
    queryKey: parityQueryKey(profileId ?? '', agent ?? ''),
    queryFn: skipToken,
  });
}

/**
 * The parity report of one (profile, agent) (28.44). Each read starts the agent's login
 * check at most once a minute, and its usage probe at most every five minutes, for every
 * account. Owner actions fold their reply into this report rather than reading it. So it is read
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

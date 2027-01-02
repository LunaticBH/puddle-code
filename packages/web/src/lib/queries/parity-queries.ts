import { useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient, type QueryClient, type QueryState } from '@tanstack/react-query';
import { profileParitySchema, type ProfileParity } from '@puddle/shared';
import { api } from '../transport/api';

/** One cache entry per (profile, agent), shared by the Settings panel and the move dialog. */
export const parityQueryKey = (profileId: string, agent: string) =>
  ['profile-parity', profileId, agent] as const;

/** How long a parity report counts as current, and how long the panel's read is shared. */
export const PARITY_CURRENT_MS = 60_000;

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
 * The cached report only while it is current: not marked stale by a login or an account
 * change, and read less than a minute before `now`. Anything older could say an account that
 * has since logged in is not logged in, so the move dialog shows nothing rather than that.
 */
export function currentParityReport(
  state: QueryState<ProfileParity> | undefined,
  now: number,
): ProfileParity | undefined {
  if (!state || state.data === undefined || state.isInvalidated) return undefined;
  return now - state.dataUpdatedAt < PARITY_CURRENT_MS ? state.data : undefined;
}

/**
 * The parity report of one (profile, agent) as the cache holds it, never read: the move dialog
 * shows the target's capacity only when a current report is already there (roadmap
 * responsiveness L5), since a read starts the agent for every account. It follows the cache
 * entry, so a login while the dialog is open removes the capacity at once.
 */
export function useCachedProfileParity(
  profileId: string | undefined,
  agent: string | undefined,
): ProfileParity | undefined {
  const client = useQueryClient();
  const [openedAt] = useState(() => Date.now());
  const key = parityQueryKey(profileId ?? '', agent ?? '');
  const state = useSyncExternalStore(
    (notify) => client.getQueryCache().subscribe(notify),
    () => client.getQueryState<ProfileParity>(key),
  );
  return currentParityReport(state, openedAt);
}

/**
 * The parity report of one (profile, agent) (fork 54). Each read starts the agent's login
 * check at most once a minute, and its usage probe at most every five minutes, for every
 * account. Owner actions fold their reply into this report rather than reading it. So it is read
 * only while `enabled` (the panel is open) and on an explicit refetch: no polling, no read on
 * focus or reconnect, no retry. For a minute the panel's reopenings and the move dialog share
 * its read, and the move dialog never reads one itself.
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
    staleTime: PARITY_CURRENT_MS,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

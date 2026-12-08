import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  frontendShutdownAcceptedSchema,
  frontendShutdownProgressSchema,
  frontendShutdownReviewSchema,
  frontendStatusSchema,
  type FrontendShutdownPost,
} from '@puddle/shared';
import { api } from '../../lib/transport/api';
import { browserTransport } from '../../lib/transport/browser-transport';
import { useDaemonVersion } from '../../lib/queries/queries';
import { finalPhase } from './progress';
import { shutdownOffered } from './offer';
import { useHostStopped } from './stopped';

/** The UI preview serves its own fixtures for these local frontend routes. */
export const localFrontend = () => !browserTransport() || import.meta.env.MODE === 'ui-preview';

export const frontendStatusKey = ['frontend-status'] as const;

/**
 * This window's own frontend status: its Shut down capability. Read once, and again only
 * after the socket reconnects (`ShutdownHost`). Never polled.
 */
export function useFrontendStatus(enabled = true) {
  return useQuery({
    queryKey: frontendStatusKey,
    queryFn: async ({ signal }) =>
      frontendStatusSchema.parse(await api('GET', '/frontend/status', undefined, signal)),
    enabled: enabled && localFrontend(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/** Whether this window offers Shut down (2.2). Every entry asks the same question. */
export function useShutdownOffered(): boolean {
  const local = localFrontend();
  const protocol = useDaemonVersion().data?.protocol;
  const status = useFrontendStatus(local);
  const stopped = useHostStopped().phase === 'stopped';
  return shutdownOffered({ remote: !local, protocol, status: status.data, stopped });
}

const reviewKey = ['host-shutdown', 'review'] as const;
const attemptKey = (attempt: string | null) => ['host-shutdown', 'attempt', attempt] as const;
const mutationKey = ['host-shutdown', 'action'] as const;

/** The dialog's one read. Fresh for each opening: no cache, no retry. */
export function useShutdownReview(enabled: boolean) {
  return useQuery({
    queryKey: reviewKey,
    queryFn: async ({ signal }) =>
      frontendShutdownReviewSchema.parse(await api('GET', '/frontend/shutdown', undefined, signal)),
    enabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    // A fresh review only on request: Check again, Shut down again or a changed answer.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/**
 * The attempt's progress, read once a second while the dialog shows it and the attempt has
 * not ended. That is the only polling, and it reads the frontend's memory, not the host.
 */
export function useShutdownProgress(attempt: string | null, open: boolean) {
  return useQuery({
    queryKey: attemptKey(attempt),
    queryFn: async ({ signal }) =>
      frontendShutdownProgressSchema.parse(
        await api('GET', `/frontend/shutdown?attempt=${attempt}`, undefined, signal),
      ),
    enabled: open && attempt !== null,
    // The daemon stops during the attempt: the frontend's memory answers regardless.
    networkMode: 'always',
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (query) =>
      query.state.error || (query.state.data && finalPhase(query.state.data.phase)) ? false : 1000,
  });
}

/** Shut down and "Cancel the earlier shut down". Never retried, never queued for reconnect. */
export function useShutdownAction() {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationKey,
    retry: false,
    networkMode: 'always',
    mutationFn: async (body: FrontendShutdownPost) =>
      frontendShutdownAcceptedSchema.parse(await api('POST', '/frontend/shutdown', body)),
    onSettled: async (_data, _error, body) => {
      // An abandon changes what the next review finds. A stop is followed by its attempt.
      if ('abandon' in body) await client.invalidateQueries({ queryKey: reviewKey });
    },
  });
  return {
    ...mutation,
    /** A synchronous check also catches a double click before React renders again. */
    act: (body: FrontendShutdownPost, options?: Parameters<typeof mutation.mutate>[1]) => {
      if (!client.isMutating({ mutationKey })) mutation.mutate(body, options);
    },
  };
}

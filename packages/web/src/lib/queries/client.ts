import { MutationCache, QueryClient } from '@tanstack/react-query';
import { toastError } from '../transport/errors';

/**
 * Shared by React providers and native commands arriving before their children mount.
 * A return to the window reads nothing by default (roadmap responsiveness D5): events and
 * invalidations keep most queries current, polled ones catch up in `poll-focus.ts`, and a
 * query opts in to `refetchOnWindowFocus` by name only when nothing else tells it of a change.
 */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 5_000, refetchOnWindowFocus: false } },
  // Local handlers may add context; toastError collapses duplicate reports.
  mutationCache: new MutationCache({ onError: (error) => toastError(error) }),
});

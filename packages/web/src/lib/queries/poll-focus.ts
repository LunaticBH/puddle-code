import { focusManager, onlineManager, type Query, type QueryClient } from '@tanstack/react-query';
import { requestTiming } from '../transport/request-timing';
import { queryClient } from './client';

/**
 * Focus-aware polling. TanStack's focusManager pauses refetch intervals only
 * when the document is HIDDEN (`visibilityState`), so a window that is visible
 * but not focused — puddle sitting beside the editor, the normal laptop-idle
 * case — polls at full rate forever. That is a real battery cost: every tick
 * is a daemon round-trip (and for ports, an `lsof` on the host).
 *
 * The compromise: while the window is unfocused, intervals stretch by
 * `UNFOCUSED_FACTOR` instead of stopping (the frontend stays truthful, just
 * slower), or stop for a poll that matters only to someone looking
 * (`focusOnlyInterval`). The away rate applies as the window goes. A refocus
 * snaps back at once: every polled query whose focused
 * interval has run out reads again, and the others restart their timer at the
 * focused rate. Nothing else reads on focus (roadmap responsiveness D5): the
 * query client's default is `refetchOnWindowFocus: false`, and a query opts in
 * by name only when no event or invalidation keeps it current. The window
 * `focus` event still reaches the focusManager so those opt-ins see a return
 * from another application, not only from a hidden tab. Becoming visible again
 * counts as a return too.
 */

const UNFOCUSED_FACTOR = 12;

let windowFocused = typeof document !== 'undefined' ? document.hasFocus() : true;

export type PollCatchUp = 'refetch' | 'retime' | 'none';

/**
 * What a polled query does when the window comes back. One that is not polled
 * (no positive interval), disabled or already reading does nothing. One whose
 * last answer is at least its focused interval old reads at once. Any other
 * restarts its timer, so a stretched interval never outlives the return.
 */
export function pollCatchUp(
  poll: { interval: unknown; enabled: boolean; fetching: boolean; updatedAt: number },
  now: number,
): PollCatchUp {
  const { interval } = poll;
  if (!poll.enabled || typeof interval !== 'number' || !Number.isFinite(interval)) return 'none';
  if (interval <= 0 || poll.fetching) return 'none';
  return now - poll.updatedAt >= interval ? 'refetch' : 'retime';
}

function observerPoll(
  query: Query,
  observer: Query['observers'][number],
  now: number,
): PollCatchUp {
  const { enabled, refetchInterval } = observer.options;
  return pollCatchUp(
    {
      interval:
        typeof refetchInterval === 'function'
          ? (refetchInterval as (query: Query) => unknown)(query)
          : refetchInterval,
      enabled:
        (typeof enabled === 'function'
          ? (enabled as (query: Query) => unknown)(query)
          : enabled) !== false,
      fetching: query.state.fetchStatus === 'fetching',
      updatedAt: Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt),
    },
    now,
  );
}

/**
 * Brings every polled query of `client` back to its focused rate. Queries with
 * no interval are never touched, so a return reads only what polls by name. A
 * client held offline (a window showing Puddle stopped) is left alone.
 */
export function catchUpPolling(client: QueryClient, now: number): void {
  if (!onlineManager.isOnline()) return;
  for (const query of client.getQueryCache().getAll()) {
    for (const observer of query.observers) {
      const step = observerPoll(query, observer, now);
      if (step === 'none') continue;
      // Re-applying the same options recomputes the interval and starts a fresh timer.
      if (step === 'retime') observer.setOptions(observer.options);
      else void observer.refetch({ cancelRefetch: false });
      break;
    }
  }
}

/**
 * Applies the away rate as the window goes, rather than one focused tick later:
 * every query whose interval depends on focus restarts its timer at the rate it
 * computes now. Fixed intervals are left alone.
 */
export function relaxPolling(client: QueryClient): void {
  for (const query of client.getQueryCache().getAll()) {
    for (const observer of query.observers) {
      if (typeof observer.options.refetchInterval === 'function')
        observer.setOptions(observer.options);
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    windowFocused = true;
    catchUpPolling(queryClient, Date.now());
  });
  window.addEventListener('blur', () => {
    windowFocused = false;
    relaxPolling(queryClient);
  });
  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') catchUpPolling(queryClient, Date.now());
  });

  // Have refocus (not just tab-visibility) count as a focus event for the
  // queries that opted in. `setFocused(undefined)` keeps `isFocused()` on its
  // visibility-based default — blur must NOT stop interval polling, only
  // stretch it.
  focusManager.setEventListener((setFocused) => {
    const onFocusish = () => setFocused(undefined);
    window.addEventListener('visibilitychange', onFocusish, false);
    window.addEventListener('focus', onFocusish, false);
    return () => {
      window.removeEventListener('visibilitychange', onFocusish);
      window.removeEventListener('focus', onFocusish);
    };
  });
}

/**
 * A `refetchInterval` that runs at `focusedMs` while the window has focus and
 * `UNFOCUSED_FACTOR`× slower while it doesn't. Hidden-tab behaviour is
 * unchanged (`refetchIntervalInBackground` still decides that). Slow host reads
 * add a bounded interval floor so polling leaves capacity for terminal traffic.
 */
export function focusAwareInterval(focusedMs: number): () => number {
  return () => requestTiming.interval(awayInterval(focusedMs, windowFocused, 'stretch'));
}

/**
 * A `refetchInterval` that runs at `focusedMs` only while the window has focus
 * and stops while it doesn't. A return reads at once when `focusedMs` has run
 * out since the last answer (`catchUpPolling`).
 */
export function focusOnlyInterval(focusedMs: number): () => number | false {
  return () => {
    const interval = awayInterval(focusedMs, windowFocused, 'stop');
    return interval === false ? false : requestTiming.interval(interval);
  };
}

/** The interval to poll at: the focused rate, or away from the window stretched or stopped. */
export function awayInterval(focusedMs: number, focused: boolean, away: 'stretch'): number;
export function awayInterval(focusedMs: number, focused: boolean, away: 'stop'): number | false;
export function awayInterval(
  focusedMs: number,
  focused: boolean,
  away: 'stretch' | 'stop',
): number | false {
  if (focused) return focusedMs;
  return away === 'stretch' ? focusedMs * UNFOCUSED_FACTOR : false;
}

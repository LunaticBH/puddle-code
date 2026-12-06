import type { Account } from '@puddle/shared';
import type {
  AgentAdapter,
  LiveRateLimitWindow,
  LiveRateLimits,
  SubscriptionUsageWindow,
} from '../adapter.js';

/**
 * Live account checks shared by continue target selection
 * (`sessions/migration/target.ts`) and the profile parity check
 * (`accounts/parity.ts`), so both read login and capacity the same way.
 * Callers apply the account's transcript retention floor before any check that
 * starts the agent (SPEC §5).
 */

/** A live report older than this is not used. */
export const SNAPSHOT_FRESH_MS = 10 * 60_000;
/** Live checks running at once, each a short agent process. */
export const CHECK_CONCURRENCY = 4;
/** Clock skew tolerated before a report dated in the future is distrusted. */
const FUTURE_SKEW_MS = 60_000;

/**
 * The live login check: the adapter's `checkSubscriptionLogin`, which ignores
 * API credentials in the daemon's environment, or `checkLoggedIn` when it has
 * none. Null when the adapter has neither. The stored flag is not consulted.
 */
export async function liveLoginCheck(
  adapter: AgentAdapter,
  account: Account,
): Promise<boolean | null> {
  if (adapter.checkSubscriptionLogin) return adapter.checkSubscriptionLogin(account);
  if (adapter.checkLoggedIn) return adapter.checkLoggedIn(account);
  return null;
}

/** The report's windows, or null when it is stale, from the future or past a reset. */
export function freshLiveWindows(
  report: LiveRateLimits | null,
  now: number,
): LiveRateLimitWindow[] | null {
  if (!report || report.windows.length === 0) return null;
  const captured = Date.parse(report.captured_at);
  if (!Number.isFinite(captured) || captured > now + FUTURE_SKEW_MS) return null;
  if (now - captured > SNAPSHOT_FRESH_MS) return null;
  for (const window of report.windows) {
    if (window.resets_at === null) continue;
    const resets = Date.parse(window.resets_at);
    if (!Number.isFinite(resets) || resets <= now) return null;
  }
  return report.windows;
}

export interface Capacity {
  /** The largest used percentage across every known window. */
  maxUsed: number;
  /** The smallest remaining percentage, `100 - maxUsed`, never below 0. */
  remaining: number;
  source: 'live_report' | 'usage' | 'both';
}

/**
 * Every window from both sources counts, so the lower capacity wins: a fresh
 * live report says only when the helper last ran, not when the agent last
 * heard from its API. Null when no window is known.
 */
export function capacityOf(
  live: readonly LiveRateLimitWindow[] | null,
  probed: readonly SubscriptionUsageWindow[] | null,
): Capacity | null {
  const used = [...(live ?? []), ...(probed ?? [])].map((window) => window.used_percentage);
  if (used.length === 0) return null;
  const maxUsed = Math.max(...used);
  const source = live?.length ? (probed?.length ? 'both' : 'live_report') : 'usage';
  return { maxUsed, remaining: Math.max(0, 100 - maxUsed), source };
}

/** Runs `run` over `items` with at most `limit` at once, keeping their order. */
export async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** An error's kind for a log line. The message is never logged: it may hold command output. */
export function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

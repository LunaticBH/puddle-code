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
 * starts the agent (SPEC §5). Target selection counts the windows of the
 * session's model (K19), and knows none from the live report alone where a
 * window can hold one model (`sessionCapacity`). Parity has no session, so
 * every window counts there, and it reads `capacityOf` as before.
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
  /** The largest used percentage across every window that counts. */
  maxUsed: number;
  /** The smallest remaining percentage, `100 - maxUsed`, never below 0. */
  remaining: number;
  source: 'live_report' | 'usage' | 'both';
}

/** Which windows count, by key (K19). */
export type WindowFilter = (key: string) => boolean;

/** Every window counts: no session, or a session whose model cannot be read. */
export const EVERY_WINDOW: WindowFilter = () => true;

/**
 * The family of the model a session runs, from its stored choice: the model
 * a switch passes to the other account. Null without a choice (the account's
 * own default, which Puddle cannot read), for a name the adapter cannot place
 * and for an adapter without usage scopes.
 */
export function modelFamilyOf(
  adapter: Pick<AgentAdapter, 'usageScopes'>,
  model: string | null | undefined,
): string | null {
  if (!model || !adapter.usageScopes) return null;
  try {
    return adapter.usageScopes.modelFamily(model);
  } catch {
    return null;
  }
}

/**
 * The family whose windows count for a limited session (K19): its stored
 * model's, unless the limit names another model. That happens when the model
 * was changed in the terminal, which Puddle does not see, so every window
 * counts then (null). A limit that names no model, or one the adapter cannot
 * place, changes nothing. A limit alone never names the family: without a
 * stored model the switch runs the other account's own default.
 */
export function sessionFamily(
  adapter: Pick<AgentAdapter, 'usageScopes'>,
  model: string | null | undefined,
  limitModel: string | null | undefined,
): string | null {
  const family = modelFamilyOf(adapter, model);
  if (family === null) return null;
  const named = modelFamilyOf(adapter, limitModel);
  return named === null || named === family ? family : null;
}

/** A family's name for people ("Haiku"), or the family word itself when the adapter fails. */
export function familyName(adapter: Pick<AgentAdapter, 'usageScopes'>, family: string): string {
  try {
    return adapter.usageScopes?.familyLabel(family) ?? family;
  } catch {
    return family;
  }
}

/**
 * The windows that apply to a session of `family`: the windows of every model
 * and its family's own. With no family every window counts, and so does a
 * window whose scope the adapter cannot give, so an unknown key can only lower
 * the capacity, never raise it.
 */
export function windowsFor(
  adapter: Pick<AgentAdapter, 'usageScopes'>,
  family: string | null,
): WindowFilter {
  const scopes = adapter.usageScopes;
  if (family === null || !scopes) return EVERY_WINDOW;
  return (key) => {
    let scope: string | null;
    try {
      scope = scopes.windowFamily(key);
    } catch {
      return true;
    }
    return scope === null || scope === family;
  };
}

/**
 * Every window from both sources that `applies` keeps counts, so the lower
 * capacity wins: a fresh live report says only when the helper last ran, not
 * when the agent last heard from its API. Null when no such window is known.
 */
export function capacityOf(
  live: readonly LiveRateLimitWindow[] | null,
  probed: readonly SubscriptionUsageWindow[] | null,
  applies: WindowFilter = EVERY_WINDOW,
): Capacity | null {
  const counted = {
    live: (live ?? []).filter((window) => applies(window.key)),
    probed: (probed ?? []).filter((window) => applies(window.key)),
  };
  const used = [...counted.live, ...counted.probed].map((window) => window.used_percentage);
  if (used.length === 0) return null;
  const maxUsed = Math.max(...used);
  const source = counted.live.length ? (counted.probed.length ? 'both' : 'live_report') : 'usage';
  return { maxUsed, remaining: Math.max(0, 100 - maxUsed), source };
}

/**
 * A session's capacity on one account (K19 review): `capacityOf`, unless the
 * adapter places windows in model families and its usage reader gave no
 * answer. Those model windows (Claude's `week-fable`) come only from the
 * reader, since the live report holds the whole account's windows. Counted
 * alone, the live report would read an account whose model window is full as
 * able to run that model, so the capacity is unknown then, whatever the
 * session's family. Without scopes every window holds every model, and the
 * live report alone still answers.
 */
export function sessionCapacity(
  adapter: Pick<AgentAdapter, 'usageScopes'>,
  live: readonly LiveRateLimitWindow[] | null,
  probed: readonly SubscriptionUsageWindow[] | null,
  applies: WindowFilter,
): Capacity | null {
  if (adapter.usageScopes && probed === null) return null;
  return capacityOf(live, probed, applies);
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

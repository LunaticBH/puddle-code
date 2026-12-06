import type { Account } from '@puddle/shared';
import type { AgentAdapter, LiveRateLimits } from '../../agents/adapter.js';
import { isBinaryAvailable } from '../../agents/binary.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import { applyRetentionFloorLogged } from '../../agents/accounts/retention.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { RuntimeLimitStore } from '../../db/stores/runtime-limits.js';
import type { PuddlePaths } from '../../paths.js';

/**
 * Target selection for auto-continue (SPEC §5, "Auto-continue"): which other
 * account of the same profile and agent a limited session should continue on.
 *
 * A candidate needs a live login check and known usage. Its capacity is the
 * smallest remaining percentage across every window known for it, and the
 * candidate whose smallest value is largest wins. Unknown usage is excluded,
 * so the answer fails closed: no target rather than a guess.
 *
 * Usage comes from the agent's live report (the status line) when it is under
 * ten minutes old and no window in it has passed its reset, and from the
 * agent's own `/usage` probe. When both answer, every window from both counts,
 * so the lower capacity wins. A fresh report says only when the helper last
 * ran, not when the agent last heard from its API, and another session on the
 * account may have used more since (roadmap Deviations, P13).
 *
 * Nothing here writes the stored login flag: a missing binary reads as logged
 * out, so this module checks the binary first and reports, never corrects.
 */

/** A live report older than this is not used. */
export const SNAPSHOT_FRESH_MS = 10 * 60_000;
/** An account that recorded a limit this recently is not a target... */
export const RECENT_LIMIT_MS = 60 * 60_000;
/** ...unless every known window now reads below this percentage used. */
export const RECENT_LIMIT_MAX_USED = 90;
/** Live checks running at once, each a short agent process. */
const CHECK_CONCURRENCY = 4;
/** Clock skew tolerated before a report dated in the future is distrusted. */
const FUTURE_SKEW_MS = 60_000;

export type ContinueCandidateOutcome =
  | 'selected'
  | 'eligible'
  | 'logged_out'
  | 'retention_unconfirmed'
  | 'usage_unknown'
  | 'check_failed'
  | 'exhausted'
  | 'recently_limited';

export interface ContinueCandidate {
  account_id: number;
  outcome: ContinueCandidateOutcome;
  /** Smallest remaining percentage across the known windows, or null when unknown. */
  remaining_percentage: number | null;
  /** `live_report` is the adapter's `liveRateLimits`, `usage` its `subscriptionUsage`. */
  usage_source: 'live_report' | 'usage' | 'both' | null;
}

export interface ContinueTargetSelection {
  target: ContinueCandidate | null;
  reason: 'selected' | 'not_installed' | 'no_candidates' | 'no_eligible';
  /** Every other account of the profile and agent, in account order. */
  candidates: ContinueCandidate[];
}

export interface ContinueTargetDeps {
  accounts: Pick<AccountStore, 'get' | 'list'>;
  adapters: Pick<AdapterRegistry, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  limits: Pick<RuntimeLimitStore, 'accountsLimitedSince'>;
  paths: Pick<PuddlePaths, 'profilesDir'>;
  now?: () => number;
}

export async function selectContinueTarget(
  deps: ContinueTargetDeps,
  sourceAccountId: number,
): Promise<ContinueTargetSelection> {
  const source = deps.accounts.get(sourceAccountId);
  const others = deps.accounts
    .list(source.profile_id)
    .filter((account) => account.agent_type === source.agent_type && account.id !== source.id);
  if (others.length === 0) return { target: null, reason: 'no_candidates', candidates: [] };
  const adapter = deps.adapters.get(source.agent_type);
  if (!isBinaryAvailable(adapter)) return { target: null, reason: 'not_installed', candidates: [] };

  const now = deps.now?.() ?? Date.now();
  const recentlyLimited = deps.limits.accountsLimitedSince(
    source.profile_id,
    new Date(now - RECENT_LIMIT_MS).toISOString(),
  );
  const { transcriptRetentionDays } = deps.profiles.getSettings(source.profile_id);
  const candidates = await mapBounded(others, CHECK_CONCURRENCY, async (account) => {
    try {
      return await evaluate(deps, adapter, account, {
        now,
        recentlyLimited: recentlyLimited.has(account.id),
        retentionDays: transcriptRetentionDays,
      });
    } catch (error) {
      // Adapter hooks may throw. That candidate fails closed and the others
      // still answer. The message is not logged: it may hold command output.
      const kind = error instanceof Error ? error.name : typeof error;
      console.warn(`account ${account.id}: continue target check failed (${kind})`);
      return {
        account_id: account.id,
        outcome: 'check_failed',
        remaining_percentage: null,
        usage_source: null,
      } satisfies ContinueCandidate;
    }
  });

  let best: ContinueCandidate | null = null;
  for (const candidate of candidates) {
    if (candidate.outcome !== 'eligible') continue;
    if (!best || candidate.remaining_percentage! > best.remaining_percentage!) best = candidate;
  }
  if (!best) return { target: null, reason: 'no_eligible', candidates };
  best.outcome = 'selected';
  return { target: best, reason: 'selected', candidates };
}

async function evaluate(
  deps: ContinueTargetDeps,
  adapter: AgentAdapter,
  account: Account,
  context: { now: number; recentlyLimited: boolean; retentionDays: number },
): Promise<ContinueCandidate> {
  const result = (
    outcome: ContinueCandidateOutcome,
    remaining: number | null = null,
    source: ContinueCandidate['usage_source'] = null,
  ): ContinueCandidate => ({
    account_id: account.id,
    outcome,
    remaining_percentage: remaining,
    usage_source: source,
  });

  // Any start of the agent in this directory, the login check included, may
  // start its transcript sweep, so the floor must hold first.
  if (!applyRetentionFloorLogged(deps.paths, adapter, account, context.retentionDays))
    return result('retention_unconfirmed');
  // A live check only: a stored flag can be stale, and no check means unknown.
  if (!adapter.checkLoggedIn || !(await adapter.checkLoggedIn(account)))
    return result('logged_out');

  const live = freshWindows(adapter.liveRateLimits?.(account) ?? null, context.now);
  const probed = (await adapter.subscriptionUsage?.(account)) ?? null;
  const used = [...(live ?? []), ...(probed ?? [])].map((window) => window.used_percentage);
  if (used.length === 0) return result('usage_unknown');
  const source = live?.length ? (probed?.length ? 'both' : 'live_report') : 'usage';
  const remaining = Math.max(0, 100 - Math.max(...used));
  if (remaining <= 0) return result('exhausted', remaining, source);
  if (context.recentlyLimited && Math.max(...used) >= RECENT_LIMIT_MAX_USED)
    return result('recently_limited', remaining, source);
  return result('eligible', remaining, source);
}

/** The report's windows, or null when it is stale, from the future or past a reset. */
function freshWindows(report: LiveRateLimits | null, now: number) {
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

async function mapBounded<T, R>(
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

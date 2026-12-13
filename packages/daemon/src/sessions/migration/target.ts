import type { Account, AgentModel } from '@puddle/shared';
import type { AgentAdapter } from '../../agents/adapter.js';
import {
  CHECK_CONCURRENCY,
  errorKind,
  freshLiveWindows,
  liveLoginCheck,
  familyName,
  mapBounded,
  sessionCapacity,
  sessionFamily,
  windowsFor,
  type WindowFilter,
} from '../../agents/accounts/account-checks.js';
import { isBinaryAvailable } from '../../agents/binary.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import { applyRetentionFloorLogged } from '../../agents/accounts/retention.js';
import { skipPermitted } from '../skip-permissions.js';
import type { FolderTrustOutlook } from './folder-trust.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { RuntimeLimitStore } from '../../db/stores/runtime-limits.js';
import type { PuddlePaths } from '../../paths.js';

/**
 * Target selection for auto-continue (SPEC §5, "Auto-continue"): which other
 * account of the same profile and agent a limited session should continue on.
 *
 * A candidate needs a live login check and known usage. Its capacity is the
 * smallest remaining percentage across the windows known for it that apply to
 * the session's model, and the candidate whose smallest value is largest wins.
 * Unknown usage is excluded, so the answer fails closed: no target rather than
 * a guess.
 *
 * Which windows apply (K19): those of every model, and those the adapter names
 * for the family of the session's stored model, which is the model the switch
 * passes to the other account. A session without a stored model runs each
 * account's own default, which Puddle cannot read, so every window counts for
 * it, as for a model or a window the adapter cannot place, and when the limit
 * names another model than the stored one (`sessionFamily`). The recent limit
 * rule reads the same windows. Model windows come only from the usage reader
 * (`subscriptionUsage`): for an adapter with scopes, a reader that answers
 * nothing leaves the usage unknown, however fresh the live report, which holds
 * the whole account's windows only (K19 review, `sessionCapacity`).
 *
 * The login check and the capacity rule are shared with the profile parity
 * check (`agents/accounts/account-checks.ts`). The login check ignores API
 * credentials in the daemon's environment where the adapter can (D9).
 *
 * Nothing here writes the stored login flag: a missing binary reads as logged
 * out, so this module checks the binary first and reports, never corrects.
 *
 * A session that runs without permission prompts continues only on an account
 * that would run it the same way (K12): the others read `prompts` before any
 * check starts the agent there, and with no target left the answer is
 * `no_unattended`. Nothing here turns the skip on for an account.
 *
 * Given the session's folder, an account whose agent would stop at its folder
 * trust question is no candidate either (`folder_trust`), read before any check
 * starts the agent there, and with no target left the answer is `no_trusted`
 * when that question left out every account, `no_trusted_capacity` when some
 * were left out for capacity or a failed check instead (SPEC §5, "Folder trust").
 */

export { SNAPSHOT_FRESH_MS } from '../../agents/accounts/account-checks.js';
/** An account that recorded a limit this recently is not a target... */
export const RECENT_LIMIT_MS = 60 * 60_000;
/** ...unless every known window of the session's model now reads below this percentage used. */
export const RECENT_LIMIT_MAX_USED = 90;

export type ContinueCandidateOutcome =
  | 'selected'
  | 'eligible'
  | 'logged_out'
  | 'retention_unconfirmed'
  | 'usage_unknown'
  | 'check_failed'
  | 'exhausted'
  | 'recently_limited'
  /** The session runs without permission prompts, and this account would ask. */
  | 'prompts'
  /** The agent here would stop at its folder trust question (SPEC §5, "Folder trust"). */
  | 'folder_trust';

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
  reason:
    | 'selected'
    | 'not_installed'
    | 'no_candidates'
    | 'no_eligible'
    | 'no_unattended'
    /** Every other account would ask to trust the folder. */
    | 'no_trusted'
    /** Some would ask to trust the folder, and the others had no capacity or failed a check. */
    | 'no_trusted_capacity';
  /** Every other account of the profile and agent, in account order. */
  candidates: ContinueCandidate[];
  /**
   * The model family whose windows counted, as a name for people ("Haiku").
   * Absent when every window counted.
   */
  model?: string;
}

export interface ContinueTargetDeps {
  accounts: Pick<AccountStore, 'get' | 'list'>;
  adapters: Pick<AdapterRegistry, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  limits: Pick<RuntimeLimitStore, 'accountsLimitedSince'>;
  paths: Pick<PuddlePaths, 'profilesDir'>;
  /**
   * What a switch from `source` to `target` would do about the agent's folder
   * trust question for `folder` (`folder-trust.ts`). Absent → never asked.
   */
  folderTrust?(source: Account, target: Account, folder: string): FolderTrustOutlook | null;
  now?: () => number;
}

export interface ContinueTargetOptions {
  /**
   * The limited session runs without permission prompts (its stored flag, which
   * every launch writes back as it used it). Only accounts that would run it
   * the same way are candidates.
   */
  skipPermissions?: boolean;
  /**
   * The limited session's folder. An account whose agent would ask whether to
   * trust it is no candidate: the continued turn would stop at that question
   * with nobody there. A question that cannot be read counts as asked.
   */
  folder?: string;
  /**
   * The limited session's stored model (K19), the one a switch passes on.
   * Only windows that apply to its family count. Absent or null: every window.
   */
  model?: AgentModel | null;
  /** The model the limit's text named ("Fable"), when it named one. */
  limitModel?: string | null;
  /**
   * A reset that has passed, in ms (K13 review). A usage reading whose last
   * read ended before it is dropped and read again, once: the usage reader
   * keeps a success or a failure for minutes, and one from before the reset
   * says nothing about the window that reset.
   */
  freshAfter?: number;
}

export async function selectContinueTarget(
  deps: ContinueTargetDeps,
  sourceAccountId: number,
  options: ContinueTargetOptions = {},
): Promise<ContinueTargetSelection> {
  const source = deps.accounts.get(sourceAccountId);
  const others = deps.accounts
    .list(source.profile_id)
    .filter((account) => account.agent_type === source.agent_type && account.id !== source.id);
  if (others.length === 0) return { target: null, reason: 'no_candidates', candidates: [] };
  const adapter = deps.adapters.get(source.agent_type);
  if (!isBinaryAvailable(adapter)) return { target: null, reason: 'not_installed', candidates: [] };
  const family = sessionFamily(adapter, options.model, options.limitModel);
  const applies = windowsFor(adapter, family);
  const model = family === null ? {} : { model: familyName(adapter, family) };

  const now = deps.now?.() ?? Date.now();
  const recentlyLimited = deps.limits.accountsLimitedSince(
    source.profile_id,
    new Date(now - RECENT_LIMIT_MS).toISOString(),
  );
  const settings = deps.profiles.getSettings(source.profile_id);
  const candidates = await mapBounded(others, CHECK_CONCURRENCY, async (account) => {
    // Before any check: the login check and /usage start the agent there.
    if (options.skipPermissions && !skipPermitted(adapter, settings, account))
      return {
        account_id: account.id,
        outcome: 'prompts',
        remaining_percentage: null,
        usage_source: null,
      } satisfies ContinueCandidate;
    // Also before any check, and a bounded read of one value of the account's
    // agent files: an account whose answer cannot reach it would ask.
    if (
      options.folder !== undefined &&
      deps.folderTrust &&
      folderTrustAsks(deps, source, account, options.folder)
    )
      return {
        account_id: account.id,
        outcome: 'folder_trust',
        remaining_percentage: null,
        usage_source: null,
      } satisfies ContinueCandidate;
    try {
      return await evaluate(deps, adapter, account, {
        now,
        recentlyLimited: recentlyLimited.has(account.id),
        retentionDays: settings.transcriptRetentionDays,
        applies,
        freshAfter: options.freshAfter,
      });
    } catch (error) {
      // Adapter hooks may throw. That candidate fails closed and the others
      // still answer. The message is not logged: it may hold command output.
      console.warn(`account ${account.id}: continue target check failed (${errorKind(error)})`);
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
  if (!best) {
    // Named whenever the permission mode left an account out, which the
    // ordinary reason ("no account with capacity") would not explain.
    const prompted = candidates.some((candidate) => candidate.outcome === 'prompts');
    // `no_trusted` only when the folder trust question left out every other
    // account: one left out for capacity or a failed check is named too (K16 review).
    const asked = candidates.filter((candidate) => candidate.outcome === 'folder_trust').length;
    return {
      target: null,
      reason: prompted
        ? 'no_unattended'
        : asked === 0
          ? 'no_eligible'
          : asked === candidates.length
            ? 'no_trusted'
            : 'no_trusted_capacity',
      candidates,
      ...model,
    };
  }
  best.outcome = 'selected';
  return { target: best, reason: 'selected', candidates, ...model };
}

/**
 * The limited session's own account at its reset (K13): the same checks a
 * candidate gets (retention floor, live login, the session's windows by the
 * K19 rule and the recent limit rule), so the source continues only where a
 * target with the same reading would have been chosen. Its permission mode and
 * folder trust are the session's own and are not asked. Fails closed. With
 * `freshAfter`, usage read before the reset is read again.
 */
export async function sourceContinueCapacity(
  deps: ContinueTargetDeps,
  accountId: number,
  options: Pick<ContinueTargetOptions, 'model' | 'limitModel' | 'freshAfter'> = {},
): Promise<ContinueCandidate> {
  const failed: ContinueCandidate = {
    account_id: accountId,
    outcome: 'check_failed',
    remaining_percentage: null,
    usage_source: null,
  };
  try {
    const account = deps.accounts.get(accountId);
    const adapter = deps.adapters.get(account.agent_type);
    if (!isBinaryAvailable(adapter)) return failed;
    const now = deps.now?.() ?? Date.now();
    const recentlyLimited = deps.limits.accountsLimitedSince(
      account.profile_id,
      new Date(now - RECENT_LIMIT_MS).toISOString(),
    );
    return await evaluate(deps, adapter, account, {
      now,
      recentlyLimited: recentlyLimited.has(account.id),
      retentionDays: deps.profiles.getSettings(account.profile_id).transcriptRetentionDays,
      applies: windowsFor(adapter, sessionFamily(adapter, options.model, options.limitModel)),
      freshAfter: options.freshAfter,
    });
  } catch (error) {
    console.warn(`account ${accountId}: source capacity check failed (${errorKind(error)})`);
    return failed;
  }
}

function folderTrustAsks(
  deps: ContinueTargetDeps,
  source: Account,
  target: Account,
  folder: string,
): boolean {
  try {
    return deps.folderTrust?.(source, target, folder) === 'asks';
  } catch {
    return true;
  }
}

async function evaluate(
  deps: ContinueTargetDeps,
  adapter: AgentAdapter,
  account: Account,
  context: {
    now: number;
    recentlyLimited: boolean;
    retentionDays: number;
    /** The windows that apply to the session's model (K19). */
    applies: WindowFilter;
    /** A reset that has passed: usage read before it is read again (K13 review). */
    freshAfter: number | undefined;
  },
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
  if ((await liveLoginCheck(adapter, account)) !== true) return result('logged_out');

  // A live report from before a reset is already left out: its window's reset has passed.
  const live = freshLiveWindows(adapter.liveRateLimits?.(account) ?? null, context.now);
  if (context.freshAfter !== undefined) dropReadingBefore(adapter, account, context.freshAfter);
  const probed = (await adapter.subscriptionUsage?.(account)) ?? null;
  // Without /usage, an adapter with model windows knows none of them (K19 review).
  const capacity = sessionCapacity(adapter, live, probed, context.applies);
  if (!capacity) return result('usage_unknown');
  const { remaining, maxUsed, source } = capacity;
  if (remaining <= 0) return result('exhausted', remaining, source);
  if (context.recentlyLimited && maxUsed >= RECENT_LIMIT_MAX_USED)
    return result('recently_limited', remaining, source);
  return result('eligible', remaining, source);
}

/**
 * Drops the account's kept usage reading when its last read, a success or a
 * failure, ended before `after` (K13 review), so the read that follows asks
 * the agent again. A reading from after it is kept, so this adds at most one
 * read per account at a reset. An adapter that keeps nothing has nothing to drop.
 */
function dropReadingBefore(adapter: AgentAdapter, account: Account, after: number): void {
  const checked = adapter.readSubscriptionUsage?.(account, { refresh: false }).reading.checkedAt;
  if (checked !== undefined && checked !== null && checked < after)
    adapter.clearAccountCaches?.(account);
}

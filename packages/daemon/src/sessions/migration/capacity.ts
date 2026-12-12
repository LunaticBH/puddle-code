import {
  CONTINUE_CAPACITY_LIMITS,
  type Account,
  type AccountUsage,
  type ContinueCapacity,
  type Session,
} from '@puddle/shared';
import type { AgentAdapter } from '../../agents/adapter.js';
import {
  familyName,
  freshLiveWindows,
  sessionCapacity,
  sessionFamily,
  windowsFor,
  type WindowFilter,
} from '../../agents/accounts/account-checks.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { AdapterRegistry } from '../../agents/registry.js';

/**
 * What the chat's limit banner may offer (K19, SPEC §5): each other account's
 * capacity for the limited session's model, counted by the rule automatic
 * continue uses (`selectContinueTarget`): the same windows, the same model
 * and the same fail-closed cases. Unlike target selection it starts no login
 * check and never waits for a `/usage` probe. It counts what the host already
 * holds: the status line's fresh windows and the usage reader's kept windows
 * while they are current. Where a window can hold one model, an account
 * without a current reading is unknown, as one without any reading is for
 * target selection (K19 review). A stale reading starts the usage reader's own
 * background refresh, as any usage read does, and the account change event
 * that follows makes the browser ask again. The reply holds at most the
 * schema's bound of accounts, the first in the list's order (the session
 * menu's), and reads no more: a further account is unknown to the browser.
 */

export interface ContinueCapacityDeps {
  accounts: Pick<AccountStore, 'get' | 'list'>;
  adapters: Pick<AdapterRegistry, 'get'>;
  /** The usage reader's answer for one account (`usage-reads.ts`). */
  subscription(
    adapter: AgentAdapter,
    account: Account,
  ): Pick<AccountUsage, 'subscription' | 'subscription_state'>;
  now?: () => number;
}

export function continueCapacity(
  deps: ContinueCapacityDeps,
  session: Pick<Session, 'kind' | 'agent_type' | 'account_id' | 'agent_model'>,
  limitModel?: string,
): ContinueCapacity {
  if (session.kind !== 'agent' || session.account_id === null || !session.agent_type)
    return { model: null, accounts: [] };
  const source = deps.accounts.get(session.account_id);
  const adapter = deps.adapters.get(session.agent_type);
  const family = sessionFamily(adapter, session.agent_model, limitModel);
  const applies = windowsFor(adapter, family);
  const now = deps.now?.() ?? Date.now();
  const accounts = deps.accounts
    .list(source.profile_id)
    .filter((account) => account.agent_type === source.agent_type && account.id !== source.id)
    .slice(0, CONTINUE_CAPACITY_LIMITS.accounts)
    .map((account) => ({
      account_id: account.id,
      remaining_percentage: remaining(deps, adapter, account, applies, now),
    }));
  return { model: family === null ? null : familyName(adapter, family), accounts };
}

function remaining(
  deps: ContinueCapacityDeps,
  adapter: AgentAdapter,
  account: Account,
  applies: WindowFilter,
  now: number,
): number | null {
  // A stored login flag that is off: the account could not take the session.
  if (!account.logged_in) return null;
  try {
    const live = freshLiveWindows(adapter.liveRateLimits?.(account) ?? null, now);
    const usage = deps.subscription(adapter, account);
    const kept =
      usage.subscription_state === 'current' && usage.subscription
        ? usage.subscription.windows
        : null;
    // Without a current /usage reading, an adapter with model windows knows
    // none of them, and the status line alone cannot speak for them.
    return sessionCapacity(adapter, live, kept, applies)?.remaining ?? null;
  } catch {
    // An adapter hook may throw: that account's capacity is unknown.
    return null;
  }
}

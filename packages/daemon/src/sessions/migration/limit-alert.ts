import type { AccountStore } from '../../db/stores/accounts.js';
import type { AutoContinueStore } from '../../db/stores/auto-continue.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import { canContinueElsewhere } from '../notification-content.js';
import { WRAP_UP_MAX_MS } from './auto-continue.js';

/**
 * What the usage limit notification of one owner does while automatic
 * continue decides that limit (SPEC §5, "Auto-continue"; continuity fix F6 b):
 *
 * - `now`: delivered as before. Automatic continue is off, the session has no
 *   other account to move to, the limit is a plain screen match (never acted
 *   on), the decision was recorded as disabled or expired, or the hold reached
 *   its bound.
 * - `hold`: neither claimed nor delivered yet. The limit is undecided, the
 *   switch is running, or it switched and the switch watch (K2) still follows
 *   the target's start.
 * - `drop`: the switch worked. The account switch marker in the chat is the
 *   only trace.
 * - `reason`: automatic continue refused or the switch failed. Delivered once,
 *   with the reason, and without telling the owner to do anything.
 *
 * The hold is bounded by the wrap-up limit (`WRAP_UP_MAX_MS`, 30 minutes from
 * the limit's observation), and in practice by the notifier's five-minute
 * freshness rule, which drops a held alert that became stale, never sends it
 * late. A restart keeps the decision (it is in `auto_continue_attempts`) but not
 * the reason's wording, which then comes from the outcome alone.
 */
export type LimitAlert =
  { kind: 'now' } | { kind: 'hold' } | { kind: 'drop' } | { kind: 'reason'; body: string };

export interface LimitAlertDeps {
  store: Pick<AutoContinueStore, 'openLimit'>;
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get' | 'list'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  /** Whether the switch watch still follows the session's latest switch (K2). */
  watching?(sessionId: string): boolean;
  now?: () => number;
}

/** Reasons kept in memory, by limit. Enough for every limit a pass decides. */
const KEPT_REASONS = 256;

const NOW: LimitAlert = Object.freeze({ kind: 'now' });
const HOLD: LimitAlert = Object.freeze({ kind: 'hold' });
const DROP: LimitAlert = Object.freeze({ kind: 'drop' });

const REFUSED = 'Usage limit reached. Puddle did not move it to another account.';
const FAILED = 'Usage limit reached. The move to another account did not work.';

export class LimitAlerts {
  private readonly reasons = new Map<string, string>();

  constructor(private readonly deps: LimitAlertDeps) {}

  /** The wording of a refusal or failure, from automatic continue or the switch watch. */
  explain(row: { runtimeId: string; limitId: string }, detail: string): void {
    const key = keyOf(row);
    this.reasons.delete(key);
    this.reasons.set(key, detail);
    while (this.reasons.size > KEPT_REASONS) this.reasons.delete(this.reasons.keys().next().value!);
  }

  alert(row: { runtimeId: string; sessionId: string }): LimitAlert {
    let limit;
    try {
      limit = this.deps.store.openLimit(row.runtimeId, row.sessionId);
    } catch {
      return NOW;
    }
    if (!limit || limit.source === 'screen') return NOW;
    const reason = this.reasons.get(keyOf({ runtimeId: row.runtimeId, limitId: limit.limitId }));
    switch (limit.outcome) {
      case 'switched':
        return this.deps.watching?.(row.sessionId) && this.within(limit.observedAt) ? HOLD : DROP;
      case 'failed':
        return { kind: 'reason', body: reason ? `Usage limit reached. ${reason}` : FAILED };
      case 'invalid_template':
      case 'guard_interval':
      case 'guard_daily':
      case 'blocked':
      case 'no_target':
        return { kind: 'reason', body: reason ? `${REFUSED} ${reason}` : REFUSED };
      case 'disabled':
      case 'expired':
        return NOW;
      default:
        break;
    }
    // Undecided, or switching: held only where automatic continue can act.
    try {
      const account = this.deps.accounts.get(limit.accountId);
      if (!this.deps.profiles.getSettings(account.profile_id).autoContinue) return NOW;
      if (!canContinueElsewhere(this.deps.sessions.get(row.sessionId), this.deps.accounts))
        return NOW;
    } catch {
      return NOW;
    }
    return this.within(limit.observedAt) ? HOLD : NOW;
  }

  /** Inside the hold's bound, the wrap-up limit from the limit's observation. */
  private within(observedAt: string): boolean {
    const age = (this.deps.now?.() ?? Date.now()) - Date.parse(observedAt);
    return Number.isFinite(age) && age <= WRAP_UP_MAX_MS;
  }
}

const keyOf = (row: { runtimeId: string; limitId: string }) =>
  `${row.runtimeId}\u0000${row.limitId}`;

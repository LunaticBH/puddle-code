import type { RuntimeAttention } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { AutoContinueOutcome, AutoContinueStore } from '../../db/stores/auto-continue.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import { canContinueElsewhere } from '../notification-content.js';
import { RUNTIME_ATTENTION_MAX_AGE_MS } from '../../runtime/controller/notifications.js';
import { WRAP_UP_MAX_MS } from './auto-continue.js';

/**
 * What the usage limit notification of one owner does while automatic
 * continue decides that limit (SPEC §5, "Auto-continue"; continuity fix F6 b):
 *
 * - `now`: delivered as before. Automatic continue is off, the session has no
 *   other account to move to, the limit is a plain screen match (never acted
 *   on), the decision was recorded as disabled or expired, the coordinator
 *   would not decide this limit, or the hold reached its bound.
 * - `hold`: neither claimed nor delivered yet. The limit is undecided and the
 *   coordinator still lists it (`isPending`), with at least 30 seconds left
 *   before the freshness rule, the switch is running, or it switched and the
 *   switch watch (K2) still follows the target's start.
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
 *
 * A switch stops the first owner, and that stop clears its attention and its
 * limit, so a switch that fails after its stop leaves no pending alert to
 * deliver. The alerts this class held are therefore remembered in memory
 * (`released`): one whose attention is gone is delivered once with the reason
 * when its limit's decision is a refusal or a failure, and forgotten when the
 * switch worked or the alert turned stale. A restart forgets them, so it never
 * sends one twice.
 */
export type LimitAlert =
  { kind: 'now' } | { kind: 'hold' } | { kind: 'drop' } | { kind: 'reason'; body: string };

/** A held alert whose attention is gone, to deliver once with its reason. */
export interface ReleasedLimitAlert {
  runtimeId: string;
  sessionId: string;
  attention: RuntimeAttention;
  body: string;
}

export interface LimitAlertDeps {
  store: Pick<AutoContinueStore, 'openLimit' | 'outcome' | 'isPending'>;
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get' | 'list'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  /** Whether the switch watch still follows the session's latest switch (K2). */
  watching?(sessionId: string): boolean;
  /** Asks the notifier to look again, once a decision may release a held alert. */
  wake?(): void;
  now?: () => number;
}

/** Reasons and held alerts kept in memory, by limit. Enough for every limit a pass decides. */
const KEPT = 256;

/**
 * An undecided alert is delivered plain once it is this close to the
 * freshness rule. The notifier looks again every second while one is held.
 */
const UNDECIDED_MARGIN_MS = 30_000;

const NOW: LimitAlert = Object.freeze({ kind: 'now' });
const HOLD: LimitAlert = Object.freeze({ kind: 'hold' });
const DROP: LimitAlert = Object.freeze({ kind: 'drop' });

const LIMIT = 'Usage limit reached.';
const REFUSED = 'Puddle did not move it to another account.';
const FAILED = 'The move to another account did not work.';

/** Why a limit was not moved, and which limit it was when its text named a model (K19). */
interface Reason {
  detail: string;
  /** "Fable limit reached.", or the plain wording. */
  lead: string;
}

interface Held {
  runtimeId: string;
  sessionId: string;
  limitId: string;
  attention: RuntimeAttention;
}

export class LimitAlerts {
  private readonly reasons = new Map<string, Reason>();
  private readonly held = new Map<string, Held>();

  constructor(private readonly deps: LimitAlertDeps) {}

  /**
   * The wording of a refusal or failure, from automatic continue or the switch
   * watch, and the model the limit was for when its text named one (K19).
   */
  explain(row: { runtimeId: string; limitId: string }, detail: string, limitModel?: string): void {
    const lead = limitModel ? `${limitModel} limit reached.` : LIMIT;
    remember(this.reasons, keyOf(row), { detail, lead });
    // The decision is recorded right after, in the same turn: the notifier's
    // pass starts later and reads it.
    if (this.held.has(keyOf(row))) this.deps.wake?.();
  }

  alert(row: { runtimeId: string; sessionId: string; attention?: RuntimeAttention }): LimitAlert {
    const { alert, key, limitId } = this.assess(row);
    // The pending alert itself is delivered, dropped or claimed from here on,
    // or held under its current limit only. An earlier hold of the same
    // attention is forgotten under every limit, so `released` never tells it
    // again once the limit it was held under closed or was replaced (K4).
    if (key !== undefined && alert.kind !== 'hold') this.held.delete(key);
    if (row.attention)
      this.forget(row.runtimeId, row.attention.id, alert.kind === 'hold' ? key : undefined);
    if (alert.kind === 'hold' && key !== undefined && limitId !== undefined && row.attention)
      this.hold(key, row, limitId, row.attention);
    return alert;
  }

  private assess(row: { runtimeId: string; sessionId: string; attention?: RuntimeAttention }): {
    alert: LimitAlert;
    key?: string;
    limitId?: string;
  } {
    let limit;
    try {
      limit = this.deps.store.openLimit(row.runtimeId, row.sessionId);
    } catch {
      return { alert: NOW };
    }
    if (!limit || limit.source === 'screen') return { alert: NOW };
    const key = keyOf({ runtimeId: row.runtimeId, limitId: limit.limitId });
    const decided = this.decided(key, limit.outcome, row.sessionId, limit.observedAt);
    if (decided !== null) return { alert: decided, key, limitId: limit.limitId };
    // Undecided, or switching: held only where automatic continue can act.
    // Undecided, it is held only while the coordinator would still decide this
    // exact limit (its own eligibility), and never into the last half minute
    // before the freshness rule: a long wrap-up then gets the alert plain,
    // as before, instead of none at all.
    return { alert: this.holds(row, limit) ? HOLD : NOW, key, limitId: limit.limitId };
  }

  /** Forgets the held entries of one attention, except the one under `keep`. */
  private forget(runtimeId: string, attentionId: string, keep: string | undefined): void {
    for (const [key, held] of [...this.held])
      if (key !== keep && held.runtimeId === runtimeId && held.attention.id === attentionId)
        this.held.delete(key);
  }

  /** Whether an undecided or switching limit's alert may still be held. */
  private holds(
    row: { runtimeId: string; sessionId: string; attention?: RuntimeAttention },
    limit: { limitId: string; accountId: number; observedAt: string; outcome: unknown },
  ): boolean {
    try {
      if (
        limit.outcome === null &&
        (!this.deps.store.isPending({ runtimeId: row.runtimeId, limitId: limit.limitId }) ||
          (row.attention && !this.holdable(row.attention.created_at)))
      )
        return false;
      const account = this.deps.accounts.get(limit.accountId);
      if (!this.deps.profiles.getSettings(account.profile_id).autoContinue) return false;
      if (!canContinueElsewhere(this.deps.sessions.get(row.sessionId), this.deps.accounts))
        return false;
    } catch {
      return false;
    }
    return this.within(limit.observedAt);
  }

  /**
   * The held alerts whose attention is no longer pending (a switch's stop
   * cleared it), delivered once with their reason when their limit was refused
   * or the switch failed. Each is forgotten as it is returned, and forgotten
   * without delivery when the switch worked or the alert turned stale.
   */
  released(pending: (runtimeId: string, attentionId: string) => boolean): ReleasedLimitAlert[] {
    const out: ReleasedLimitAlert[] = [];
    for (const [key, held] of [...this.held]) {
      if (!this.fresh(held.attention.created_at)) {
        this.held.delete(key);
        continue;
      }
      let outcome: AutoContinueOutcome | null;
      try {
        if (pending(held.runtimeId, held.attention.id)) continue;
        outcome = this.deps.store.outcome(held)?.outcome ?? null;
      } catch {
        continue;
      }
      const decided = this.decided(key, outcome, held.sessionId, null);
      if (decided === null || decided.kind === 'hold') continue;
      this.held.delete(key);
      if (decided.kind === 'reason')
        out.push({
          runtimeId: held.runtimeId,
          sessionId: held.sessionId,
          attention: held.attention,
          body: decided.body,
        });
    }
    return out;
  }

  /**
   * What a recorded decision means for the alert, or null while there is none
   * (undecided or switching). `observedAt` bounds a switched limit's wait for
   * the switch watch, null when the limit itself is gone.
   */
  private decided(
    key: string,
    outcome: AutoContinueOutcome | null,
    sessionId: string,
    observedAt: string | null,
  ): LimitAlert | null {
    const reason = this.reasons.get(key);
    switch (outcome) {
      case 'switched':
        return this.deps.watching?.(sessionId) && (observedAt === null || this.within(observedAt))
          ? HOLD
          : DROP;
      case 'failed':
        return {
          kind: 'reason',
          body: reason ? `${reason.lead} ${reason.detail}` : `${LIMIT} ${FAILED}`,
        };
      case 'invalid_template':
      case 'guard_interval':
      case 'guard_daily':
      case 'blocked':
      case 'no_target':
        return {
          kind: 'reason',
          body: reason ? `${reason.lead} ${REFUSED} ${reason.detail}` : `${LIMIT} ${REFUSED}`,
        };
      case 'disabled':
      case 'expired':
        return NOW;
      default:
        return null;
    }
  }

  private hold(
    key: string,
    row: { runtimeId: string; sessionId: string },
    limitId: string,
    attention: RuntimeAttention,
  ): void {
    remember(this.held, key, {
      runtimeId: row.runtimeId,
      sessionId: row.sessionId,
      limitId,
      attention,
    });
  }

  private time(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Inside the hold's bound, the wrap-up limit from the limit's observation. */
  private within(observedAt: string): boolean {
    const age = this.time() - Date.parse(observedAt);
    return Number.isFinite(age) && age <= WRAP_UP_MAX_MS;
  }

  /** Early enough to hold an undecided alert and still deliver it fresh. */
  private holdable(createdAt: string): boolean {
    const age = this.time() - Date.parse(createdAt);
    return Number.isFinite(age) && age <= RUNTIME_ATTENTION_MAX_AGE_MS - UNDECIDED_MARGIN_MS;
  }

  /** Inside the notifier's freshness rule, from the attention's creation. */
  private fresh(createdAt: string): boolean {
    const age = this.time() - Date.parse(createdAt);
    return Number.isFinite(age) && age >= 0 && age <= RUNTIME_ATTENTION_MAX_AGE_MS;
  }
}

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > KEPT) map.delete(map.keys().next().value!);
}

const keyOf = (row: { runtimeId: string; limitId: string }) =>
  `${row.runtimeId}\u0000${row.limitId}`;

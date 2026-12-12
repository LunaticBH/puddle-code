import { supportsApplicationFeature, type ContinueCapacity } from '@puddle/shared';
import {
  canMigrateSession,
  migrationMenuAccounts,
  type MigrationAccount,
  type MigrationSession,
} from '../workspace/sessions/migration/targets';

/**
 * What the chat's limit banner offers (K19, SPEC §5): "Continue on <account>"
 * only for an account the host says has capacity left for the session's model.
 * A limit on one model is not a limit on the account, and an account spent on
 * that model would only meet the same limit. Pure, so it is tested without a
 * DOM.
 */

/** The minor that answers `GET /api/sessions/:id/continue-capacity`. */
export const CONTINUE_CAPACITY_FEATURE = { major: 28, minor: 71 } as const;

/**
 * Whether the banner asks the host. Remote leases are not admitted to the
 * route, so a remote transport keeps the earlier offer, as an older host does.
 */
export function continueCapacitySupported(
  protocol: { major: number; minor: number } | null | undefined,
  remote: boolean,
): boolean {
  return !remote && supportsApplicationFeature(protocol, CONTINUE_CAPACITY_FEATURE);
}

/** The route, with the model of the limit the chat shows when it has one. */
export function continueCapacityPath(sessionId: string, limitModel?: string): string {
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/continue-capacity`;
  if (limitModel === undefined) return path;
  return `${path}?${new URLSearchParams({ limit_model: limitModel })}`;
}

/**
 * The host's answer as the banner holds it: `legacy` for a host that cannot
 * say (older, or remote), `pending` while it reads, `failed` when the read did
 * not answer.
 */
export type ContinueCapacityRead =
  | { state: 'legacy' }
  | { state: 'pending' }
  | { state: 'failed' }
  | { state: 'known'; capacity: ContinueCapacity };

export interface LimitOffer<A> {
  /** The account "Continue on" names. */
  target: A | null;
  /**
   * While the read runs, the account whose place an invisible action keeps,
   * so the banner does not move when the offer appears.
   */
  reserve: A | null;
  /** Plain words when every other signed-in account is known to be spent. */
  none: string | null;
}

export const LIMIT_OFFER_TEXT = Object.freeze({
  none: 'No other account has capacity left.',
  noneFor: (model: string) => `No other account has capacity left for ${model}.`,
});

const NOTHING = Object.freeze({ target: null, reserve: null, none: null });

/**
 * The offer for one limit. The candidates are the signed-in accounts the
 * session menu lists, in its order (`migration/targets.ts`). With a known
 * answer the first with capacity left is offered. When every candidate is
 * known to have none the banner says so, and when any is unknown it says
 * nothing: the menu still lists every account. A failed read offers nothing,
 * since an offer the host did not stand behind could meet the same limit.
 */
export function limitOffer<A extends MigrationAccount>(
  accounts: readonly A[],
  session: MigrationSession,
  read: ContinueCapacityRead,
): LimitOffer<A> {
  if (!canMigrateSession(session, accounts)) return NOTHING;
  const candidates = migrationMenuAccounts(accounts, session).filter(
    (account) => account.id !== session.account_id && account.logged_in,
  );
  const first = candidates[0];
  if (first === undefined) return NOTHING;
  switch (read.state) {
    case 'legacy':
      return { ...NOTHING, target: first };
    case 'pending':
      return { ...NOTHING, reserve: first };
    case 'failed':
      return NOTHING;
    case 'known': {
      const remaining = new Map(
        read.capacity.accounts.map((row) => [row.account_id, row.remaining_percentage]),
      );
      const target = candidates.find((account) => (remaining.get(account.id) ?? 0) > 0);
      if (target !== undefined) return { ...NOTHING, target };
      if (!candidates.every((account) => remaining.get(account.id) === 0)) return NOTHING;
      const { model } = read.capacity;
      return {
        ...NOTHING,
        none: model === null ? LIMIT_OFFER_TEXT.none : LIMIT_OFFER_TEXT.noneFor(model),
      };
    }
  }
}

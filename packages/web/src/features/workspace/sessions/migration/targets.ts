import type { Account, Session } from '@puddle/shared';

/**
 * "Continue on…" targets (SPEC §5): accounts of the same agent on the
 * session's profile. The session menu lists them, and the chat's limit banner
 * (chat-mode C17) offers the first one the menu would, so the two never
 * disagree. Pure, so the order is tested without a DOM.
 */

export type MigrationAccount = Pick<Account, 'id' | 'agent_type' | 'logged_in'>;
export type MigrationSession = Pick<
  Session,
  'kind' | 'agent_type' | 'account_id' | 'status' | 'worktree_missing'
>;

/**
 * The menu's list, in the accounts' own order. The current account is listed
 * too, and the menu shows it disabled.
 */
export function migrationMenuAccounts<A extends MigrationAccount>(
  accounts: readonly A[],
  session: MigrationSession,
): A[] {
  return accounts.filter((account) => account.agent_type === session.agent_type);
}

/**
 * Whether the session can move at all: an agent session whose worktree is
 * there, not archived, with another account of its agent. Otherwise the
 * menu hides the whole submenu.
 */
export function canMigrateSession(
  session: MigrationSession,
  accounts: readonly MigrationAccount[],
): boolean {
  return (
    session.kind === 'agent' &&
    !session.worktree_missing &&
    session.status !== 'archived' &&
    migrationMenuAccounts(accounts, session).some((account) => account.id !== session.account_id)
  );
}

/**
 * The account to offer first: the first enabled entry of the menu that is
 * signed in. An account that is not signed in could not take the
 * conversation, so a one-click offer skips it, and with no signed-in target
 * nothing is offered (the menu still lists every account).
 */
export function firstMigrationTarget<A extends MigrationAccount>(
  accounts: readonly A[],
  session: MigrationSession,
): A | null {
  if (!canMigrateSession(session, accounts)) return null;
  return (
    migrationMenuAccounts(accounts, session).find(
      (account) => account.id !== session.account_id && account.logged_in,
    ) ?? null
  );
}

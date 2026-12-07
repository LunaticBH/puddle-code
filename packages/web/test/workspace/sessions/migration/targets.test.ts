import { describe, expect, it } from 'vitest';
import {
  canMigrateSession,
  firstMigrationTarget,
  migrationMenuAccounts,
  type MigrationAccount,
  type MigrationSession,
} from '../../../../src/features/workspace/sessions/migration/targets';

/**
 * "Continue on…" targets (chat-mode C17): the session menu and the chat's
 * limit banner share one rule, so the banner offers the account the menu
 * would offer first.
 */

const account = (
  id: number,
  agent_type: string,
  logged_in = true,
): MigrationAccount & { label: string } => ({ id, agent_type, logged_in, label: `account ${id}` });

const accounts = [
  account(1, 'claude-code'),
  account(2, 'codex'),
  account(3, 'claude-code'),
  account(4, 'claude-code'),
];

const session = (fields: Partial<MigrationSession> = {}): MigrationSession => ({
  kind: 'agent',
  agent_type: 'claude-code',
  account_id: 1,
  status: 'waiting_input',
  worktree_missing: false,
  ...fields,
});

describe('migration targets', () => {
  it('lists every account of the agent in the menu’s order, the current one included', () => {
    expect(migrationMenuAccounts(accounts, session()).map((a) => a.id)).toEqual([1, 3, 4]);
    expect(
      migrationMenuAccounts(accounts, session({ agent_type: 'codex' })).map((a) => a.id),
    ).toEqual([2]);
  });

  it('allows a move only for a live-able agent session with another account', () => {
    expect(canMigrateSession(session(), accounts)).toBe(true);
    expect(canMigrateSession(session({ agent_type: 'codex', account_id: 2 }), accounts)).toBe(
      false,
    );
    expect(canMigrateSession(session({ kind: 'terminal' }), accounts)).toBe(false);
    expect(canMigrateSession(session({ worktree_missing: true }), accounts)).toBe(false);
    expect(canMigrateSession(session({ status: 'archived' }), accounts)).toBe(false);
    expect(canMigrateSession(session({ status: 'exited' }), accounts)).toBe(true);
  });

  it('offers first the first other account the menu lists', () => {
    expect(firstMigrationTarget(accounts, session())?.id).toBe(3);
    expect(firstMigrationTarget(accounts, session({ account_id: 3 }))?.id).toBe(1);
    expect(firstMigrationTarget(accounts, session({ account_id: 4 }))?.id).toBe(1);
    expect(firstMigrationTarget(accounts, session({ status: 'archived' }))).toBeNull();
    expect(firstMigrationTarget([account(1, 'claude-code')], session())).toBeNull();
  });

  it('skips accounts that are not signed in, and offers none when no other is', () => {
    const signedOut = [
      account(1, 'claude-code'),
      account(3, 'claude-code', false),
      account(4, 'claude-code'),
    ];
    expect(firstMigrationTarget(signedOut, session())?.id).toBe(4);
    expect(
      firstMigrationTarget(
        [account(1, 'claude-code'), account(3, 'claude-code', false)],
        session(),
      ),
    ).toBeNull();
  });
});

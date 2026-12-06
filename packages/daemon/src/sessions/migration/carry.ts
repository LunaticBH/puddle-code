import type { Account } from '@puddle/shared';
import type { AccountStateCarry, AgentAdapter } from '../../agents/adapter.js';
import { assertPuddleOwnedConfigDir } from '../../agents/accounts/owned-dir.js';
import type { PuddlePaths } from '../../paths.js';

/** A carry-over and whether anything was left behind. */
export interface CarryOutcome {
  /** What was carried, null when nothing could be. */
  carry: AccountStateCarry | null;
  /** True when some per-account state stayed in the source account. */
  incomplete: boolean;
}

/**
 * Task carry-over (SPEC §5) for one migration: checks that both account
 * folders are Puddle's, then lets the adapter copy its per-account state.
 * Returns null when the agent has none to carry.
 *
 * It never throws. A failure leaves the state in the source account, where it
 * stays on disk, and the migration goes on, because continuing the
 * conversation matters more than its task list. Logs name the accounts and the
 * error's kind only, since a message may quote a path or file content.
 */
export function carryAccountState(
  paths: Pick<PuddlePaths, 'profilesDir'>,
  adapter: AgentAdapter,
  ref: string,
  source: Account,
  target: Account,
): CarryOutcome | null {
  if (!adapter.carryAccountState) return null;
  const where = `account ${source.id} to account ${target.id}`;
  let carry: AccountStateCarry;
  try {
    assertPuddleOwnedConfigDir(paths, source.config_dir);
    assertPuddleOwnedConfigDir(paths, target.config_dir);
    carry = adapter.carryAccountState(ref, source, target);
  } catch (error) {
    console.warn(`task state not carried from ${where}: ${kind(error)}`);
    return { carry: null, incomplete: true };
  }
  if (carry.skipped > 0)
    console.warn(`task state partly carried from ${where}: ${carry.skipped} skipped`);
  return { carry, incomplete: carry.skipped > 0 };
}

function kind(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

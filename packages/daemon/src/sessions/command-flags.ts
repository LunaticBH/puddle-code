import { commandFlagArgs, type Account } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import type { AccountStore } from '../db/stores/accounts.js';

/** One launch's command flags (upstream's application 28.37) as the fork passes them. */
export interface LaunchCommandArgs {
  /** The profile default, then the account's own, for the launching account. */
  commandArgs: string[];
  /**
   * How many leading arguments are the built-in Codex default (no default
   * stored), which only a runtime that takes command flags receives (2.4).
   */
  builtinCommandArgs: number;
}

/**
 * The command flags for one launch on `account` (upstream merge plan 4.1).
 * They are read for the launching account each time, a switch's target
 * included, and never carried from another account. When the launch passes a
 * model or effort of its own, the adapter takes those options out of the
 * flags, so one option never carries two values. The stored text is unchanged.
 */
export function launchCommandArgs(
  accounts: Pick<AccountStore, 'commandFlags' | 'storesCommandDefault'>,
  account: Account,
  adapter: Pick<AgentAdapter, 'withoutLaunchOptionArgs'>,
  fields: { model?: unknown; effort?: unknown },
): LaunchCommandArgs {
  const set = { model: fields.model != null, effort: fields.effort != null };
  const strip = (args: string[]) =>
    (set.model || set.effort) && adapter.withoutLaunchOptionArgs
      ? adapter.withoutLaunchOptionArgs(args, set)
      : args;
  const [profileDefault, own] = [null, account.id].map((scope) =>
    strip(commandFlagArgs(accounts.commandFlags(account.profile_id, account.agent_type, scope))),
  ) as [string[], string[]];
  return {
    commandArgs: [...profileDefault, ...own],
    builtinCommandArgs: accounts.storesCommandDefault(account.profile_id, account.agent_type)
      ? 0
      : profileDefault.length,
  };
}

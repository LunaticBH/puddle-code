import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import type { AgentAdapter, MemoryLiveKey } from '../agents/adapter.js';
import { LIVE_STATUSES, type AccountActivityDeps } from '../sessions/account-activity.js';

/**
 * Project memory's live session rule (memory and history M18a, contract V15).
 * A place is busy when a live Claude process of a relevant account was
 * launched in a folder whose key is the project's, or whose key could not be
 * told. Every input is a synchronous read of state the daemon's own thread
 * writes, so a check and the call that follows it in the same synchronous run
 * cannot be overtaken by a new session, owner, probe or login terminal.
 */

/** One live process Puddle started for an account, and the folder it runs in. */
export interface LiveItem {
  readonly accountId: number;
  readonly folder: string;
}

export interface LiveSources {
  readonly activity: AccountActivityDeps;
  readonly home: string;
  /** Whether a probe runs in the account's config folder. */
  readonly probeRunning: (configDir: string) => boolean;
  /** Whether the account's login terminal runs. */
  readonly loginRunning: (accountId: number) => boolean;
  /** The daemon's working folder, where most probes run. */
  readonly cwd: () => string;
}

/** At most this many distinct live folders have their keys told. */
export const LIVE_FOLDER_LIMIT = 32;

/**
 * Every live item of `accounts` now. A session row in a live status, or left
 * `interrupted` (an absent owner does not prove its agent ended), counts in
 * its `worktree_path`. A prepared or running owner counts in its
 * `canonical_worktree_path`. A probe's folder is not recorded: `claude mcp
 * list` runs in the config folder and every other probe in the daemon's
 * working folder, so a probe counts in both. A login terminal runs in the
 * home folder, or in the adapter's `loginFolder` inside the config folder.
 */
export function liveItems(
  sources: LiveSources,
  adapter: Pick<AgentAdapter, 'loginFolder'>,
  accounts: readonly Pick<Account, 'id' | 'config_dir'>[],
): LiveItem[] {
  const ids = new Set(accounts.map((account) => account.id));
  const items: LiveItem[] = [];
  for (const session of sources.activity.sessions.listByStatus([...LIVE_STATUSES, 'interrupted'])) {
    if (session.account_id !== null && ids.has(session.account_id))
      items.push({ accountId: session.account_id, folder: session.worktree_path });
  }
  for (const owner of sources.activity.runtimes?.live() ?? []) {
    if (owner.account_id !== null && ids.has(owner.account_id))
      items.push({ accountId: owner.account_id, folder: owner.canonical_worktree_path });
  }
  for (const account of accounts) {
    if (sources.probeRunning(account.config_dir)) {
      items.push({ accountId: account.id, folder: account.config_dir });
      items.push({ accountId: account.id, folder: sources.cwd() });
    }
    if (sources.loginRunning(account.id)) {
      const folder = adapter.loginFolder
        ? join(account.config_dir, adapter.loginFolder.name)
        : sources.home;
      items.push({ accountId: account.id, folder });
    }
  }
  return items;
}

/** The distinct folders of `items`, in first-seen order. */
export function distinctFolders(items: readonly LiveItem[]): string[] {
  return [...new Set(items.map((item) => item.folder))];
}

/**
 * Whether any item of a relevant account may be using the place: its folder's
 * key is the project's or could not be told, its folder is not in the
 * request's map (it went live after the keys were taken), or there were too
 * many folders to tell. It never narrows past what was checked.
 */
export function busyAmong(
  items: readonly LiveItem[],
  relevant: ReadonlySet<number>,
  keys: ReadonlyMap<string, MemoryLiveKey>,
  overflow: boolean,
): boolean {
  if (overflow) return true;
  return items.some((item) => {
    if (!relevant.has(item.accountId)) return false;
    const key = keys.get(item.folder);
    return key === undefined || key !== 'other';
  });
}

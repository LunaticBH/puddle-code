import type { Account } from '@puddle/shared';
import type { AgentAdapter, FolderTrustHooks, FolderTrustRead } from '../../agents/adapter.js';
import { assertPuddleOwnedConfigDir } from '../../agents/accounts/owned-dir.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import {
  accountMayBeBusy,
  carryFolderTrust,
  OWN_FOLDER_TRUST_MAX_BYTES,
  type FolderTrustDeps,
} from './folder-trust.js';

/**
 * Where a launch with nobody else's chat to follow takes its folder trust from
 * (artifacts and schedules A3 and D12, memory and history contract C11). A
 * switch has a natural source, the account the chat leaves. An artifact chat,
 * and later a schedule, has none, so the source is the most recently active
 * logged-in account of the same agent in the profile whose recorded answer for
 * the folder is accepted. With two accounts of one agent that is the other
 * account whenever a carry is possible.
 *
 * Activity is the newest `last_activity_at` of the account's session rows.
 * The stored logged-in flag is read, and no sign-in check runs for a source:
 * nothing is launched on it. An account whose config folder Puddle did not
 * create is never read. Nothing here writes except `carryForLaunch`, through
 * the adapter's `carry`, into an idle target.
 *
 * Every read runs on the daemon thread, one account after another, so it goes
 * through the adapter's capped `readWithin` at `OWN_FOLDER_TRUST_MAX_BYTES`
 * when the adapter offers it, as `ownFolderTrust` does. A record past the cap
 * is not a source, and a target past it refuses as one that cannot be read.
 */
export interface FolderTrustSourceDeps extends FolderTrustDeps {
  accounts: Pick<AccountStore, 'list'>;
  sessions: FolderTrustDeps['sessions'] & Pick<SessionStore, 'usageForAccount'>;
}

/** The account a launch on `target` would carry `folder`'s trust from, or null. */
export function folderTrustSource(
  deps: FolderTrustSourceDeps,
  adapter: AgentAdapter,
  target: Account,
  folder: string,
): Account | null {
  const hooks = adapter.folderTrust;
  if (!hooks) return null;
  const candidates = deps.accounts
    .list(target.profile_id)
    .filter(
      (account) =>
        account.id !== target.id && account.agent_type === target.agent_type && account.logged_in,
    )
    .map((account) => ({ account, at: activity(deps, account) }))
    .sort((a, b) => b.at - a.at || a.account.id - b.account.id);
  for (const { account } of candidates) {
    try {
      assertPuddleOwnedConfigDir(deps.paths, account.config_dir);
      if (readCapped(hooks, account, folder) === 'accepted') return account;
    } catch {
      // Not Puddle's folder, or no answer: not a source.
    }
  }
  return null;
}

/**
 * What a launch on `target` in `folder` meets (A3): `trusted` when the agent
 * has no such question or the target accepted the folder, `carried` after the
 * source's acceptance was recorded in the idle target, `no_source` when no
 * account accepted it or the target cannot be read, and `busy` when the target
 * may be in use, so nothing was written.
 */
export type LaunchFolderTrust =
  | { state: 'trusted' }
  | { state: 'carried'; source: Account }
  | { state: 'no_source' }
  | { state: 'busy' };

/**
 * What `carryForLaunch` would meet, without the write (A5): `carries` names
 * the source it would carry from. A caller with refusals still to run reads
 * this first, so a refusal comes before anything is written, and then calls
 * `carryForLaunch`, which decides again in the tick of its write.
 */
export type LaunchFolderTrustOutlook =
  | { state: 'trusted' }
  | { state: 'carries'; source: Account }
  | { state: 'no_source' }
  | { state: 'busy' };

/** Reads only. */
export function launchFolderTrust(
  deps: FolderTrustSourceDeps,
  adapter: AgentAdapter,
  target: Account,
  folder: string,
): LaunchFolderTrustOutlook {
  const hooks = adapter.folderTrust;
  if (!hooks) return { state: 'trusted' };
  try {
    assertPuddleOwnedConfigDir(deps.paths, target.config_dir);
    const held = readCapped(hooks, target, folder);
    if (held === 'accepted') return { state: 'trusted' };
    if (held === 'too_large') return { state: 'no_source' };
  } catch {
    return { state: 'no_source' };
  }
  const source = folderTrustSource(deps, adapter, target, folder);
  if (!source) return { state: 'no_source' };
  if (accountMayBeBusy(deps, target)) return { state: 'busy' };
  return { state: 'carries', source };
}

/** Decides and, when it can, carries. Synchronous, so its checks and its write share one tick. */
export function carryForLaunch(
  deps: FolderTrustSourceDeps,
  adapter: AgentAdapter,
  target: Account,
  folder: string,
): LaunchFolderTrust {
  const outlook = launchFolderTrust(deps, adapter, target, folder);
  if (outlook.state !== 'carries') return outlook;
  const { source } = outlook;
  const carried = carryFolderTrust(deps, adapter, source, target, folder);
  if (carried === 'carried') return { state: 'carried', source };
  if (carried === 'trusted') return { state: 'trusted' };
  return accountMayBeBusy(deps, target) ? { state: 'busy' } : { state: 'no_source' };
}

/** One account's answer within the cap when the adapter can read within one. */
function readCapped(
  hooks: FolderTrustHooks,
  account: Account,
  folder: string,
): FolderTrustRead | 'too_large' {
  return hooks.readWithin
    ? hooks.readWithin(account, folder, OWN_FOLDER_TRUST_MAX_BYTES)
    : hooks.read(account, folder);
}

function activity(deps: FolderTrustSourceDeps, account: Account): number {
  const at = deps.sessions.usageForAccount(account.id).last_activity_at;
  const parsed = at === null ? Number.NaN : Date.parse(at);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

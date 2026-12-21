import type { Account, MigrationFolderTrust } from '@puddle/shared';
import type { AgentAdapter } from '../../agents/adapter.js';
import { assertPuddleOwnedConfigDir } from '../../agents/accounts/owned-dir.js';
import { accountProbeRunning } from '../../agents/accounts/probes.js';
import type { PuddlePaths } from '../../paths.js';
import { accountHasLiveSession, type AccountActivityDeps } from '../account-activity.js';

/**
 * The folder trust carry for one switch (SPEC §5, "Folder trust"). An agent
 * that asks once per folder and account whether to trust it would stop the
 * resumed session at that question on an account that never answered it. The
 * owner confirmed on 2026-12-11 that his answer on one account of the profile
 * goes with the chat to another, for the same folder.
 *
 * - `trusted`: the target account already accepted the folder.
 * - `carried`: the source accepted it and the target may be written, so the
 *   switch records the same acceptance in the target before the resume.
 * - `asks`: the agent will ask on the target, and the chat waits in the
 *   terminal until someone answers.
 *
 * The target "may be busy", and is never written, while a runtime owner is
 * bound to it, a session row on it is in a live status (`accountHasLiveSession`,
 * the rule shared config uses), or Puddle runs an agent process of its own in
 * its folder (a login check or usage probe, `accountProbeRunning`). An agent
 * started outside Puddle with the account's folder is not seen.
 *
 * Nothing here throws: any failure reads as `asks`, which only means the agent
 * asks its own question. Logs name the account ids and a fixed reason, never a
 * path or anything from the agent's files.
 */
export type FolderTrustOutlook = MigrationFolderTrust;

export interface FolderTrustDeps extends AccountActivityDeps {
  paths: Pick<PuddlePaths, 'profilesDir'>;
}

/** Whether the target account may be busy, so its agent files are not written. */
export function accountMayBeBusy(deps: AccountActivityDeps, account: Account): boolean {
  return accountHasLiveSession(deps, account.id) || accountProbeRunning(account.config_dir);
}

/** What a switch from `source` to `target` would do about `folder`. Writes nothing. */
export function folderTrustOutlook(
  deps: FolderTrustDeps,
  adapter: AgentAdapter,
  source: Account,
  target: Account,
  folder: string,
): FolderTrustOutlook | null {
  const hooks = adapter.folderTrust;
  if (!hooks) return null;
  try {
    owned(deps, source, target);
    const held = hooks.read(target, folder);
    if (held === 'accepted') return 'trusted';
    if (held === 'unreadable' || accountMayBeBusy(deps, target)) return 'asks';
    return hooks.read(source, folder) === 'accepted' ? 'carried' : 'asks';
  } catch {
    return 'asks';
  }
}

/** Carries the source's acceptance of `folder` into an idle target. */
export function carryFolderTrust(
  deps: FolderTrustDeps,
  adapter: AgentAdapter,
  source: Account,
  target: Account,
  folder: string,
): FolderTrustOutlook | null {
  const hooks = adapter.folderTrust;
  if (!hooks) return null;
  const where = `account ${source.id} to account ${target.id}`;
  try {
    owned(deps, source, target);
    // Read again after any await the caller made: this runs in one tick with the write.
    if (accountMayBeBusy(deps, target)) {
      if (hooks.read(target, folder) === 'accepted') return 'trusted';
      console.warn(`folder trust not carried from ${where}: the target may be busy`);
      return 'asks';
    }
    const result = hooks.carry(source, target, folder);
    if (result === 'carried') return 'carried';
    if (result === 'already') return 'trusted';
    console.warn(`folder trust not carried from ${where}: ${result}`);
    return 'asks';
  } catch (error) {
    console.warn(`folder trust not carried from ${where}: ${kind(error)}`);
    return 'asks';
  }
}

/**
 * Whether a launch in `mode` meets the agent's folder trust question (A5
 * review). An agent with no hooks never asks. One whose hooks say a headless
 * launch does not ask needs no recorded answer for it.
 */
export function folderTrustAsks(adapter: AgentAdapter, mode: 'interactive' | 'headless'): boolean {
  const hooks = adapter.folderTrust;
  if (!hooks) return false;
  return mode !== 'headless' || hooks.asksHeadless !== false;
}

/** The capped read of `ownFolderTrust`: the parse stays near 20 to 30 ms on Windows. */
export const OWN_FOLDER_TRUST_MAX_BYTES = 4 * 1024 * 1024;

export type OwnFolderTrustUnknown = 'no_hooks' | 'not_owned' | 'unreadable' | 'too_large';
export type OwnFolderTrust =
  { state: 'trusted' } | { state: 'asks' } | { state: 'unknown'; reason: OwnFolderTrustUnknown };

/**
 * One account's own outlook for `folder` (memory and history M16a, contract
 * C11 and V3): `trusted` when its record accepts the folder or a folder above
 * it, `asks` when it does not, `unknown` with a reason when Puddle could not
 * check. It reads only this account, through the adapter's capped read, after
 * the ownership check, and never carries, writes or logs. Whether the account
 * is busy does not matter, since nothing is written. The folder need not exist.
 */
export function ownFolderTrust(
  deps: Pick<FolderTrustDeps, 'paths'>,
  adapter: AgentAdapter,
  account: Account,
  folder: string,
): OwnFolderTrust {
  const readWithin = adapter.folderTrust?.readWithin;
  if (!readWithin) return { state: 'unknown', reason: 'no_hooks' };
  try {
    assertPuddleOwnedConfigDir(deps.paths, account.config_dir);
  } catch {
    return { state: 'unknown', reason: 'not_owned' };
  }
  let held;
  try {
    held = readWithin.call(adapter.folderTrust, account, folder, OWN_FOLDER_TRUST_MAX_BYTES);
  } catch {
    return { state: 'unknown', reason: 'unreadable' };
  }
  if (held === 'accepted') return { state: 'trusted' };
  if (held === 'not_accepted') return { state: 'asks' };
  if (held === 'too_large') return { state: 'unknown', reason: 'too_large' };
  return { state: 'unknown', reason: 'unreadable' };
}

function owned(deps: FolderTrustDeps, source: Account, target: Account): void {
  assertPuddleOwnedConfigDir(deps.paths, source.config_dir);
  assertPuddleOwnedConfigDir(deps.paths, target.config_dir);
}

function kind(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

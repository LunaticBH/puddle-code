import type { Account } from '@puddle/shared';
import type { PuddlePaths } from '../../paths.js';
import type { AgentAdapter } from '../adapter.js';
import { assertPuddleOwnedConfigDir } from './owned-dir.js';

/**
 * Applies the profile's transcript retention floor to one account (SPEC §5).
 * The adapter owns the agent's setting. The core owns when it runs and checks
 * first that the directory is one Puddle created. Returns whether the adapter
 * has a floor to apply. Throws when the floor cannot be confirmed on disk.
 */
export function applyRetentionFloor(
  paths: Pick<PuddlePaths, 'profilesDir'>,
  adapter: AgentAdapter,
  account: Pick<Account, 'config_dir'>,
  days: number,
): boolean {
  if (!adapter.applyTranscriptRetention) return false;
  assertPuddleOwnedConfigDir(paths, account.config_dir);
  adapter.applyTranscriptRetention(account, days);
  return true;
}

/**
 * Applies the floor and logs a failure by account id, never with file content.
 * Returns false when the floor could not be confirmed on disk.
 */
export function applyRetentionFloorLogged(
  paths: Pick<PuddlePaths, 'profilesDir'>,
  adapter: AgentAdapter,
  account: Pick<Account, 'id' | 'config_dir'>,
  days: number,
): boolean {
  try {
    applyRetentionFloor(paths, adapter, account, days);
    return true;
  } catch (error) {
    // Error messages here name a path at most (json-file.ts, owned-dir.ts).
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`account ${account.id}: transcript retention floor not applied: ${reason}`);
    return false;
  }
}

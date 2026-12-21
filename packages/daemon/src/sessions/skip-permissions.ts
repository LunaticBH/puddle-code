import type { Account, ProfileSettings } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';

/** Which of the three gates refuses skipping, in the order they are checked. */
export type SkipRefusal = 'adapter' | 'profile' | 'account';

/**
 * The first gate that refuses a launch on `account` without permission
 * prompts, or null when all three allow it: the adapter's capability, the
 * profile gate and the account's own opt-in (SPEC §11). Huddle Start and
 * Apply report it, so the owner sees which setting to change (A6).
 */
export function skipRefusal(
  adapter: Pick<AgentAdapter, 'capabilities'>,
  settings: Pick<ProfileSettings, 'allowSkipPermissions'>,
  account: Pick<Account, 'skip_permissions_default'>,
): SkipRefusal | null {
  if (!adapter.capabilities.skipPermissions) return 'adapter';
  if (settings.allowSkipPermissions !== true) return 'profile';
  if (!account.skip_permissions_default) return 'account';
  return null;
}

/**
 * Whether a launch on `account` may run without permission prompts (SPEC §11):
 * the profile gate, the account's own opt-in and the adapter's capability. A
 * launch skips them only when the session asked for it as well. Shared by the
 * launch itself, by the switch, which must know before it stops anything
 * whether the other account would ask (K12), and by huddle spawns (A6).
 */
export function skipPermitted(
  adapter: Pick<AgentAdapter, 'capabilities'>,
  settings: Pick<ProfileSettings, 'allowSkipPermissions'>,
  account: Pick<Account, 'skip_permissions_default'>,
): boolean {
  return skipRefusal(adapter, settings, account) === null;
}

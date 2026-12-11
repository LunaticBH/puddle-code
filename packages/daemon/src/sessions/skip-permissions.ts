import type { Account, ProfileSettings } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';

/**
 * Whether a launch on `account` may run without permission prompts (SPEC §11):
 * the profile gate, the account's own opt-in and the adapter's capability. A
 * launch skips them only when the session asked for it as well. Shared by the
 * launch itself and by the switch, which must know before it stops anything
 * whether the other account would ask (K12).
 */
export function skipPermitted(
  adapter: Pick<AgentAdapter, 'capabilities'>,
  settings: Pick<ProfileSettings, 'allowSkipPermissions'>,
  account: Pick<Account, 'skip_permissions_default'>,
): boolean {
  return (
    adapter.capabilities.skipPermissions &&
    settings.allowSkipPermissions === true &&
    account.skip_permissions_default
  );
}

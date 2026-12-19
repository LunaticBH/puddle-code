/**
 * Where the continue operation gets an agent's continue seed (memory and
 * history M16c). It lives outside `history/continue/` on purpose: that folder
 * stays agent-neutral and imports nothing of an agent, so the operation
 * receives the seed as plain data through this function.
 *
 * Synchronous, and reads only the account row and the adapter's constant data.
 */
import { continueSeedDigest } from '../agents/continue-seed.js';
import type { AdapterRegistry } from '../agents/registry.js';
import type { AccountStore } from '../db/stores/accounts.js';
import { ApiError } from '../http/errors.js';
import type { ContinueSeedData } from './continue/service.js';

export function continueSeedSource(deps: {
  accounts: Pick<AccountStore, 'get'>;
  adapters: Pick<AdapterRegistry, 'get'>;
}): (profile: string, accountId: number) => ContinueSeedData {
  return (profile, accountId) => {
    const account = deps.accounts.get(accountId);
    if (account.profile_id !== profile)
      throw ApiError.badRequest('foreign_account', 'The account does not belong to this profile.');
    const adapter = deps.adapters.get(account.agent_type);
    if (!adapter.continueSeed)
      throw ApiError.conflict(
        'continue_unsupported',
        'This agent cannot continue an archived chat.',
      );
    const seed = adapter.continueSeed();
    // A programming error, answered 500: a seed's digest is computed over its own text.
    if (continueSeedDigest(seed) !== seed.digest)
      throw new Error('continue seed digest does not match');
    return {
      instructions: seed.instructions,
      files: seed.files.map((file) => ({ path: file.path, text: file.text })),
      editPaths: [...seed.editPaths],
      digest: seed.digest,
    };
  };
}

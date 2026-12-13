import type { Account } from '@puddle/shared';
import { ApiError } from '../../http/errors.js';
import type { AgentAdapter } from '../adapter.js';

/**
 * An agent that keeps one sign-in for the computer user (K23,
 * `singleAccountPerHost`) has at most one account on the host, in any
 * profile: a second would only drive the same sign-in under another name.
 * Throws 409 `single_account` with the adapter's note when one exists.
 * Synchronous, so a caller that checks right before its insert leaves no
 * gap for another request to fill.
 */
export function assertSingleAccountFree(
  accounts: { list(): Account[] },
  adapter: Pick<AgentAdapter, 'id' | 'singleAccountPerHost'>,
): void {
  const rule = adapter.singleAccountPerHost;
  if (rule === undefined) return;
  if (accounts.list().some((account) => account.agent_type === adapter.id))
    throw ApiError.conflict('single_account', rule.note);
}

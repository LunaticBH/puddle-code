import { Hono } from 'hono';
import {
  continueCapacityQuerySchema,
  type Account,
  type ContinueCapacity,
  type Session,
} from '@puddle/shared';
import { accountUsageReads, type UsageReadDeps } from '../../agents/accounts/usage-reads.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import { continueCapacity } from '../../sessions/migration/capacity.js';
import { ApiError } from '../errors.js';

/**
 * `GET /api/sessions/:id/continue-capacity` (fork 81, SPEC §5 and §6, K19): each
 * other account's capacity for the session's model, for the chat's limit
 * banner. `limit_model` is the model of the limit the chat shows. Local/SSH
 * only: neither the connector nor profile access admits it.
 */
export function continueCapacityRoutes(
  deps: Omit<UsageReadDeps, 'accounts'> & {
    service: {
      get(id: string): Pick<Session, 'kind' | 'agent_type' | 'account_id' | 'agent_model'>;
    };
    accounts: Pick<AccountStore, 'get' | 'list'>;
    adapters: Pick<AdapterRegistry, 'get'>;
  },
): Hono {
  const usage = accountUsageReads(deps);
  return new Hono().get('/:id/continue-capacity', (c) => {
    // One value per key, and no key the daemon would ignore.
    const single: Record<string, string> = {};
    for (const [key, values] of Object.entries(c.req.queries())) {
      if (values.length !== 1) throw invalidQuery();
      single[key] = values[0]!;
    }
    const query = continueCapacityQuerySchema.safeParse(single);
    if (!query.success) throw invalidQuery();
    const session = deps.service.get(c.req.param('id'));
    return c.json<ContinueCapacity>(
      continueCapacity(
        {
          accounts: deps.accounts,
          adapters: deps.adapters,
          subscription: (adapter, account: Account) => usage.subscription(adapter, account),
          ...(deps.now ? { now: deps.now } : {}),
        },
        session,
        query.data.limit_model,
      ),
    );
  });
}

const invalidQuery = () =>
  ApiError.badRequest('invalid_query', 'The only query is limit_model, a plain model name.');

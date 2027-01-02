import { Hono, type Context } from 'hono';
import {
  profileParityQuerySchema,
  type ConnectorsCheckResponse,
  type ProfileParity,
} from '@puddle/shared';
import { checkConnectors, profileParity, type ParityDeps } from '../../agents/accounts/parity.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import { ApiError } from '../errors.js';
import { hexIdParam } from '../validate.js';

/**
 * Profile parity (fork protocol 54, SPEC §6), mounted under /api/profiles. Both
 * routes start agent processes on the host and name host accounts, so they are
 * local and SSH only: neither is in the remote allowlist.
 */
export function parityRoutes(
  deps: Omit<ParityDeps, 'adapters' | 'profiles'> & {
    adapters: Pick<AdapterRegistry, 'get' | 'has'>;
    profiles: Pick<ProfileStore, 'get' | 'getSettings'>;
  },
): Hono {
  /** The profile (404), and an agent this daemon knows (400 without one, 404 unknown). */
  function target(c: Context): { profileId: string; agent: string } {
    const profile = deps.profiles.get(hexIdParam(c));
    const query = profileParityQuerySchema.safeParse({ agent: c.req.query('agent') });
    if (!query.success) throw ApiError.badRequest('invalid_request', 'agent: required');
    if (!deps.adapters.has(query.data.agent)) throw ApiError.notFound('agent', query.data.agent);
    return { profileId: profile.id, agent: query.data.agent };
  }

  return new Hono()
    .get('/:id/parity', async (c) => {
      const { profileId, agent } = target(c);
      return c.json<ProfileParity>(await profileParity(deps, profileId, agent));
    })
    .post('/:id/parity/connectors', async (c) => {
      const { profileId, agent } = target(c);
      return c.json<ConnectorsCheckResponse>(await checkConnectors(deps, profileId, agent));
    });
}

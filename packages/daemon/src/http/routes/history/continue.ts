/**
 * Continuing an archived chat (application 28.85, memory and history M16b,
 * SPEC §6 "History archive"). Local and SSH only: the profile access
 * middleware refuses every history path for a remote lease, and the
 * connector has no row.
 *
 * - `GET /api/profiles/:id/history/archive/:uuid/continue/preflight?account_id=`:
 *   what a continue of this chat with this account would meet. It changes
 *   nothing: no file, no row, no account setting.
 *
 * Refusals: 400 `invalid_id`, `invalid_chat`, `invalid_query`,
 * `foreign_account` or `unknown_agent_type`, 404 `not_found` (profile,
 * account or chat), 409 `continue_unsupported`, then the archive's own mapped
 * errors for reading the chat's front matter (409 `history_archive_newer` or
 * `history_path_unsafe`, 503 `history_archive_changed`, `host_maintenance` or
 * `history_unavailable`). Every later check is a field of the reply.
 */
import { Hono } from 'hono';
import { historyContinuePreflightQuerySchema } from '@puddle/shared';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import {
  continuePreflight,
  type ContinuePreflightDeps,
} from '../../../history/continue-preflight.js';
import { hexIdParam } from '../../validate.js';
import { chatUuid, mapped, query } from './archive.js';

export interface HistoryContinueRouteDeps extends Omit<ContinuePreflightDeps, 'profiles'> {
  profiles: Pick<ProfileStore, 'get' | 'getSettings'>;
}

export function historyContinueRoutes(deps: HistoryContinueRouteDeps): Hono {
  return new Hono().get('/:id/history/archive/:uuid/continue/preflight', async (c) => {
    const profile = deps.profiles.get(hexIdParam(c)).id;
    const uuid = chatUuid(c);
    const { account_id } = query(c, historyContinuePreflightQuerySchema);
    c.header('cache-control', 'no-store');
    return c.json(
      await mapped(() => continuePreflight(deps, { profile, uuid, accountId: account_id })),
    );
  });
}

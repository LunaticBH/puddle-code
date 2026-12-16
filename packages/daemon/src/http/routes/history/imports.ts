/**
 * Claude app export imports (application 28.77, memory and history M5, SPEC
 * §6 "History imports"). Local and SSH only: the profile access middleware
 * refuses every path here for a remote lease, and the connector has no row.
 *
 * - `POST /api/profiles/:id/history/imports`: a multipart upload of one
 *   `account_id` field then 1 to 8 ZIP parts, streamed into staging. The reply
 *   is 202 once the body is staged, and the import then runs outside any
 *   request.
 * - `GET .../imports`: the running import and the last one that ended.
 * - `GET .../imports/:import`: one import, with its report once it has ended.
 * - `DELETE .../imports/:import`: cancel at the next conversation boundary,
 *   or the upload at once. Idempotent.
 */
import { Hono } from 'hono';
import { historyImportIdSchema } from '@puddle/shared';
import type { AccountStore } from '../../../db/stores/accounts.js';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import type { HistoryImports } from '../../../history/import/coordinator.js';
import type { ArchiveAccount } from '../../../history/archive/store.js';
import { ApiError } from '../../errors.js';
import { hexIdParam } from '../../validate.js';
import { historyApiError } from './errors.js';

export interface HistoryImportRouteDeps {
  profiles: Pick<ProfileStore, 'get'>;
  accounts: Pick<AccountStore, 'get'>;
  historyImports: Pick<HistoryImports, 'upload' | 'list' | 'get' | 'cancel'>;
}

async function mapped<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw historyApiError(error);
  }
}

function importId(raw: string | undefined): string {
  const parsed = historyImportIdSchema.safeParse(raw);
  if (!parsed.success) throw ApiError.badRequest('invalid_import', 'Not an import id');
  return parsed.data;
}

export function historyImportRoutes(deps: HistoryImportRouteDeps): Hono {
  /** An account of exactly this profile, else 400. */
  const accountOf =
    (profile: string) =>
    (raw: string): ArchiveAccount => {
      const id = /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : NaN;
      let account;
      try {
        account = Number.isSafeInteger(id) ? deps.accounts.get(id) : null;
      } catch {
        account = null;
      }
      if (!account || account.profile_id !== profile) {
        throw ApiError.badRequest('invalid_account', "Choose one of this profile's accounts");
      }
      return { id: account.id, label: account.label };
    };

  return new Hono()
    .post('/:id/history/imports', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const state = await mapped(() =>
        deps.historyImports.upload(profile, c.req.raw, accountOf(profile)),
      );
      return c.json(state, 202);
    })
    .get('/:id/history/imports', (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      return c.json(deps.historyImports.list(profile));
    })
    .get('/:id/history/imports/:import', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const id = importId(c.req.param('import'));
      return c.json(await mapped(() => deps.historyImports.get(profile, id)));
    })
    .delete('/:id/history/imports/:import', (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const id = importId(c.req.param('import'));
      deps.historyImports.cancel(profile, id);
      return c.body(null, 204);
    });
}

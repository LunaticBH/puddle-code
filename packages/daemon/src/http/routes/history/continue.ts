/**
 * Continuing an archived chat (SPEC §6 "History archive"). Local and SSH only:
 * the profile access middleware refuses every path here for a remote lease,
 * and the connector has no row. Every refusal is one of
 * `HISTORY_CONTINUE_REFUSALS`, and comes before the first write.
 *
 * - `GET /api/profiles/:id/history/archive/:uuid/continue/preflight?account_id=`
 *   (fork 95, M16b): what a continue of this chat with this account would meet.
 *   It changes nothing: no file, no row, no account setting.
 * - `POST /api/profiles/:id/history/archive/:uuid/continue` (fork 96, M16d):
 *   `{ name, account_id }`, answered 202 with the operation's state once every
 *   check passed. The work runs outside the request.
 * - `GET /api/profiles/:id/history/continues` (fork 96): `{ running, last }`.
 * - `DELETE /api/profiles/:id/history/continues/:continue` (fork 96): 204 before
 *   the commit point or for the last one that ended failed or cancelled, 409
 *   `history_continue_committed` after it, 404 for any other id.
 * - `GET /api/projects/:id/continued` (fork 96): the chat a project continues,
 *   from one bounded read of its `history/source.json`, or null.
 *
 * The preflight's refusals: 400 `invalid_id`, `invalid_chat`, `invalid_query`,
 * `foreign_account` or `unknown_agent_type`, 404 `not_found` (profile,
 * account or chat), 409 `continue_unsupported`, then the archive's own mapped
 * errors for reading the chat's front matter (409 `history_path_unsafe`, 503
 * `history_archive_changed`, `host_maintenance` or `history_unavailable`).
 * Every later check is a field of the reply.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  HISTORY_CONTINUE_REFUSALS,
  historyContinuedSchema,
  historyContinuePreflightQuerySchema,
  historyContinueSchema,
  historyContinueStartRequestSchema,
} from '@puddle/shared';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import type { ProjectStore } from '../../../db/stores/projects.js';
import type { RepoStore } from '../../../db/stores/repos.js';
import {
  continuePreflight,
  type ContinuePreflightDeps,
} from '../../../history/continue-preflight.js';
import type { HistoryContinues } from '../../../history/continue/service.js';
import { readContinueSource } from '../../../history/continue/source.js';
import { ApiError } from '../../errors.js';
import { hexIdParam, parseBody } from '../../validate.js';
import { chatUuid, mapped, query } from './archive.js';

/** The start's body bound: a name of 100 characters fits many times over. */
const START_BODY_BYTES = 4_096;

export interface HistoryContinueRouteDeps extends Omit<
  ContinuePreflightDeps,
  'profiles' | 'historyContinues'
> {
  profiles: Pick<ProfileStore, 'get' | 'getSettings'>;
  /** The operation (M16c). Without it only the preflight is served. */
  historyContinues?: Pick<HistoryContinues, 'start' | 'list' | 'cancel' | 'running'>;
}

/**
 * Keeps a start's refusal inside `HISTORY_CONTINUE_REFUSALS`. The launch
 * check forwards whatever `SessionService.preflightLaunch` refuses with, so a
 * code it gains later, or a listed code with another status, would otherwise
 * reach the wire unlisted. Such a refusal becomes 409 `agent_launch_failed`
 * with a fixed message, and only its code and status are logged. 500
 * `internal` is any route's, and passes as it is.
 */
async function closed<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof ApiError) || error.code === 'internal') throw error;
    if (HISTORY_CONTINUE_REFUSALS[error.code]?.status === error.status) throw error;
    console.warn(
      `history continue: refusal ${error.code} (${error.status}) is not in the closed list`,
    );
    throw ApiError.conflict('agent_launch_failed', 'The account cannot start a session now.');
  }
}

export function historyContinueRoutes(deps: HistoryContinueRouteDeps): Hono {
  const app = new Hono().get('/:id/history/archive/:uuid/continue/preflight', async (c) => {
    const profile = deps.profiles.get(hexIdParam(c)).id;
    const uuid = chatUuid(c);
    const { account_id } = query(c, historyContinuePreflightQuerySchema);
    c.header('cache-control', 'no-store');
    return c.json(
      await mapped(() => continuePreflight(deps, { profile, uuid, accountId: account_id })),
    );
  });
  const continues = deps.historyContinues;
  if (!continues) return app;
  return app
    .use(
      '/:id/history/archive/:uuid/continue',
      bodyLimit({
        maxSize: START_BODY_BYTES,
        onError: (c) =>
          c.json(
            {
              error: { code: 'request_too_large', message: 'The request is larger than 4 KiB.' },
            },
            413,
          ),
      }),
    )
    .post('/:id/history/archive/:uuid/continue', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const uuid = chatUuid(c);
      const body = await parseBody(c, historyContinueStartRequestSchema);
      const state = await closed(() =>
        mapped(() =>
          continues.start({ profile, uuid, name: body.name, accountId: body.account_id }),
        ),
      );
      c.header('cache-control', 'no-store');
      return c.json(historyContinueSchema.parse(state), 202);
    })
    .get('/:id/history/continues', (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      c.header('cache-control', 'no-store');
      return c.json(continues.list(profile));
    })
    .delete('/:id/history/continues/:continue', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const id = c.req.param('continue');
      if (!/^[0-9a-f]{16}$/.test(id))
        throw ApiError.badRequest('invalid_continue', 'Not a continue id');
      await mapped(async () => continues.cancel(profile, id));
      return c.body(null, 204);
    });
}

/**
 * `GET /api/projects/:id/continued` (fork 96): one bounded read, asked only for
 * a chat project. A local or SSH lease is host-wide, so it answers for a
 * project of any profile, as `GET /api/projects/:id` does. Only `uuid` and
 * `built_at` leave `source.json`, never its title.
 */
export function historyContinuedRoutes(deps: {
  projects: Pick<ProjectStore, 'get'>;
  repos: Pick<RepoStore, 'get'>;
}): Hono {
  return new Hono().get('/:id/continued', async (c) => {
    const project = deps.projects.get(hexIdParam(c));
    c.header('cache-control', 'no-store');
    if (project.kind !== 'chat') return c.json(historyContinuedSchema.parse({ continued: null }));
    const folder = deps.repos.get(project.repo_id).path;
    const read = await mapped(() => readContinueSource(folder));
    return c.json(
      historyContinuedSchema.parse({
        continued:
          read.state === 'whole'
            ? { uuid: read.source.uuid, built_at: read.source.built_at }
            : null,
      }),
    );
  });
}

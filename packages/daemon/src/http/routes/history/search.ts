/**
 * Past-chat search (application 28.79, memory and history M9a, SPEC §6
 * "History search"). Local and SSH only: the profile access middleware
 * refuses every history path for a remote lease, and the connector has no
 * row for it.
 *
 * `GET /api/profiles/:id/history/search?q=&scope=&project=&limit=&client=`
 *
 * The query holds what the owner typed. It must never be logged, put in an
 * error message or echoed anywhere but the search itself.
 */
import { Hono, type Context } from 'hono';
import { historySearchQuerySchema, type HistorySearchQuery } from '@puddle/shared';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import type { ProjectStore } from '../../../db/stores/projects.js';
import type { HistorySearch } from '../../../history/search-service.js';
import { ApiError } from '../../errors.js';
import { hexIdParam } from '../../validate.js';
import { historyApiError } from './errors.js';

export interface HistorySearchRouteDeps {
  profiles: Pick<ProfileStore, 'get'>;
  projects: Pick<ProjectStore, 'get'>;
  historySearch: Pick<HistorySearch, 'search'>;
}

/** The query, with a repeated key refused as an unknown one is. */
function searchQuery(c: Context): HistorySearchQuery {
  const single: Record<string, string> = {};
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (values.length !== 1) throw invalid();
    single[key] = values[0]!;
  }
  const parsed = historySearchQuerySchema.safeParse(single);
  if (!parsed.success) throw invalid();
  return parsed.data;
}

const invalid = () => ApiError.badRequest('invalid_query', 'The query is not valid');

export function historySearchRoutes(deps: HistorySearchRouteDeps): Hono {
  return new Hono().get('/:id/history/search', async (c) => {
    const profile = deps.profiles.get(hexIdParam(c)).id;
    const query = searchQuery(c);
    if (query.project !== undefined) {
      const project = deps.projects.get(query.project);
      if (project.profile_id !== profile) throw ApiError.notFound('project', query.project);
    }
    c.header('cache-control', 'no-store');
    try {
      return c.json(await deps.historySearch.search(profile, query, c.req.raw.signal));
    } catch (error) {
      throw historyApiError(error);
    }
  });
}

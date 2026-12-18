import {
  historySearchResponseSchema,
  normaliseHistorySearchQuery,
  type HistorySearchResponse,
  type HistorySearchScope,
} from '@puddle/shared';
import { api } from '../../../lib/transport/api';
import { search } from '../query-string';

/**
 * One past-chat search (application 28.79, memory and history M11a), local
 * and SSH only. The reply is parsed with the shared strict schema as it is: a
 * body that does not parse is a failure, never a partial render. A later field
 * added to the reply must be asked for by the caller, so this page never meets
 * a field it refuses.
 */
export interface SearchHistoryRequest {
  q: string;
  scope: HistorySearchScope;
  /** Null searches the whole profile, and is left out of the query. */
  project: string | null;
  client: string;
}

export async function searchHistory(
  profile: string,
  { q, scope, project, client }: SearchHistoryRequest,
  signal: AbortSignal,
): Promise<HistorySearchResponse> {
  const query = search({
    q: normaliseHistorySearchQuery(q),
    scope,
    project: project ?? undefined,
    client,
  });
  const body = await api<unknown>(
    'GET',
    `/api/profiles/${profile}/history/search${query}`,
    undefined,
    signal,
  );
  return historySearchResponseSchema.parse(body);
}

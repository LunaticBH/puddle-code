import { useRef } from 'react';
import { useQuery, type QueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  historyContinueListSchema,
  historyContinuePreflightSchema,
  historyContinueSchema,
  historyContinuedSchema,
  type HistoryContinue,
  type HistoryContinueList,
  type HistoryContinuePreflight,
  type HistoryContinueStartRequest,
  type HistoryContinued,
} from '@puddle/shared';
import { NO_RECONNECT_READ } from '../../../lib/queries/missed-events';
import { api } from '../../../lib/transport/api';
import { continuedProjectId } from './empty-chat';

/**
 * The continue routes (application 28.85 and 28.86, memory and history M16b
 * and M16d). Local and SSH only: the action never shows on a remote
 * transport. Every reply is parsed with its shared schema.
 */

const history = (profile: string) => `/api/profiles/${profile}/history`;

/** The key prefix of one chat's preflights, for every account. */
export function continuePreflightBase(profile: string, uuid: string): readonly unknown[] {
  return ['history-continue-preflight', profile, uuid];
}

/**
 * Drops the cached preflights under a key prefix when a chat's continue is
 * first read done (D10). Only the ones no mounted dialog observes: removing
 * an observed one makes its observer build and fetch a new query, beside the
 * one read E5 or Continue again makes.
 */
export function dropContinuePreflights(client: QueryClient, key: readonly unknown[]): void {
  client.removeQueries({ queryKey: key, type: 'inactive' });
}

export function continuePreflightKey(
  profile: string,
  uuid: string,
  accountId: number | null,
): readonly unknown[] {
  return [...continuePreflightBase(profile, uuid), accountId];
}

export async function fetchContinuePreflight(
  profile: string,
  uuid: string,
  accountId: number,
  signal?: AbortSignal,
): Promise<HistoryContinuePreflight> {
  const reply = await api<unknown>(
    'GET',
    `${history(profile)}/archive/${uuid}/continue/preflight?account_id=${accountId}`,
    undefined,
    signal,
  );
  return historyContinuePreflightSchema.parse(reply);
}

/**
 * The preflight's query (brief D7): read only for a chosen account, never
 * retried, never kept, and never read again on a return to the window or a
 * reconnect. Check again and a changed running continue call `refetch()`.
 */
export function continuePreflightQuery(profile: string, uuid: string, accountId: number | null) {
  return {
    queryKey: continuePreflightKey(profile, uuid, accountId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchContinuePreflight(profile, uuid, accountId!, signal),
    enabled: accountId !== null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always' as const,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  };
}

export function useContinuePreflight(profile: string, uuid: string, accountId: number | null) {
  return useQuery(continuePreflightQuery(profile, uuid, accountId));
}

/** The one start. No abort signal: closing the dialog never cancels it. */
export async function startContinue(
  profile: string,
  uuid: string,
  body: HistoryContinueStartRequest,
): Promise<HistoryContinue> {
  const reply = await api<unknown>('POST', `${history(profile)}/archive/${uuid}/continue`, body);
  return historyContinueSchema.parse(reply);
}

export async function readContinues(profile: string): Promise<HistoryContinueList> {
  const reply = await api<unknown>('GET', `${history(profile)}/continues`);
  return historyContinueListSchema.parse(reply);
}

export function cancelContinue(profile: string, id: string): Promise<void> {
  return api<void>('DELETE', `${history(profile)}/continues/${id}`);
}

/** The key of one project's continued read (M17b). */
export function projectContinuedKey(projectId: string): readonly ['history-continued', string] {
  return ['history-continued', projectId];
}

/** Whether a project continues a chat: its whole `history/source.json`, or null. */
export async function fetchProjectContinued(
  projectId: string,
  signal?: AbortSignal,
): Promise<HistoryContinued> {
  const reply = await api<unknown>(
    'GET',
    `/api/projects/${projectId}/continued`,
    undefined,
    signal,
  );
  return historyContinuedSchema.parse(reply);
}

/**
 * The continued read's query (M17b, decision 6): asked at most once per
 * project per window and kept, never retried, never read again on a return
 * to the window or a reconnect. A project id becomes visible only after its
 * source is whole, so nothing invalidates it. The default `retryOnMount`
 * stays, so a view mounted again after a failure asks once more. An id of
 * another shape is never put in a path (decision 9).
 */
export function projectContinuedQuery(projectId: string) {
  return {
    queryKey: projectContinuedKey(projectId),
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchProjectContinued(projectId, signal),
    enabled: continuedProjectId(projectId),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // A failure stands until the view mounts again, also after an outage.
    meta: NO_RECONNECT_READ,
  };
}

/**
 * Keeps the read enabled for the rest of a mounted view once it was needed
 * for a project (M17b review). Turning `enabled` back on asks again whenever
 * the query holds no data, so a failed read would be asked on every return
 * of the chat to a settled status. Only the latch keeps that from happening:
 * enabled while not needed, the query reads only on mount, focus or
 * reconnect, and the options turn all three off for a mounted view.
 * Changes nothing on screen: the callers still show the line only when the
 * read is needed now.
 */
export function continuedReadLatch(): (projectId: string, needed: boolean) => boolean {
  let asked: string | null = null;
  return (projectId, needed) => {
    if (needed) asked = projectId;
    return asked === projectId;
  };
}

export function useProjectContinued(
  projectId: string,
  enabled: boolean,
): UseQueryResult<HistoryContinued> {
  const latch = useRef<ReturnType<typeof continuedReadLatch> | null>(null);
  latch.current ??= continuedReadLatch();
  return useQuery({
    ...projectContinuedQuery(projectId),
    enabled: latch.current(projectId, enabled) && continuedProjectId(projectId),
  });
}

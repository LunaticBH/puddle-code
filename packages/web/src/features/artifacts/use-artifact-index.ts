/**
 * The Artifacts navigator's data (artifacts and schedules A2, roadmap 3.1 and
 * D2). Whether the mode is offered is read from the cache alone, so showing
 * the icon costs no request. The index is read through the existing file
 * route, once when the mode opens, on window focus, when a session of the
 * project ends a turn and after Puddle saves the file. There is no poll and
 * no watcher, and nothing runs while the mode is closed.
 */
import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { UNTITLED_SESSION, type FileResponse, type TreeResponse } from '@puddle/shared';
import { api, ApiError } from '../../lib/transport/api';
import { rootParam, worktreeTreeQuery } from '../../lib/queries/worktree-queries';
import { wsManager, type StatusEvent } from '../../lib/transport/ws';
import { shownStatus } from '../workspace/sessions/shown-status';
import { ARTIFACT_INDEX_PATH, artifactIndexKey } from './index-key';
import { parseArtifactIndex, type ArtifactIndex } from './index-parser';

/** Where the index is read: the file route's session id and root, and the folder they name. */
export interface ArtifactIndexTarget {
  sid: string;
  root: string | undefined;
  directory: string;
}

/**
 * A chat project reads its own folder through the directory target (the nil
 * session id with `?root=`). Any other project reads the worktree the
 * sidebar is bound to. Null when there is nothing to read.
 */
export function artifactIndexTarget(input: {
  chatProject: boolean;
  /** The project's folder, when the host serves directory targets. */
  projectDirectory: string | null;
  session: { id: string; worktree_path: string } | null;
  root: string | undefined;
}): ArtifactIndexTarget | null {
  if (input.chatProject && input.projectDirectory !== null)
    return {
      sid: UNTITLED_SESSION,
      root: input.projectDirectory,
      directory: input.projectDirectory,
    };
  if (input.session === null) return null;
  return {
    sid: input.session.id,
    root: input.root,
    directory: input.root ?? input.session.worktree_path,
  };
}

/** The root listing as the tree caches it, observed without ever requesting it. */
export function cachedRootTree(sid: string | undefined, root: string | undefined) {
  return { ...worktreeTreeQuery(sid, '', root), enabled: false };
}

/** Chat projects always offer the mode, other projects when the cached root holds `artifacts/`. */
export function artifactsOffered(input: {
  chatProject: boolean;
  rootTree: TreeResponse | undefined;
}): boolean {
  if (input.chatProject) return true;
  return (
    input.rootTree?.entries.some((entry) => entry.name === 'artifacts' && entry.type === 'dir') ??
    false
  );
}

/** The read's answer: no index yet, or the parsed index. */
export type ArtifactIndexRead = { state: 'missing' } | { state: 'read'; index: ArtifactIndex };

/** The index read: no interval, no retry, refreshed on focus and by the events below. */
export function artifactIndexQuery(target: ArtifactIndexTarget) {
  return {
    queryKey: artifactIndexKey(target.directory),
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ArtifactIndexRead> => {
      try {
        const file = await api<FileResponse>(
          'GET',
          `/api/worktrees/${target.sid}/file?path=${encodeURIComponent(ARTIFACT_INDEX_PATH)}${rootParam(target.root)}`,
          undefined,
          signal,
        );
        if (file.content === null) throw new Error('INDEX.md is not a text file.');
        return { state: 'read', index: parseArtifactIndex(file.content) };
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return { state: 'missing' };
        throw error;
      }
    },
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  };
}

const TURN_ENDS = new Set(['waiting_input', 'exited', 'interrupted']);

/**
 * A status listener that refreshes the index when a session of the project
 * reaches the end of a turn. A repeat of the status it last showed is not a
 * new end. Sessions of other projects are never remembered or refreshed for.
 */
export function turnEndRefresher(
  qc: QueryClient,
  target: Pick<ArtifactIndexTarget, 'directory'>,
  inProject: (session: string) => boolean,
): (event: StatusEvent) => void {
  const last = new Map<string, string>();
  return (event) => {
    if (!inProject(event.session)) return;
    const status = shownStatus(event);
    const previous = last.get(event.session);
    last.set(event.session, status);
    if (previous === status || !TURN_ENDS.has(status)) return;
    void qc.invalidateQueries(
      { queryKey: artifactIndexKey(target.directory) },
      { cancelRefetch: false },
    );
  };
}

/** Whether this project offers the mode, from the cache only. */
export function useArtifactsOffered(input: {
  chatProject: boolean;
  sid: string | undefined;
  root: string | undefined;
}): boolean {
  const tree = useQuery<TreeResponse>(cachedRootTree(input.sid, input.root));
  return artifactsOffered({ chatProject: input.chatProject, rootTree: tree.data });
}

/** The index while the mode is mounted, refreshed at each turn end of the project's sessions. */
export function useArtifactIndex(target: ArtifactIndexTarget, sessionIds: readonly string[]) {
  const qc = useQueryClient();
  const ids = useRef(sessionIds);
  ids.current = sessionIds;
  const directory = target.directory;
  useEffect(
    () =>
      wsManager.onStatus(
        turnEndRefresher(qc, { directory }, (session) => ids.current.includes(session)),
      ),
    [qc, directory],
  );
  return useQuery(artifactIndexQuery(target));
}

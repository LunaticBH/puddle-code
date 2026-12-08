import { useQuery } from '@tanstack/react-query';
import {
  REPO_WORKTREE_LIST_FEATURE,
  repoWorktreeListResponseSchema,
  supportsApplicationFeature,
} from '@puddle/shared';
import { useDaemonVersion } from '../../../lib/queries/queries';
import { api } from '../../../lib/transport/api';
import { browserTransport } from '../../../lib/transport/browser-transport';

/** The worktree list changes only through a session or a prune, so ten seconds is plenty. */
export const WORKTREE_LIST_STALE_MS = 10_000;

/** Under the repository's worktree prefix, so every invalidation of it reaches this one. */
export function worktreeListKey(repoId: number | undefined) {
  return ['repo-worktrees', repoId, 'list'] as const;
}

/**
 * The lean view (28.58) skips a git status and a local-only read per worktree and the
 * orphan branches, none of which the new-session dialogue shows. It is local/SSH only: the
 * remote connector refuses the parameter, and an older or unknown host gets the full read.
 */
export function worktreeListPath(
  repoId: number,
  protocol: { major: number; minor: number } | undefined,
  local: boolean,
): string {
  const lean = local && supportsApplicationFeature(protocol, REPO_WORKTREE_LIST_FEATURE);
  return `/api/repos/${repoId}/worktrees${lean ? '?view=list' : ''}`;
}

/** The checked-out worktrees of a repository, for the new-session dialogue's join picker. */
export function useWorktreeList(repoId: number | undefined) {
  const version = useDaemonVersion();
  const local = !browserTransport() || import.meta.env.MODE === 'ui-preview';
  return useQuery({
    queryKey: worktreeListKey(repoId),
    queryFn: async ({ signal }) =>
      repoWorktreeListResponseSchema.parse(
        await api(
          'GET',
          worktreeListPath(repoId!, version.data?.protocol, local),
          undefined,
          signal,
        ),
      ),
    enabled: repoId !== undefined,
    staleTime: WORKTREE_LIST_STALE_MS,
  });
}

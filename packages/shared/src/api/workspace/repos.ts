import { z } from 'zod';
import { isoTimestamp, rowId } from '../common.js';

export const repoSchema = z.object({
  id: rowId,
  path: z.string(),
  /** Empty follows the branch currently checked out at path, resolved for each new session. */
  default_base_branch: z.string(),
  onboarding_notes: z.string().nullable(),
  fetch_enabled: z.boolean(),
  last_fetched_at: isoTimestamp.nullable(),
});
export type Repo = z.infer<typeof repoSchema>;

/** GET /api/repos items: repo plus worktree dirs on disk that no session row claims. */
export const repoWithOrphansSchema = repoSchema.extend({
  orphan_worktrees: z.array(z.string()),
});
export type RepoWithOrphans = z.infer<typeof repoWithOrphansSchema>;

export const createRepoRequestSchema = z.object({
  path: z.string().min(1),
  /** Empty or omitted follows the clone's current branch for each new session. */
  default_base_branch: z.string().optional(),
  onboarding_notes: z.string().nullable().optional(),
  fetch_enabled: z.boolean().optional(),
});

/** One branch in GET /api/repos/:id/branches, annotated when a puddle session owns it. */
export const repoBranchSchema = z.object({
  name: z.string(),
  is_session: z.boolean(),
  session_title: z.string().nullable(),
});
export type RepoBranch = z.infer<typeof repoBranchSchema>;

/** GET /api/repos/:id/branches — local and fetched remote heads, deduped. */
export const repoBranchesResponseSchema = z.object({
  branches: z.array(repoBranchSchema),
});
export type RepoBranchesResponse = z.infer<typeof repoBranchesResponseSchema>;

/** One checked-out git worktree of a repo (GET /api/repos/:id/worktrees). */
export const worktreeInfoSchema = z.object({
  /** The directory. For the primary worktree this is the repo's own clone path. */
  path: z.string(),
  /** The branch checked out there; null when detached. */
  branch: z.string().nullable(),
  /** True for the repo's own clone (the main working tree — never removed by puddle). */
  is_primary: z.boolean(),
  /**
   * Whether the working tree has uncommitted changes. Present on the worktrees
   * list (which computes it); omitted where a lean list is enough. A dirty
   * worktree cannot be pruned (its changes would be lost).
   */
  dirty: z.boolean().optional(),
  /**
   * Whether the branch has commits that are on no remote (purely local work).
   * Pruning such a worktree asks for confirmation. Present on the worktrees list.
   */
  local_only: z.boolean().optional(),
});
export type WorktreeInfo = z.infer<typeof worktreeInfoSchema>;

/** A local branch with no worktree checked out — deletable in the manager. */
export const orphanBranchSchema = z.object({
  name: z.string(),
  /** Branch has commits on no remote; deleting it discards that work. */
  local_only: z.boolean(),
});
export type OrphanBranch = z.infer<typeof orphanBranchSchema>;

/**
 * GET /api/repos/:id/worktrees — every git worktree currently checked out, plus
 * the local branches that have none (orphaned; the worktree manager can delete
 * those). Also the response of a prune / branch-delete, so the UI refreshes.
 */
export const repoWorktreesResponseSchema = z.object({
  worktrees: z.array(worktreeInfoSchema),
  orphan_branches: z.array(orphanBranchSchema),
});
export type RepoWorktreesResponse = z.infer<typeof repoWorktreesResponseSchema>;

/** 28.58: `GET /api/repos/:id/worktrees?view=list` asks for the lean list only. */
export const REPO_WORKTREE_LIST_FEATURE = { major: 28, minor: 58 } as const;

/**
 * The query of `GET /api/repos/:id/worktrees`. `view=list` (28.58, local/SSH only) skips
 * the per-worktree status and the orphan branches, which start a git process each, for a
 * caller that shows only the checked-out list (the new-session dialogue).
 */
export const repoWorktreesQuerySchema = z.strictObject({ view: z.literal('list').optional() });
export type RepoWorktreesQuery = z.infer<typeof repoWorktreesQuerySchema>;

/**
 * The reply to `view=list`: each worktree's path, branch and whether it is the clone, with
 * no `dirty` or `local_only`. An older host ignores the view and sends the full reply, which
 * this schema also reads.
 */
export const repoWorktreeListResponseSchema = z.object({
  worktrees: z.array(worktreeInfoSchema),
});
export type RepoWorktreeListResponse = z.infer<typeof repoWorktreeListResponseSchema>;

export const patchRepoRequestSchema = z.object({
  /** Empty follows the clone's current branch; omitted leaves the setting unchanged. */
  default_base_branch: z.string().optional(),
  onboarding_notes: z.string().nullable().optional(),
  fetch_enabled: z.boolean().optional(),
});

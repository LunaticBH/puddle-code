import type { Context } from 'hono';
import { ApiError } from '../../../errors.js';
import { resolveWorktree, type WorktreeDeps } from '../worktree-shared.js';

function invalidDestination(): ApiError {
  return ApiError.badRequest(
    'invalid_destination',
    `the uploads destination needs a session and takes no 'dir' or 'root'`,
  );
}

/**
 * The worktree an attachment lands in (protocol 28.52, chat mode C26): a real
 * session's own worktree, never a directory target or a browse override, so
 * `uploads/` is always the conversation's own folder.
 */
export function attachmentRoot(deps: WorktreeDeps, c: Context): string {
  if (c.req.query('root') !== undefined || c.req.query('dir') !== undefined)
    throw invalidDestination();
  const { session, root } = resolveWorktree(deps, c);
  if (!session) throw invalidDestination();
  return root;
}

/**
 * Keep `uploads/` out of `git status` before the first file is written. A
 * failure never blocks the attachment, it only leaves the answer unknown, and
 * logs the error's name only.
 */
export function uploadsExclusion(
  deps: WorktreeDeps,
  root: string,
): { prepare(): Promise<void>; tracked(): boolean | undefined } {
  let tracked: boolean | undefined;
  return {
    prepare: async () => {
      if (!deps.worktrees) return;
      try {
        tracked = (await deps.worktrees.excludeUploadsDir(root)).tracked;
      } catch (error) {
        console.warn(`uploads exclusion skipped: ${(error as Error)?.name ?? 'Error'}`);
      }
    },
    tracked: () => tracked,
  };
}

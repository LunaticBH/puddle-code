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
 * The worktree an attachment lands in (fork protocol 62, chat mode C26): a real
 * session's own worktree, never a directory target or a browse override, so
 * `uploads/` is always the conversation's own folder.
 */
export function attachmentRoot(deps: WorktreeDeps, c: Context): AttachmentTarget {
  if (c.req.query('root') !== undefined || c.req.query('dir') !== undefined)
    throw invalidDestination();
  const { session, root } = resolveWorktree(deps, c);
  if (!session) throw invalidDestination();
  return { root, chat: deps.projects?.get(session.project_id).kind === 'chat' };
}

export interface AttachmentTarget {
  root: string;
  /** In a chat project (fork 65), whose attachments stay visible to git. */
  chat: boolean;
}

/**
 * Keep `uploads/` out of `git status` before the first file is written. A
 * chat project (fork 65) skips this: its attachments stay visible and
 * searchable, and the reply then carries no `uploads_tracked`, so the composer
 * shows no tracking note. A failure never blocks the attachment, it only
 * leaves the answer unknown, and logs the error's name only.
 */
export function uploadsExclusion(
  deps: WorktreeDeps,
  { root, chat }: AttachmentTarget,
): { prepare(): Promise<void>; tracked(): boolean | undefined } {
  let tracked: boolean | undefined;
  return {
    prepare: async () => {
      if (!deps.worktrees || chat) return;
      try {
        tracked = (await deps.worktrees.excludeUploadsDir(root)).tracked;
      } catch (error) {
        console.warn(`uploads exclusion skipped: ${(error as Error)?.name ?? 'Error'}`);
      }
    },
    tracked: () => tracked,
  };
}

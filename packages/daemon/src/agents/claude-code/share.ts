import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import type { ConversationShareHooks } from '../adapter.js';
import { claudeTaskFiles } from './carry.js';

/**
 * Shared conversation store for Claude Code (Workstream S). Agent-specific
 * mechanics only — the agnostic adoption/mirror/backfill/reconcile/archive
 * logic lives in `src/sessions/conversation-share.ts`.
 *
 * Store layout: Claude keeps each conversation as
 * `<config>/projects/<escaped-cwd>/<uuid>.jsonl`. The per-conversation dir
 * (`<escaped-cwd>`) is the share unit — its basename is the store-key. The
 * escaped name is the folder the session ran in. On 2.1.303 a linked worktree
 * and a subfolder each get their own name, and only auto memory goes under the
 * main repository root's name (check 7 in docs/acceptance/host/account-switching.md,
 * a run with no login). 2.1.208 was recorded naming a worktree's dir after the
 * main root (index.ts), so a canonical dir adopted then may hold several
 * worktrees' conversations. Puddle computes the name only for the memory
 * folder (launch-settings.ts), never to find a conversation.
 *
 * Verified against Claude Code 2.1.209 (2026-07-14):
 * - Symlink read-through CONFIRMED: with a hand-crafted transcript in a
 *   canonical dir and `projects/<escaped-cwd>` a symlink pointing at it,
 *   `claude --resume <uuid>` resumed the conversation (env scrubbed of
 *   CLAUDECODE/CLAUDE_CODE_* per CLAUDE.md; scratch CLAUDE_CONFIG_DIR). Claude
 *   resolves the store dir by the escaped REALPATH cwd (`/private/tmp/x` →
 *   `-private-tmp-x`) — it opens that one dir by name, which is why puddle's
 *   own hasConversation/discoverSessionRef scan `projects/*` instead of
 *   computing the escaped name.
 * - Graceful degradation PARTIALLY CONFIRMED: the resume above carried NO
 *   `todos/<uuid>*.json` file and Claude resumed without error — evidence that
 *   missing per-account ancillary state does not break a cross-account resume.
 * - Todos are per-account ancillary state at `<config>/todos/<uuid>*.json`
 *   (glob because Claude has historically suffixed an agent id) and do NOT
 *   travel with the conversation dir.
 *
 * 2.1.303 keeps a session's task list in `<config>/tasks/<id>/` instead, also
 * per account (read from the binary's strings, not run: see carry.ts).
 * `sessionFiles` lists the files of that list a carry copies, and the todos.
 *
 * DEFERRED to docs/acceptance/host/tier1-migration.md (Task 18): the full tier-1
 * flow end to end — adopt under account A, then `--resume` under account B via
 * B's mirror symlink with B's real credentials — needs two logged-in accounts
 * this session does not have. The per-mechanism pieces above are verified.
 */
export const claudeConversationShare: ConversationShareHooks = {
  storeParent(account: Account): string {
    return join(account.config_dir, 'projects');
  },

  locateStoreDir(ref: string, account: Account): string | null {
    const projectsDir = join(account.config_dir, 'projects');
    if (!existsSync(projectsDir)) return null;
    for (const dir of readdirSync(projectsDir)) {
      // existsSync follows symlinks, so a post-adoption symlinked dir resolves.
      if (existsSync(join(projectsDir, dir, `${ref}.jsonl`))) {
        return join(projectsDir, dir);
      }
    }
    return null;
  },

  sessionFiles(ref: string, storeDir: string, account: Account) {
    const inStore = [join(storeDir, `${ref}.jsonl`)];
    const todosDir = join(account.config_dir, 'todos');
    // The task list 2.1.303 writes, as the carry copies it (carry.ts).
    const perAccount = claudeTaskFiles(ref, account.config_dir);
    if (existsSync(todosDir)) {
      for (const file of readdirSync(todosDir)) {
        // `<uuid>.json` and any `<uuid>-<agent>.json` suffix variant.
        if (file === `${ref}.json` || file.startsWith(`${ref}-`)) {
          perAccount.push(join(todosDir, file));
        }
      }
    }
    return { inStore, perAccount };
  },

  /**
   * A transcript copy kept after a merge conflict must not end in `.jsonl`,
   * so nothing reads it as a conversation. The catalogue and recovery also
   * skip names that are not UUIDs (`transcriptRef`).
   */
  conflictName(name: string, tag: string, isFile: boolean): string | null {
    return isFile && name.endsWith('.jsonl') ? `${name}.${tag}.conflict` : null;
  },
};

/**
 * The label of a transcript copy `conflictName` kept beside `<ref>.jsonl`, or
 * null for any other name. A label is a file-safe account label of up to 64
 * characters, with the `-2`, `-3` the merge adds while a name is taken.
 */
export function claudeConflictCopyLabel(name: string, ref: string): string | null {
  const prefix = `${ref}.jsonl.`;
  if (!name.startsWith(prefix) || !name.endsWith('.conflict')) return null;
  const tag = name.slice(prefix.length, -'.conflict'.length);
  return /^[A-Za-z0-9._-]{1,64}(?:-[0-9]{1,6})?$/.test(tag) ? tag : null;
}

import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import type { AccountStateCarry } from '../adapter.js';
import { carryFiles, type CarryFile } from '../accounts/carry-files.js';

/**
 * Task carry-over for Claude Code (SPEC §5). The conversation itself lives in
 * the shared store, but a session's task list is per account. A migration
 * copies it from the source account into the target account after the source
 * owner has exited and before the account changes.
 *
 * Read from the strings of the Claude Code 2.1.303 binary, not run (fact 10 in
 * docs/acceptance/account-switching.md, which needs a signed-in account):
 * - A session's task list is `<config>/tasks/<list id>/`. The list id is
 *   `CLAUDE_CODE_TASK_LIST_ID` when set, the agent team's name for a teammate,
 *   and otherwise the session id. A fork copies the parent's list into
 *   `tasks/<fork session id>/` only in that last case, so a plain resume keeps
 *   the session id and its list. Path parts replace every character outside
 *   `[a-zA-Z0-9_-]` with `-`.
 * - The folder holds one `<n>.json` per task, a `.highwatermark` file with the
 *   highest task number ever used, a `.lock` file and per-task lock entries
 *   ending in `.lock`. Locks are never copied.
 * - `todos/` appears only in Claude's own clean-up lists, so 2.1.303 no
 *   longer writes it. Older versions wrote `todos/<id>.json` and
 *   `todos/<id>-<agent>.json`, which are copied when present.
 *
 * Named lists (`CLAUDE_CODE_TASK_LIST_ID`) and team lists are shared between
 * sessions and are not carried.
 */
export function claudeTaskListName(ref: string): string {
  return ref.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/** A task file Claude numbers from 1. */
const TASK_FILE = /^[1-9]\d*\.json$/;
/** A list with more entries than this is not one Claude wrote for one session. */
const MAX_LIST_ENTRIES = 4096;

export function carryClaudeAccountState(
  ref: string,
  source: Pick<Account, 'config_dir'>,
  target: Pick<Account, 'config_dir'>,
): AccountStateCarry {
  const files: CarryFile[] = [];
  let skipped = 0;
  const list = taskList(ref, source.config_dir, target.config_dir);
  if (list === 'skip') skipped += 1;
  else files.push(...list);
  files.push(...legacyTodos(ref, source.config_dir));
  const report = carryFiles(target.config_dir, files);
  return {
    copied: report.copied,
    kept: report.kept,
    skipped: skipped + report.refused,
    rollback: report.rollback,
  };
}

/**
 * The session's task files, or 'skip' when the list cannot be carried safely:
 * the source list is a link or not a folder, it is past the entry bound, or
 * the target already holds a task the source does not. That last case is a
 * list that went its own way on the target, and mixing the two would bring
 * back tasks one side deleted.
 */
function taskList(ref: string, sourceDir: string, targetDir: string): CarryFile[] | 'skip' {
  const name = claudeTaskListName(ref);
  if (name === '') return [];
  const from = join(sourceDir, 'tasks', name);
  const entries = folderEntries(from);
  if (entries === 'absent') return [];
  if (entries === 'skip') return 'skip';
  const wanted = entries.filter((entry) => !entry.endsWith('.lock'));
  const existing = folderEntries(join(targetDir, 'tasks', name));
  if (existing === 'skip') return 'skip';
  if (existing !== 'absent') {
    const carried = new Set(wanted);
    if (existing.some((entry) => TASK_FILE.test(entry) && !carried.has(entry))) return 'skip';
  }
  return wanted.map((entry) => ({ source: join(from, entry), relative: `tasks/${name}/${entry}` }));
}

function legacyTodos(ref: string, sourceDir: string): CarryFile[] {
  if (!/^[a-zA-Z0-9_-]+$/.test(ref)) return [];
  const from = join(sourceDir, 'todos');
  const entries = folderEntries(from);
  if (entries === 'absent' || entries === 'skip') return [];
  return entries
    .filter(
      (entry) =>
        entry === `${ref}.json` || (entry.startsWith(`${ref}-`) && entry.endsWith('.json')),
    )
    .map((entry) => ({ source: join(from, entry), relative: `todos/${entry}` }));
}

/** A real folder's entry names, without following a link to it. */
function folderEntries(dir: string): string[] | 'absent' | 'skip' {
  try {
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) return 'skip';
    const entries = readdirSync(dir);
    return entries.length > MAX_LIST_ENTRIES ? 'skip' : entries;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'skip';
  }
}

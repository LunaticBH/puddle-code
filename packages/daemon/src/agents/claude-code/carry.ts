import { lstatSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import type { AccountStateCarry } from '../adapter.js';
import { carryFiles, readCarrySource, type CarryFile } from '../accounts/carry-files.js';
import {
  carryDigest,
  readCarryRecord,
  writeCarryRecord,
  type CarryRecord,
} from '../accounts/carry-ledger.js';

/**
 * Task carry-over for Claude Code (SPEC §5). The conversation itself lives in
 * the shared store, but a session's task list is per account. A migration
 * copies it from the source account into the target account after the source
 * owner has exited and before the account changes.
 *
 * Read from the strings of the Claude Code 2.1.303 binary, not run (fact 10 in
 * docs/acceptance/host/account-switching.md, which needs a signed-in account):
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
 *
 * Each carry records both accounts' task files in their Puddle ledgers
 * (`accounts/carry-ledger.ts`). A session that comes back to an account finds
 * the files it left there. A leftover task file the source lacks, which still
 * holds what the ledger recorded, was deleted while the session ran elsewhere
 * and is removed. Any other leftover means the list went its own way here, and
 * none of it is carried.
 */
export function claudeTaskListName(ref: string): string {
  return ref.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/** A task file Claude numbers from 1. */
const TASK_FILE = /^[1-9]\d*\.json$/;
/** A list with more entries than this is not one Claude wrote for one session. */
const MAX_LIST_ENTRIES = 4096;
/**
 * `todos/` is shared by every session the account ever ran, so it can be far
 * larger than one list. Past this it is not read at all, and that counts as
 * skipped.
 */
const MAX_TODO_ENTRIES = 262_144;
/** The ledger kind for Claude's task lists. */
const LEDGER_KIND = 'tasks';

interface ListPlan {
  files: CarryFile[];
  /** Target task files the list no longer holds, with what to put back on rollback. */
  stale: { path: string; data: Buffer; mtimeMs: number }[];
}

export function carryClaudeAccountState(
  ref: string,
  source: Pick<Account, 'config_dir'>,
  target: Pick<Account, 'config_dir'>,
): AccountStateCarry {
  const name = claudeTaskListName(ref);
  let skipped = 0;
  const files: CarryFile[] = [];
  const plan = name === '' ? null : planTaskList(name, source.config_dir, target.config_dir);
  if (plan === 'skip') {
    skipped += 1;
    forgetHandOff(name, source.config_dir, target.config_dir);
  } else if (plan) files.push(...plan.files);
  const todos = legacyTodos(ref, source.config_dir);
  if (todos === 'skip') skipped += 1;
  else files.push(...todos);

  const undo: (() => void)[] = [];
  const rollback = () => {
    for (const step of undo.splice(0).reverse()) step();
  };
  let report;
  try {
    if (plan && plan !== 'skip') undo.push(removeStale(plan.stale));
    report = carryFiles(target.config_dir, files);
    undo.push(report.rollback);
    if (plan && plan !== 'skip')
      undo.push(recordHandOff(name, source.config_dir, target.config_dir));
  } catch (error) {
    rollback();
    if (plan && plan !== 'skip') forgetHandOff(name, source.config_dir, target.config_dir);
    throw error;
  }
  return {
    copied: report.copied,
    kept: report.kept,
    removed: plan && plan !== 'skip' ? plan.stale.length : 0,
    skipped: skipped + report.refused,
    rollback,
  };
}

/**
 * What to do with the session's task list: null when neither account has
 * one, 'skip' when it cannot be carried safely (a link or non-folder on the
 * way, the entry bound, or a target list that went its own way), and
 * otherwise the files to copy and the stale target files to remove.
 */
function planTaskList(
  name: string,
  sourceDir: string,
  targetDir: string,
): ListPlan | 'skip' | null {
  const source = folderEntries(sourceDir, ['tasks', name], MAX_LIST_ENTRIES);
  if (source === 'skip') return 'skip';
  const target = folderEntries(targetDir, ['tasks', name], MAX_LIST_ENTRIES);
  if (target === 'skip') return 'skip';
  if (source === 'absent' && target === 'absent') return null;
  const wanted = source === 'absent' ? [] : source.filter((entry) => !entry.endsWith('.lock'));
  const carried = new Set(wanted);
  const leftovers =
    target === 'absent'
      ? []
      : target.filter((entry) => TASK_FILE.test(entry) && !carried.has(entry));
  const stale: ListPlan['stale'] = [];
  if (leftovers.length > 0) {
    // Both ends must have taken part in an unbroken chain of recorded carries.
    const mine = readCarryRecord(targetDir, LEDGER_KIND, name);
    const theirs = readCarryRecord(sourceDir, LEDGER_KIND, name);
    if (!mine || !theirs) return 'skip';
    for (const entry of leftovers) {
      const path = join(targetDir, 'tasks', name, entry);
      const bytes = readCarrySource(path);
      if (bytes === 'absent') continue;
      if (bytes === 'refused' || mine.get(entry) !== carryDigest(bytes.data)) return 'skip';
      stale.push({ path, data: bytes.data, mtimeMs: bytes.mtimeMs });
    }
  }
  const from = join(sourceDir, 'tasks', name);
  return {
    files: wanted.map((entry) => ({
      source: join(from, entry),
      relative: `tasks/${name}/${entry}`,
    })),
    stale,
  };
}

/**
 * The session's own task files in one account, for `sessionFiles`: the
 * regular files of its list that a carry copies, locks left out. Nothing is
 * listed through a link or past the entry bound, where a carry reads nothing.
 */
export function claudeTaskFiles(ref: string, configDir: string): string[] {
  const name = claudeTaskListName(ref);
  if (name === '') return [];
  const entries = folderEntries(configDir, ['tasks', name], MAX_LIST_ENTRIES);
  if (entries === 'absent' || entries === 'skip') return [];
  const list = join(configDir, 'tasks', name);
  return entries
    .filter((entry) => !entry.endsWith('.lock'))
    .map((entry) => join(list, entry))
    .filter(isRegularFile);
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** Removes the stale files and returns the undo that writes them back, unless replaced since. */
function removeStale(stale: ListPlan['stale']): () => void {
  const removed: ListPlan['stale'] = [];
  const undo = () => {
    for (const file of removed.splice(0).reverse()) {
      try {
        writeFileSync(file.path, file.data, { flag: 'wx', mode: 0o600 });
        utimesSync(file.path, file.mtimeMs / 1000, file.mtimeMs / 1000);
      } catch {
        /* Something wrote the name again since: theirs is newer. */
      }
    }
  };
  try {
    for (const file of stale) {
      unlinkSync(file.path);
      removed.push(file);
    }
  } catch (error) {
    undo();
    throw error;
  }
  return undo;
}

/**
 * Records both accounts' task files after a carry. It never throws: a record
 * that cannot be written is removed instead, which only makes later carries
 * more careful. Returns the undo that restores both records.
 */
function recordHandOff(name: string, sourceDir: string, targetDir: string): () => void {
  const undo: (() => void)[] = [];
  try {
    for (const dir of [sourceDir, targetDir])
      undo.push(writeCarryRecord(dir, LEDGER_KIND, name, taskDigests(dir, name)));
  } catch (error) {
    console.warn(`task list carried, but not recorded: ${kind(error)}`);
    forgetHandOff(name, sourceDir, targetDir);
  }
  return () => {
    for (const step of undo.splice(0).reverse()) {
      try {
        step();
      } catch {
        /* Left as it is, which a later carry treats with care. */
      }
    }
  };
}

/** Drops both records after a list was not carried, so no later carry trusts them. */
function forgetHandOff(name: string, sourceDir: string, targetDir: string): void {
  if (name === '') return;
  for (const dir of [sourceDir, targetDir]) {
    try {
      writeCarryRecord(dir, LEDGER_KIND, name, null);
    } catch (error) {
      console.warn(`task carry record not removed: ${kind(error)}`);
    }
  }
}

/** The digest of each task file the account holds for the list now. */
function taskDigests(configDir: string, name: string): CarryRecord {
  const record = new Map<string, string>();
  const entries = folderEntries(configDir, ['tasks', name], MAX_LIST_ENTRIES);
  if (entries === 'absent') return record;
  if (entries === 'skip') throw new Error('task list is not a plain folder');
  for (const entry of entries.filter((item) => TASK_FILE.test(item))) {
    const bytes = readCarrySource(join(configDir, 'tasks', name, entry));
    // An unreadable file is left out, so it can never count as stale.
    if (bytes !== 'absent' && bytes !== 'refused') record.set(entry, carryDigest(bytes.data));
  }
  return record;
}

function legacyTodos(ref: string, sourceDir: string): CarryFile[] | 'skip' {
  if (!/^[a-zA-Z0-9_-]+$/.test(ref)) return [];
  const entries = folderEntries(sourceDir, ['todos'], MAX_TODO_ENTRIES);
  if (entries === 'absent') return [];
  if (entries === 'skip') return 'skip';
  const from = join(sourceDir, 'todos');
  return entries
    .filter(
      (entry) =>
        entry === `${ref}.json` || (entry.startsWith(`${ref}-`) && entry.endsWith('.json')),
    )
    .map((entry) => ({ source: join(from, entry), relative: `todos/${entry}` }));
}

/**
 * The entry names of `<root>/<parts...>`, when every part below the account
 * folder is a real folder. A link anywhere on the way is never followed: the
 * account folder itself was checked by the caller, but a folder brought in by
 * an import may hold links to anywhere.
 */
function folderEntries(root: string, parts: string[], bound: number): string[] | 'absent' | 'skip' {
  let dir = root;
  try {
    for (const part of parts) {
      dir = join(dir, part);
      if (!lstatSync(dir).isDirectory()) return 'skip';
    }
    const entries = readdirSync(dir);
    return entries.length > bound ? 'skip' : entries;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'skip';
  }
}

function kind(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

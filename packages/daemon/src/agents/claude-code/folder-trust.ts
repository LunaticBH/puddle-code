import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { FolderTrustCarry, FolderTrustHooks, FolderTrustRead } from '../adapter.js';
import {
  JsonFileError,
  readJsonFile,
  updateJsonFile,
  type JsonObject,
} from '../accounts/json-file.js';
import { CLAUDE_JSON_MAX_BYTES } from './shared-mcp.js';

/**
 * Claude Code's folder trust question (SPEC §5, "Folder trust"). The first
 * time an account starts in a folder, Claude Code asks "Is this a project you
 * created or one you trust?" with "No, exit" as its default answer. It asks
 * once per folder and account: Puddle saw it on the second account after a
 * switch (Claude Code 2.1.303, Windows, 2026-12-11), and not again on the way
 * back to the account that had answered before.
 *
 * The answer is assumed to sit in the account's `.claude.json` as
 * `projects[<folder>].hasTrustDialogAccepted`. That shape is public knowledge
 * of Claude Code, NOT verified by reading a real file on this machine. So any
 * other shape, a missing or oversized file, or a source without an acceptance
 * for exactly this folder changes nothing, and the switch says Claude Code will
 * ask. Only that one value is read and written: no other key of the file is
 * looked at, logged or returned, and no credential file is touched.
 *
 * The key is never built from the folder. It is copied exactly as Claude Code
 * wrote it in the source file, found by comparing each key with the folder
 * (and its real path) with separators and, on Windows, case folded. Claude
 * Code walks up from the folder and counts an acceptance recorded for any
 * folder above it (K16 review, assumed from public knowledge like the shape),
 * so a key for the folder or any folder above it matches, the nearest first. A
 * key for a folder below it or beside it never matches. Whether Claude Code
 * also counts the repository's own key for a linked worktree outside the
 * repository is not known, so that key is not counted: the switch says it asks.
 */
const FIELD = 'hasTrustDialogAccepted';

class UnexpectedShape extends Error {}

interface Answer {
  key: string;
  accepted: boolean;
  /** Steps up from the folder: 0 for the folder itself. */
  depth: number;
}

/** One answer per matching key, or null when the file holds an unexpected shape. */
function answers(state: JsonObject, folder: string, platform: NodeJS.Platform): Answer[] | null {
  const projects = state.projects;
  if (projects === undefined) return [];
  if (!isObject(projects)) return null;
  const scope = folderScope(folder, platform);
  const out: Answer[] = [];
  for (const key of Object.keys(projects)) {
    if (key === '__proto__') continue;
    const depth = scope.get(normalise(key, platform));
    if (depth === undefined) continue;
    const entry = projects[key];
    if (!isObject(entry)) return null;
    const value = entry[FIELD];
    if (value !== undefined && typeof value !== 'boolean') return null;
    out.push({ key, accepted: value === true, depth });
  }
  return out;
}

/** The folder, its real path and every folder above either, each with its depth. */
function folderScope(folder: string, platform: NodeJS.Platform): Map<string, number> {
  const scope = new Map<string, number>();
  const starts = [folder];
  try {
    starts.push(realpathSync(folder));
  } catch {
    // A folder that cannot be resolved is compared as given.
  }
  for (const start of starts) {
    let current = normalise(start, platform);
    for (let depth = 0; ; depth += 1) {
      const known = scope.get(current);
      if (known === undefined || depth < known) scope.set(current, depth);
      const parent = parentOf(current, platform);
      if (parent === current) break;
      current = parent;
    }
  }
  return scope;
}

/** The folder above a normalised path, or the path itself at a root or for a bare name. */
function parentOf(path: string, platform: NodeJS.Platform): string {
  const at = path.lastIndexOf('/');
  if (at < 0) return path;
  if (at === 0) return '/';
  // A Windows drive root keeps its separator: `c:/work` is below `c:/`.
  if (platform === 'win32' && at === 2 && /^[a-z]:/.test(path)) return path.slice(0, 3);
  return path.slice(0, at);
}

function normalise(path: string, platform: NodeJS.Platform): string {
  const windows = platform === 'win32';
  let out = windows ? path.replace(/\\/g, '/') : path;
  while (out.length > 1 && out.endsWith('/') && !(windows && /^[A-Za-z]:\/$/.test(out)))
    out = out.slice(0, -1);
  return windows ? out.toLowerCase() : out;
}

/**
 * The parsed file, 'too_large' when it is over `maxBytes` (checked on the
 * open file before reading), or null when it is absent, a link or not a JSON
 * object.
 */
function readStateWithin(configDir: string, maxBytes: number): JsonObject | 'too_large' | null {
  const file = join(configDir, '.claude.json');
  try {
    lstatSync(file);
    return readJsonFile(file, { maxBytes });
  } catch (error) {
    if (error instanceof JsonFileError && error.code === 'too_large') return 'too_large';
    return null;
  }
}

/** The parsed file, or null when it is absent, too large, a link or not a JSON object. */
function readState(configDir: string, maxBytes: number): JsonObject | null {
  const state = readStateWithin(configDir, maxBytes);
  return state === 'too_large' ? null : state;
}

function trustIn(state: JsonObject, folder: string, platform: NodeJS.Platform): FolderTrustRead {
  const found = answers(state, folder, platform);
  if (found === null) return 'unreadable';
  return found.some((answer) => answer.accepted) ? 'accepted' : 'not_accepted';
}

export function readClaudeFolderTrust(
  configDir: string,
  folder: string,
  platform: NodeJS.Platform = process.platform,
  maxBytes: number = CLAUDE_JSON_MAX_BYTES,
): FolderTrustRead {
  const state = readState(configDir, maxBytes);
  return state === null ? 'unreadable' : trustIn(state, folder, platform);
}

/**
 * `readClaudeFolderTrust` with its own cap (memory and history M16a): a file
 * over `maxBytes` answers 'too_large' and is not read. Every other failure is
 * 'unreadable', as there.
 */
export function readClaudeFolderTrustWithin(
  configDir: string,
  folder: string,
  maxBytes: number,
  platform: NodeJS.Platform = process.platform,
): FolderTrustRead | 'too_large' {
  const state = readStateWithin(configDir, maxBytes);
  if (state === null) return 'unreadable';
  if (state === 'too_large') return 'too_large';
  return trustIn(state, folder, platform);
}

export function carryClaudeFolderTrust(
  sourceDir: string,
  targetDir: string,
  folder: string,
  platform: NodeJS.Platform = process.platform,
  maxBytes: number = CLAUDE_JSON_MAX_BYTES,
): FolderTrustCarry {
  const source = readState(sourceDir, maxBytes);
  if (source === null) return 'source_unreadable';
  const found = answers(source, folder, platform);
  if (found === null) return 'source_unreadable';
  // The nearest acceptance only, copied under the key the source wrote: never
  // a wider folder than the one that already answers for this folder.
  const held = found.filter((answer) => answer.accepted);
  if (held.length === 0) return 'source_not_accepted';
  const nearest = Math.min(...held.map((answer) => answer.depth));
  const keys = held.filter((answer) => answer.depth === nearest).map((answer) => answer.key);

  let already = false;
  let written: boolean;
  try {
    // Parse, change one value, write a temporary file and rename it over the
    // original only while it still holds what was read. A missing file is
    // never created: one holding only `projects` would send the account
    // through Claude's onboarding.
    written = updateJsonFile(
      join(targetDir, '.claude.json'),
      (current) => {
        already = false;
        const held = answers(current, folder, platform);
        if (held === null) throw new UnexpectedShape();
        if (held.some((answer) => answer.accepted)) {
          already = true;
          return undefined;
        }
        const projects = (current.projects as JsonObject | undefined) ?? {};
        for (const key of keys) {
          const entry = projects[key];
          if (entry !== undefined && !isObject(entry)) throw new UnexpectedShape();
          const next = entry ?? {};
          defineData(next, FIELD, true);
          if (entry === undefined) defineData(projects, key, next);
        }
        if (current.projects === undefined) defineData(current, 'projects', projects);
        return current;
      },
      { onCorrupt: 'abort', onAbsent: 'skip', maxBytes },
    );
  } catch {
    // A corrupt, oversized or linked file, another shape, or a write that
    // failed: the rename never happened, so the file is as it was.
    return 'target_unreadable';
  }
  if (already) return 'already';
  return written ? 'carried' : 'target_unreadable';
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** An own data property, so a key such as `__proto__` can never reach a prototype. */
function defineData(target: JsonObject, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export const claudeFolderTrust: FolderTrustHooks = {
  read: (account, folder) => readClaudeFolderTrust(account.config_dir, folder),
  readWithin: (account, folder, maxBytes) =>
    readClaudeFolderTrustWithin(account.config_dir, folder, maxBytes),
  carry: (source, target, folder) =>
    carryClaudeFolderTrust(source.config_dir, target.config_dir, folder),
  // Claude Code documents that print mode (`-p`, `--print`) skips workspace
  // trust verification, and Puddle's headless driver runs `--print`. Taken from
  // the public documentation, not checked against a binary here (fact F5 of
  // the artifacts and schedules plan covers the interactive question).
  asksHeadless: false,
};

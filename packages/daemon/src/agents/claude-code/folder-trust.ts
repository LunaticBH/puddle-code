import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { FolderTrustCarry, FolderTrustHooks, FolderTrustRead } from '../adapter.js';
import { readJsonFile, updateJsonFile, type JsonObject } from '../accounts/json-file.js';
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
 * (and its real path) with separators and, on Windows, case folded. A key for a
 * parent or a child folder never matches.
 */
const FIELD = 'hasTrustDialogAccepted';

class UnexpectedShape extends Error {}

/** One answer per matching key, or null when the file holds an unexpected shape. */
function answers(
  state: JsonObject,
  folder: string,
  platform: NodeJS.Platform,
): { key: string; accepted: boolean }[] | null {
  const projects = state.projects;
  if (projects === undefined) return [];
  if (!isObject(projects)) return null;
  const out: { key: string; accepted: boolean }[] = [];
  for (const key of matchingKeys(projects, folder, platform)) {
    const entry = projects[key];
    if (!isObject(entry)) return null;
    const value = entry[FIELD];
    if (value !== undefined && typeof value !== 'boolean') return null;
    out.push({ key, accepted: value === true });
  }
  return out;
}

function matchingKeys(projects: JsonObject, folder: string, platform: NodeJS.Platform): string[] {
  const wanted = new Set([normalise(folder, platform)]);
  try {
    wanted.add(normalise(realpathSync(folder), platform));
  } catch {
    // A folder that cannot be resolved is compared as given.
  }
  return Object.keys(projects).filter(
    (key) => key !== '__proto__' && wanted.has(normalise(key, platform)),
  );
}

function normalise(path: string, platform: NodeJS.Platform): string {
  const windows = platform === 'win32';
  let out = windows ? path.replace(/\\/g, '/') : path;
  while (out.length > 1 && out.endsWith('/') && !(windows && /^[A-Za-z]:\/$/.test(out)))
    out = out.slice(0, -1);
  return windows ? out.toLowerCase() : out;
}

/** The parsed file, or null when it is absent, too large, a link or not a JSON object. */
function readState(configDir: string, maxBytes: number): JsonObject | null {
  const file = join(configDir, '.claude.json');
  try {
    lstatSync(file);
    return readJsonFile(file, { maxBytes });
  } catch {
    return null;
  }
}

export function readClaudeFolderTrust(
  configDir: string,
  folder: string,
  platform: NodeJS.Platform = process.platform,
  maxBytes: number = CLAUDE_JSON_MAX_BYTES,
): FolderTrustRead {
  const state = readState(configDir, maxBytes);
  if (state === null) return 'unreadable';
  const found = answers(state, folder, platform);
  if (found === null) return 'unreadable';
  return found.some((answer) => answer.accepted) ? 'accepted' : 'not_accepted';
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
  const keys = found.filter((answer) => answer.accepted).map((answer) => answer.key);
  if (keys.length === 0) return 'source_not_accepted';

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
  carry: (source, target, folder) =>
    carryClaudeFolderTrust(source.config_dir, target.config_dir, folder),
};

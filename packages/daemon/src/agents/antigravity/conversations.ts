import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { sameNativeCwd } from '../native-cwd.js';
import { antigravityHome } from './account-env.js';

/**
 * Where Antigravity keeps its conversations, and how Puddle tells which one a
 * launch started (K23). No real conversation has been seen: these are read in
 * Google's docs and in the 1.5.30 log, and the two disagree.
 *
 * - Google's changelog puts each conversation in
 *   `~/.gemini/antigravity-cli/conversations/<id>.db`, and its hooks docs give
 *   each one a `~/.gemini/antigravity-cli/brain/<id>/` folder.
 * - The 1.5.30 log, run against an empty home on Windows (2026-12-13), named
 *   `<home>\.gemini\antigravity\conversations` as its conversations folder,
 *   beside its app data in `<home>\.gemini\antigravity-cli`.
 *
 * Puddle reads all three and relies on none alone. An id is a file's or
 * folder's name, never anything inside it: the conversations themselves are
 * never opened.
 *
 * `cache/last_conversations.json` (resume docs, shape not seen) maps a
 * workspace to its latest conversation, which is what `agy --continue` reads.
 * It is the only place that ties a conversation to a folder without opening
 * one, so Puddle adopts a conversation only when it appeared after the launch
 * and that cache names it for this worktree. The newest conversation in a
 * folder is never adopted on its own. A subagent's own conversation, a second
 * launch in the same worktree or a new conversation begun inside the agent
 * can each leave two new ids: then nothing is adopted and the session stays
 * without a native ref, which is safe.
 */

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

/** A conversation id Puddle accepts from Antigravity: 8 to 128 letters, digits, `_` or `-`. */
export function isAntigravityConversationId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

/** More entries than this in one folder are not listed past. */
const LIST_LIMIT = 16_384;
/** A workspace cache larger than this is not read. */
const CACHE_BYTES = 1024 * 1024;
const CACHE_ENTRIES = 4_096;

function geminiDir(configDir: string): string {
  return join(antigravityHome(configDir), '.gemini');
}

/** Ids in a folder's `<id>.db` files or `<id>/` folders; null when it cannot be read. */
async function listIds(dir: string, kind: 'db' | 'folder'): Promise<string[] | null> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
  const ids: string[] = [];
  for (const entry of entries.slice(0, LIST_LIMIT)) {
    if (kind === 'db') {
      if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
      const id = entry.name.slice(0, -'.db'.length);
      if (ID.test(id)) ids.push(id);
    } else if (entry.isDirectory() && ID.test(entry.name)) ids.push(entry.name);
  }
  return ids;
}

/** Every conversation id the account holds; null when a store cannot be read. */
export async function antigravityConversationIds(configDir: string): Promise<Set<string> | null> {
  const gemini = geminiDir(configDir);
  const found = await Promise.all([
    listIds(join(gemini, 'antigravity-cli', 'conversations'), 'db'),
    listIds(join(gemini, 'antigravity', 'conversations'), 'db'),
    listIds(join(gemini, 'antigravity-cli', 'brain'), 'folder'),
  ]);
  if (found.some((ids) => ids === null)) return null;
  return new Set(found.flatMap((ids) => ids!));
}

/** A workspace path and the conversation the cache names for it. */
type CacheEntry = readonly [workspace: string, id: string];

/**
 * The workspace cache's entries: [] when there is none, null when it cannot
 * be read or is not the shape the docs describe.
 */
export async function antigravityWorkspaceCache(configDir: string): Promise<CacheEntry[] | null> {
  const path = join(geminiDir(configDir), 'antigravity-cli', 'cache', 'last_conversations.json');
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > CACHE_BYTES) return null;
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const entries: CacheEntry[] = [];
    for (const [workspace, value] of Object.entries(parsed).slice(0, CACHE_ENTRIES)) {
      const id =
        typeof value === 'string'
          ? value
          : typeof value === 'object' && value !== null
            ? ((value as { conversationId?: unknown; conversation_id?: unknown }).conversationId ??
              (value as { conversation_id?: unknown }).conversation_id)
            : undefined;
      if (typeof id === 'string' && ID.test(id)) entries.push([workspace, id]);
    }
    return entries;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
}

/** Whether the cache names `id` for some workspace, and never for `worktree`. */
function elsewhereOnly(
  entries: readonly CacheEntry[],
  id: string,
  worktree: string,
  platform: NodeJS.Platform,
): boolean {
  let elsewhere = false;
  for (const [workspace, named] of entries) {
    if (named !== id) continue;
    if (sameNativeCwd(workspace, worktree, platform)) return false;
    elsewhere = true;
  }
  return elsewhere;
}

/**
 * The launch snapshot: every id the account holds, whichever workspace the
 * cache names it for (K23 review). An id that existed before the launch is
 * never the launch's, even once this worktree opens it. Throws when the ids
 * cannot be read, since an empty snapshot would let a later conversation look
 * new.
 */
export async function antigravitySnapshot(configDir: string): Promise<Set<string>> {
  const ids = await antigravityConversationIds(configDir);
  if (ids === null) throw new Error('Antigravity conversations could not be listed');
  return ids;
}

/**
 * The ids a resume may choose between in `worktree`: every id but those the
 * cache names only for another workspace. When the cache cannot be read
 * nothing is left out. Throws when the ids cannot be read.
 */
export async function antigravityResumeCandidates(
  configDir: string,
  worktree: string,
  platform: NodeJS.Platform = process.platform,
): Promise<Set<string>> {
  const ids = await antigravitySnapshot(configDir);
  const cache = await antigravityWorkspaceCache(configDir);
  if (cache === null) return ids;
  return new Set([...ids].filter((id) => !elsewhereOnly(cache, id, worktree, platform)));
}

/**
 * The one conversation that appeared since `known` was taken and that the
 * cache names for `worktree`, or null. Any doubt is null: another new id
 * beside it, no cache entry for this worktree, cache entries for it that
 * disagree, or a store that cannot be read.
 */
async function newConversationOnce(
  configDir: string,
  worktree: string,
  known: ReadonlySet<string>,
  platform: NodeJS.Platform,
): Promise<string | null> {
  const ids = await antigravityConversationIds(configDir);
  const cache = await antigravityWorkspaceCache(configDir);
  if (ids === null || cache === null) return null;
  const own = new Set(
    cache.filter(([workspace]) => sameNativeCwd(workspace, worktree, platform)).map(([, id]) => id),
  );
  if (own.size !== 1) return null;
  const [named] = own;
  const fresh = [...ids].filter(
    (id) => !known.has(id) && !elsewhereOnly(cache, id, worktree, platform),
  );
  return fresh.length === 1 && fresh[0] === named ? named! : null;
}

export interface ResolveOptions {
  /** How long to keep looking; 0 looks once. */
  deadlineMs?: number;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  platform?: NodeJS.Platform;
}

/**
 * Looks for the new conversation until it is found or the deadline passes.
 * `known` holds every id that is not this launch's: the snapshot taken before
 * it, and those other sessions hold.
 */
export async function resolveAntigravityRef(
  configDir: string,
  worktree: string,
  known: ReadonlySet<string>,
  options: ResolveOptions = {},
): Promise<string | null> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const platform = options.platform ?? process.platform;
  const deadline = now() + (options.deadlineMs ?? 10_000);
  for (;;) {
    const found = await newConversationOnce(configDir, worktree, known, platform);
    if (found !== null) return found;
    if (now() >= deadline) return null;
    await sleep(options.intervalMs ?? 150);
  }
}

/** False only when the cache names `ref` solely for another workspace. */
export async function antigravityRefMatches(
  configDir: string,
  ref: string,
  worktree: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const cache = await antigravityWorkspaceCache(configDir);
  return cache === null || !elsewhereOnly(cache, ref, worktree, platform);
}

/** Whether the account holds `ref`. A store that cannot be read is not proof it is gone. */
export async function antigravityHasConversation(configDir: string, ref: string): Promise<boolean> {
  const ids = await antigravityConversationIds(configDir);
  return ids === null || ids.has(ref);
}

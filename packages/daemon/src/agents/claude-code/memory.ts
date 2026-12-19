import * as fsp from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import type {
  MemoryLiveKey,
  MemoryPlace,
  MemoryPlaceKind,
  MemoryPlaces,
  MemoryPlacesInput,
  MemoryUnavailableReason,
} from '../adapter.js';
import { stripLongPathPrefix } from '../accounts/owned-dir.js';
import {
  realMemoryFolder,
  unreadableLog,
  type MemoryFolderCheck,
  type MemoryGuardFs,
} from '../memory-places.js';
import { claudeStoreKey, type StoreKey, type StoreKeyGap } from './launch-settings.js';

/**
 * Where a project's Claude Code auto memory can be on disk (memory and
 * history M18a, SPEC §5 "Project memory"). Every place sits under one key,
 * `claudeStoreKey` of the project's repository (the real path of its main
 * repository root), never `claudeProjectKey` of a worktree path:
 *
 * - `shared`: `<shared>/memory/<key>`, the copy `writeClaudeLaunchSettings`
 *   makes at the first launch with shared config on. Puddle names it in the
 *   launch file's `autoMemoryDirectory` only while shared config is on.
 * - `store`: `<store>/<key>/memory`, once adoption moved an account's
 *   `projects/<key>` into the profile's store.
 * - `account`: `<config>/projects/<key>/memory` while that `projects/<key>` is
 *   a real folder, not a link to the store: before the key is adopted, for
 *   ever for a code project whose sessions all ran in linked worktrees, and on
 *   Windows for an account whose junction could not be made.
 *
 * The layout is read from the share header's note on Claude Code 2.1.303 (a
 * linked worktree and a subfolder each get their own transcript name, and
 * only auto memory goes under the main root's name). Where Claude Code writes
 * memory with shared config off and on is fact H10, still open. That
 * `autoMemoryDirectory` from `--settings` is honoured is unconfirmed too
 * (account-switching P8b), so a `shared` place being named does not mean
 * Claude writes there. This module lists what exists and claims nothing else.
 *
 * It creates nothing, writes nothing and follows no link. Every folder passes
 * `realMemoryFolder` before anything in it is listed.
 */

type StoreKeyFn = (cwd: string, options?: { signal?: AbortSignal }) => Promise<StoreKey>;

export interface ClaudeMemoryOptions {
  /** `claudeStoreKey` by default. Tests inject one, so no case needs git. */
  storeKey?: StoreKeyFn;
  /** `node:fs/promises` by default. */
  fs?: MemoryGuardFs;
}

/** At most this many live folder keys are computed at once. */
export const LIVE_KEY_CONCURRENCY = 4;

const GAP_REASONS: Readonly<Record<StoreKeyGap, MemoryUnavailableReason>> = {
  hashed: 'hashed',
  bare: 'bare',
  'no-main-worktree': 'no_main_worktree',
};

export async function claudeMemoryPlaces(
  input: MemoryPlacesInput,
  options: ClaudeMemoryOptions = {},
): Promise<MemoryPlaces> {
  const fs = options.fs ?? fsp;
  const storeKey = options.storeKey ?? claudeStoreKey;
  const platform = input.platform ?? process.platform;
  try {
    await fs.lstat(input.repoPath);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return { state: 'unavailable', reason: 'repository_missing' };
    // Any other failure: git's own call below reports it.
  }
  let answer: StoreKey;
  try {
    answer = await storeKey(input.repoPath);
  } catch (error) {
    console.warn(`project memory: no store key (${nameOf(error)})`);
    return { state: 'unavailable', reason: 'git_failed' };
  }
  if (answer.key === null) return { state: 'unavailable', reason: GAP_REASONS[answer.reason] };
  const key = answer.key;

  const found: Array<MemoryPlace & { accountIds: number[] }> = [];
  let refused = 0;
  const unreadable = unreadableLog();
  // A folder Puddle could not look in (EPERM, EACCES, a delete-pending folder
  // on Windows) is refused, never absent, and never hides the other places.
  const guard = async (dir: string): Promise<MemoryFolderCheck> => {
    try {
      return await realMemoryFolder(input.profilesDir, dir, platform, fs);
    } catch (error) {
      unreadable(error);
      return { state: 'refused' };
    }
  };
  const consider = async (
    kind: MemoryPlaceKind,
    dir: string,
    accountId: number | null,
    namedByPuddle: boolean,
  ) => {
    const check = await guard(dir);
    if (check.state === 'refused') refused++;
    if (check.state !== 'ok') return;
    const same = found.find((place) => samePath(place.real, check.real, platform));
    if (same) {
      // Two account rows holding one config folder: one place, both accounts.
      if (same.kind === 'account' && accountId !== null) same.accountIds.push(accountId);
      return;
    }
    found.push({
      kind,
      accountId,
      dir,
      real: check.real,
      namedByPuddle,
      accountIds: accountId === null ? [] : [accountId],
    });
  };

  await consider('shared', join(input.sharedDir, 'memory', key), null, input.sharedConfigOn);
  await consider('store', join(input.storeRoot, key, 'memory'), null, false);
  const path = platform === 'win32' ? win32 : posix;
  for (const account of input.accounts) {
    const rel = path.relative(input.profilesDir, account.config_dir);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      refused++; // Not Puddle's: no file call is made anywhere under it.
      continue;
    }
    const projects = await guard(join(account.config_dir, 'projects'));
    if (projects.state === 'refused') refused++;
    if (projects.state !== 'ok') continue;
    let own;
    try {
      own = await fs.lstat(join(projects.real, key));
    } catch (error) {
      if (codeOf(error) === 'ENOENT') continue;
      unreadable(error);
      refused++;
      continue;
    }
    // A link reaches the store, which is listed once as `store`.
    if (own.isSymbolicLink()) continue;
    if (!own.isDirectory()) {
      refused++;
      continue;
    }
    await consider(
      'account',
      join(account.config_dir, 'projects', key, 'memory'),
      account.id,
      false,
    );
  }

  const liveKeys = await liveFolderKeys(input, key, storeKey, platform);
  return { state: 'found', key, places: found, refused, liveKeys };
}

/**
 * The key answer for each live folder, at most four at a time, none started
 * after the signal aborts. On an abort the answer comes at once, `unknown`
 * for every call not settled: the same signal ends their git processes, so
 * nothing outlives the request.
 */
async function liveFolderKeys(
  input: MemoryPlacesInput,
  key: string,
  storeKey: StoreKeyFn,
  platform: NodeJS.Platform,
): Promise<MemoryLiveKey[]> {
  const folders = input.liveFolders;
  const answers: MemoryLiveKey[] = folders.map(() => 'unknown');
  const signal = input.signal;
  if (folders.length === 0 || signal.aborted) return answers;
  const logged = new Set<string>();
  return new Promise((resolve) => {
    let next = 0;
    let running = 0;
    let settled = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', finish);
      resolve(answers.slice());
    };
    signal.addEventListener('abort', finish, { once: true });
    const pump = () => {
      while (!done && !signal.aborted && running < LIVE_KEY_CONCURRENCY && next < folders.length) {
        const index = next++;
        running++;
        storeKey(folders[index]!, { signal })
          .then(
            (answer) => {
              if (done || answer.key === null) return;
              answers[index] = sameKey(answer.key, key, platform) ? 'same' : 'other';
            },
            (error: unknown) => {
              if (done) return;
              const name = nameOf(error);
              if (logged.has(name)) return;
              logged.add(name);
              console.warn(`project memory: live folder key failed (${name})`);
            },
          )
          .finally(() => {
            running--;
            settled++;
            if (settled === folders.length) finish();
            else pump();
          });
      }
    };
    pump();
  });
}

function sameKey(a: string, b: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return a === b;
  const norm = (value: string) => win32.resolve(stripLongPathPrefix(value)).toLowerCase();
  return norm(a) === norm(b);
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

/** The error's name only: a `GitError` message holds git's stderr and the path. */
function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryPlacesInput } from '../../../src/agents/adapter.js';
import {
  claudeMemoryPlaces,
  type ClaudeMemoryOptions,
} from '../../../src/agents/claude-code/memory.js';
import {
  claudeProjectKey,
  type StoreKey,
} from '../../../src/agents/claude-code/launch-settings.js';
import { GitError } from '../../../src/git/exec.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';
import { initRepo, sh } from '../../helpers/git-fixtures.js';
import { makeDirLink, plantMemory, treeSnapshot } from '../../helpers/project-memory.js';

/**
 * Claude's memory places (memory and history M18a). One test per row of the
 * brief's cases table, each planting only those folders, with an injected
 * store key unless the test names the real one. No real config folder is
 * read, no agent runs, and the temporary home is unchanged by every call.
 */
const KEY = 'K-project';
const dirs = temporaryDirs();
const repos: string[] = [];
let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  dirs.removeAll();
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

interface Home {
  root: string;
  profiles: string;
  shared: string;
  store: string;
  repo: string;
  config(label: string): string;
}

function home(): Home {
  const root = realpathSync(dirs.make('puddle-claude-memory-'));
  const profiles = join(root, 'profiles');
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const profile = join(profiles, 'aaaaaaaaaa');
  mkdirSync(profile, { recursive: true });
  return {
    root,
    profiles,
    repo,
    shared: join(profile, 'shared', 'claude-code'),
    store: join(profile, 'sessions', 'claude-code'),
    config: (label) => join(profile, 'accounts', 'claude-code', label),
  };
}

function input(h: Home, over: Partial<MemoryPlacesInput> = {}): MemoryPlacesInput {
  return {
    repoPath: h.repo,
    profilesDir: h.profiles,
    sharedDir: h.shared,
    sharedConfigOn: false,
    storeRoot: h.store,
    accounts: [
      { id: 1, config_dir: h.config('a') },
      { id: 2, config_dir: h.config('b') },
    ],
    liveFolders: [],
    signal: new AbortController().signal,
    ...over,
  };
}

const fixedKey = async (): Promise<StoreKey> => ({ key: KEY });

/** Calls the hook and checks the whole temporary home is unchanged by it. */
async function places(
  h: Home,
  over: Partial<MemoryPlacesInput> = {},
  storeKey: NonNullable<ClaudeMemoryOptions['storeKey']> = fixedKey,
) {
  const before = treeSnapshot(h.root);
  const answer = await claudeMemoryPlaces(input(h, over), { storeKey });
  expect(treeSnapshot(h.root)).toEqual(before);
  return answer;
}

function summary(answer: Awaited<ReturnType<typeof claudeMemoryPlaces>>) {
  if (answer.state !== 'found') return answer;
  return {
    refused: answer.refused,
    places: answer.places.map((p) => ({
      kind: p.kind,
      accountId: p.accountId,
      accountIds: p.accountIds,
      namedByPuddle: p.namedByPuddle,
      dir: p.dir,
    })),
  };
}

describe('claudeMemoryPlaces: the cases table', () => {
  it('lists nothing for a chat project with no session yet, shared config off or on', async () => {
    const h = home();
    for (const sharedConfigOn of [false, true])
      expect(summary(await places(h, { sharedConfigOn }))).toEqual({ refused: 0, places: [] });
  });

  it('lists the account folder of a first session before adoption, and the shared one when on', async () => {
    const h = home();
    plantMemory(join(h.config('a'), 'projects', KEY, 'memory'), { 'MEMORY.md': 'a' });
    const account = {
      kind: 'account',
      accountId: 1,
      accountIds: [1],
      namedByPuddle: false,
      dir: join(h.config('a'), 'projects', KEY, 'memory'),
    };
    expect(summary(await places(h))).toEqual({ refused: 0, places: [account] });
    plantMemory(join(h.shared, 'memory', KEY), { 'MEMORY.md': 's' });
    expect(summary(await places(h, { sharedConfigOn: true }))).toEqual({
      refused: 0,
      places: [
        {
          kind: 'shared',
          accountId: null,
          accountIds: [],
          namedByPuddle: true,
          dir: join(h.shared, 'memory', KEY),
        },
        account,
      ],
    });
  });

  it('lists the store after adoption, no place for a linked account, and a real one that stayed', async () => {
    const h = home();
    plantMemory(join(h.store, KEY, 'memory'), { 'MEMORY.md': 'store' });
    mkdirSync(join(h.config('a'), 'projects'), { recursive: true });
    makeDirLink(join(h.store, KEY), join(h.config('a'), 'projects', KEY));
    // Account b's junction could not be made: its own folder stays real.
    plantMemory(join(h.config('b'), 'projects', KEY, 'memory'), { 'MEMORY.md': 'b' });
    const store = {
      kind: 'store',
      accountId: null,
      accountIds: [],
      namedByPuddle: false,
      dir: join(h.store, KEY, 'memory'),
    };
    const b = {
      kind: 'account',
      accountId: 2,
      accountIds: [2],
      namedByPuddle: false,
      dir: join(h.config('b'), 'projects', KEY, 'memory'),
    };
    expect(summary(await places(h))).toEqual({ refused: 0, places: [store, b] });
    plantMemory(join(h.shared, 'memory', KEY));
    expect(summary(await places(h, { sharedConfigOn: true }))).toEqual({
      refused: 0,
      places: [
        {
          kind: 'shared',
          accountId: null,
          accountIds: [],
          namedByPuddle: true,
          dir: join(h.shared, 'memory', KEY),
        },
        store,
        b,
      ],
    });
  });

  it('lists each account of a code project whose sessions ran only in linked worktrees', async () => {
    const h = home();
    plantMemory(join(h.config('a'), 'projects', KEY, 'memory'), { 'MEMORY.md': 'a' });
    plantMemory(join(h.config('b'), 'projects', KEY, 'memory'), { 'topic.md': 'b' });
    expect(summary(await places(h))).toEqual({
      refused: 0,
      places: [
        {
          kind: 'account',
          accountId: 1,
          accountIds: [1],
          namedByPuddle: false,
          dir: join(h.config('a'), 'projects', KEY, 'memory'),
        },
        {
          kind: 'account',
          accountId: 2,
          accountIds: [2],
          namedByPuddle: false,
          dir: join(h.config('b'), 'projects', KEY, 'memory'),
        },
      ],
    });
  });

  it('lists the store for a code project with a session in the main clone after adoption', async () => {
    const h = home();
    plantMemory(join(h.store, KEY, 'memory'), { 'MEMORY.md': 'store' });
    for (const label of ['a', 'b']) {
      mkdirSync(join(h.config(label), 'projects'), { recursive: true });
      makeDirLink(join(h.store, KEY), join(h.config(label), 'projects', KEY));
    }
    expect(summary(await places(h))).toEqual({
      refused: 0,
      places: [
        {
          kind: 'store',
          accountId: null,
          accountIds: [],
          namedByPuddle: false,
          dir: join(h.store, KEY, 'memory'),
        },
      ],
    });
  });

  it('lists the shared folder after shared config was turned off, as not named', async () => {
    const h = home();
    plantMemory(join(h.shared, 'memory', KEY), { 'MEMORY.md': 's' });
    plantMemory(join(h.store, KEY, 'memory'), { 'MEMORY.md': 't' });
    expect(summary(await places(h, { sharedConfigOn: false }))).toEqual({
      refused: 0,
      places: [
        {
          kind: 'shared',
          accountId: null,
          accountIds: [],
          namedByPuddle: false,
          dir: join(h.shared, 'memory', KEY),
        },
        {
          kind: 'store',
          accountId: null,
          accountIds: [],
          namedByPuddle: false,
          dir: join(h.store, KEY, 'memory'),
        },
      ],
    });
  });
});

describe('claudeMemoryPlaces: the guard', () => {
  it('refuses and counts an account memory folder that is a link', async () => {
    const h = home();
    const elsewhere = join(h.root, 'profiles', 'aaaaaaaaaa', 'elsewhere');
    plantMemory(elsewhere, { 'MEMORY.md': 'x' });
    mkdirSync(join(h.config('a'), 'projects', KEY), { recursive: true });
    makeDirLink(elsewhere, join(h.config('a'), 'projects', KEY, 'memory'));
    expect(summary(await places(h))).toEqual({ refused: 1, places: [] });
  });

  it('refuses an account folder outside the profiles folder without a file call below it', async () => {
    const h = home();
    const outside = join(h.root, 'not-puddle');
    plantMemory(join(outside, 'projects', KEY, 'memory'), { 'MEMORY.md': 'x' });
    const calls: string[] = [];
    const spy = {
      lstat: (path: string) => {
        calls.push(path);
        return fsp.lstat(path);
      },
      realpath: (path: string) => {
        calls.push(path);
        return fsp.realpath(path);
      },
    };
    const answer = await claudeMemoryPlaces(
      input(h, { accounts: [{ id: 1, config_dir: outside }] }),
      { storeKey: fixedKey, fs: spy as never },
    );
    expect(summary(answer)).toEqual({ refused: 1, places: [] });
    expect(calls.filter((path) => path === outside || path.startsWith(outside + sep))).toEqual([]);
  });

  it('keeps one account place for two rows holding one config folder, naming both', async () => {
    const h = home();
    plantMemory(join(h.config('a'), 'projects', KEY, 'memory'), { 'MEMORY.md': 'a' });
    const answer = await places(h, {
      accounts: [
        { id: 4, config_dir: h.config('a') },
        { id: 7, config_dir: h.config('a') },
      ],
    });
    expect(summary(answer)).toEqual({
      refused: 0,
      places: [
        {
          kind: 'account',
          accountId: 4,
          accountIds: [4, 7],
          namedByPuddle: false,
          dir: join(h.config('a'), 'projects', KEY, 'memory'),
        },
      ],
    });
  });

  it('counts a folder it could not look in as refused and keeps every other place', async () => {
    const h = home();
    plantMemory(join(h.shared, 'memory', KEY), { 'MEMORY.md': 's' });
    plantMemory(join(h.store, KEY, 'memory'), { 'MEMORY.md': 't' });
    plantMemory(join(h.config('a'), 'projects', KEY, 'memory'), { 'MEMORY.md': 'a' });
    plantMemory(join(h.config('b'), 'projects', KEY, 'memory'), { 'MEMORY.md': 'b' });
    plantMemory(join(h.config('c'), 'projects', KEY, 'memory'), { 'MEMORY.md': 'c' });
    const refuse = (code: string, path: string) =>
      Promise.reject(Object.assign(new Error(`${code}: marker ${path}`), { code }));
    // Account b's `projects/K` is refused by its own lstat (a delete-pending
    // folder on Windows), account c's `projects` by the guard's walk (an ACL).
    const fs = {
      lstat: (path: string) =>
        path === join(h.config('b'), 'projects', KEY)
          ? refuse('EPERM', path)
          : path === join(h.config('c'), 'projects')
            ? refuse('EACCES', path)
            : fsp.lstat(path),
      realpath: (path: string) => fsp.realpath(path),
    };
    const answer = await claudeMemoryPlaces(
      input(h, {
        accounts: [
          { id: 1, config_dir: h.config('a') },
          { id: 2, config_dir: h.config('b') },
          { id: 3, config_dir: h.config('c') },
        ],
      }),
      { storeKey: fixedKey, fs: fs as never },
    );
    expect(summary(answer)).toMatchObject({
      refused: 2,
      places: [
        { kind: 'shared', accountId: null },
        { kind: 'store', accountId: null },
        { kind: 'account', accountId: 1 },
      ],
    });
    const lines = warn.mock.calls.map((call: unknown[]) => call.join(' '));
    expect(lines).toEqual([
      'project memory: folder not checked (EPERM)',
      'project memory: folder not checked (EACCES)',
    ]);
    for (const spy of [warn, error, log])
      expect(JSON.stringify(spy.mock.calls)).not.toContain('marker');
  });

  it('gives each place its real path', async () => {
    const h = home();
    plantMemory(join(h.store, KEY, 'memory'));
    const answer = await places(h);
    expect(answer.state === 'found' && answer.places[0]!.real).toBe(
      realpathSync(join(h.store, KEY, 'memory')),
    );
  });
});

describe('claudeMemoryPlaces: unavailable', () => {
  it('maps each gap to its reason', async () => {
    const h = home();
    for (const [gap, reason] of [
      ['hashed', 'hashed'],
      ['bare', 'bare'],
      ['no-main-worktree', 'no_main_worktree'],
    ] as const)
      expect(await places(h, {}, async () => ({ key: null, reason: gap }))).toEqual({
        state: 'unavailable',
        reason,
      });
  });

  it('answers git_failed when git throws, logging the error name only', async () => {
    const h = home();
    const marker = join(h.root, 'MARKER-git-path');
    const answer = await places(h, {}, async () => {
      throw new GitError(['rev-parse'], 128, `fatal: ${marker} is locked`);
    });
    expect(answer).toEqual({ state: 'unavailable', reason: 'git_failed' });
    expect(warn).toHaveBeenCalledWith('project memory: no store key (GitError)');
    for (const spy of [warn, error, log])
      expect(JSON.stringify(spy.mock.calls)).not.toContain('MARKER');
  });

  it('answers repository_missing for a repository path that does not exist', async () => {
    const h = home();
    expect(await places(h, { repoPath: join(h.root, 'gone') })).toEqual({
      state: 'unavailable',
      reason: 'repository_missing',
    });
  });
});

describe('claudeMemoryPlaces: the real store key', () => {
  it('names one store place for the main folder and a linked worktree, and tells live keys', async () => {
    const h = home();
    const main = initRepo();
    const other = initRepo();
    repos.push(main, other);
    const worktree = `${main}-wt`;
    repos.push(worktree);
    sh(main, 'worktree', 'add', '-b', 'side', worktree);
    const key = claudeProjectKey(realpathSync(main))!;
    plantMemory(join(h.store, key, 'memory'), { 'MEMORY.md': 'x' });
    for (const repoPath of [main, worktree]) {
      const answer = await claudeMemoryPlaces(
        input(h, { repoPath, liveFolders: [main, worktree, other] }),
      );
      expect(answer.state).toBe('found');
      if (answer.state !== 'found') continue;
      expect(answer.places.map((p) => [p.kind, p.dir])).toEqual([
        ['store', join(h.store, key, 'memory')],
      ]);
      expect(answer.liveKeys).toEqual(['same', 'same', 'other']);
    }
  });
});

describe('claudeMemoryPlaces: live keys', () => {
  const folders = (n: number) => Array.from({ length: n }, (_, i) => `/live/${String(i)}`);

  it('answers unknown for a throw, a gap and an already aborted signal', async () => {
    const h = home();
    const thrown = await places(h, { liveFolders: ['/live/a'] }, async (cwd) => {
      if (cwd === h.repo) return { key: KEY };
      throw new Error('boom');
    });
    expect(thrown.state === 'found' && thrown.liveKeys).toEqual(['unknown']);
    expect(warn).toHaveBeenCalledWith('project memory: live folder key failed (Error)');
    const gap = await places(h, { liveFolders: ['/live/a'] }, async (cwd) =>
      cwd === h.repo ? { key: KEY } : { key: null, reason: 'bare' },
    );
    expect(gap.state === 'found' && gap.liveKeys).toEqual(['unknown']);
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const aborted = await places(
      h,
      { liveFolders: ['/live/a', '/live/b'], signal: controller.signal },
      async (cwd) => {
        if (cwd !== h.repo) calls++;
        return { key: KEY };
      },
    );
    expect(aborted.state === 'found' && aborted.liveKeys).toEqual(['unknown', 'unknown']);
    expect(calls).toBe(0);
  });

  it('answers same and other, ignoring case only on win32', async () => {
    const h = home();
    const keyOf = async (cwd: string): Promise<StoreKey> =>
      cwd === h.repo ? { key: KEY } : { key: cwd === '/live/0' ? KEY.toLowerCase() : 'other' };
    const posix = await places(h, { liveFolders: folders(2), platform: 'linux' }, keyOf);
    expect(posix.state === 'found' && posix.liveKeys).toEqual(['other', 'other']);
    const windows = await places(h, { liveFolders: folders(2), platform: 'win32' }, keyOf);
    expect(windows.state === 'found' && windows.liveKeys).toEqual(['same', 'other']);
  });

  it('runs at most four at a time, passes the signal on every call, and starts none after an abort', async () => {
    const h = home();
    const controller = new AbortController();
    let inFlight = 0;
    let most = 0;
    const seen: Array<AbortSignal | undefined> = [];
    const pending: Array<() => void> = [];
    const storeKey = (cwd: string, options?: { signal?: AbortSignal }): Promise<StoreKey> => {
      if (cwd === h.repo) return Promise.resolve({ key: KEY });
      seen.push(options?.signal);
      inFlight++;
      most = Math.max(most, inFlight);
      return new Promise((resolve) => {
        pending.push(() => {
          inFlight--;
          resolve({ key: KEY });
        });
      });
    };
    const call = claudeMemoryPlaces(
      input(h, { liveFolders: folders(10), signal: controller.signal }),
      { storeKey },
    );
    // Settle the first four, then let four more start, then abort.
    await vi.waitFor(() => expect(pending.length).toBe(4));
    for (const release of pending.splice(0)) release();
    await vi.waitFor(() => expect(pending.length).toBe(4));
    controller.abort();
    const answer = await call;
    for (const release of pending.splice(0)) release();
    await Promise.resolve();
    expect(most).toBe(4);
    expect(seen).toHaveLength(8);
    expect(seen.every((signal) => signal === controller.signal)).toBe(true);
    expect(answer.state === 'found' && answer.liveKeys).toEqual([
      'same',
      'same',
      'same',
      'same',
      ...Array.from({ length: 6 }, () => 'unknown'),
    ]);
  });
});

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { claudeConversationShare } from '../../src/agents/claude-code/share.js';
import type { AccountStore } from '../../src/db/stores/accounts.js';
import type { EventStore } from '../../src/db/stores/events.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import type { PuddlePaths } from '../../src/paths.js';
import { ConversationShare } from '../../src/sessions/conversation-share.js';
import { fakeAdapter } from '../helpers/daemon-fixtures.js';
import {
  claudeProjectKey,
  claudeStoreKey,
  collectLaunchSettings,
  launchSettingsArgs,
  launchSettingsPath,
  writeClaudeLaunchSettings,
} from '../../src/agents/claude-code/launch-settings.js';
import { claudeSettingProblem } from '../../src/agents/claude-code/settings-rules.js';
import { initRepo, sh } from '../helpers/git-fixtures.js';

/**
 * Per-repository shared memory (SPEC §5): each Puddle launch of a Claude
 * account with shared config on carries a per-launch settings file whose
 * `autoMemoryDirectory` points at the profile's shared memory folder for the
 * repository, so every account reads and writes one memory per project.
 */

const SESSION = '0b6f6a1e-2f4c-4d1a-9c55-6a1c0e9b2d3f';

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** A config dir, a shared folder and a canonical store root, all fresh. */
function dirs() {
  const root = temp('puddle-cc-launch-');
  const configDir = join(root, 'account');
  const sharedDir = join(root, 'shared');
  const storeRoot = join(root, 'store');
  for (const dir of [configDir, sharedDir, storeRoot]) mkdirSync(dir);
  return { root, configDir, sharedDir, storeRoot };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

describe('Claude project key', () => {
  it('replaces every character that is not a letter or digit, as Claude 2.1.209 named the store', () => {
    // Pinned from the store directory Claude 2.1.209 created for /private/tmp/x.
    expect(claudeProjectKey('/private/tmp/x')).toBe('-private-tmp-x');
    expect(claudeProjectKey('/Users/alice/src/my repo.v2')).toBe('-Users-alice-src-my-repo-v2');
    expect(claudeProjectKey('/home/a_b/c-d')).toBe('-home-a-b-c-d');
  });

  it('gives no key for a path whose escaped form passes 200 characters', () => {
    // Claude adds a hash Puddle cannot reproduce for those, so it does not guess.
    expect(claudeProjectKey(`/${'a'.repeat(199)}`)).toBe(`-${'a'.repeat(199)}`);
    expect(claudeProjectKey(`/${'a'.repeat(200)}`)).toBeNull();
  });
});

describe('Claude store key', () => {
  it('derives the key of a linked worktree from the main repository root', async () => {
    const main = realpathSync(initRepo());
    const worktree = join(temp('puddle-cc-wt-'), 'feature');
    sh(main, 'worktree', 'add', '-b', 'feature', worktree);
    const key = await claudeStoreKey(worktree);
    expect(key).toEqual({ key: claudeProjectKey(main) });
    expect(await claudeStoreKey(main)).toEqual(key);
  });

  it('equals the store directory adopted for a conversation at the main root, whose memory a worktree launch uses', async () => {
    // The main root's name, with each character that is not a letter or
    // digit replaced by `-` (2.1.209 gave `-private-tmp-x` for
    // `/private/tmp/x`). 2.1.208 was recorded storing a linked worktree's
    // conversation there. 2.1.303 stores it under the worktree's own name and
    // keeps only memory under the main root's (check 7), so this is the
    // directory the store adopts for a conversation that ran at the main
    // root. This writes that name character by character, apart from
    // claudeProjectKey, and the real ConversationShare adopts the directory
    // into the store.
    const recorded = (path: string) =>
      [...path].map((c) => (/^[A-Za-z0-9]$/.test(c) ? c : '-')).join('');
    expect(recorded('/private/tmp/x')).toBe('-private-tmp-x');

    const main = realpathSync(initRepo());
    const worktree = join(temp('puddle-cc-wt-'), 'feature');
    sh(main, 'worktree', 'add', '-b', 'feature', worktree);
    const { configDir, sharedDir, storeRoot } = dirs();
    const ref = '3f1c8a52-7d4e-4b9a-8c21-5e6f7a8b9c0d';
    const claudeDir = join(configDir, 'projects', recorded(main));
    mkdirSync(join(claudeDir, 'memory'), { recursive: true });
    writeFileSync(join(claudeDir, `${ref}.jsonl`), '{}\n');
    writeFileSync(join(claudeDir, 'memory', 'MEMORY.md'), '- adopted fact\n');

    const account: Account = {
      id: 1,
      profile_id: 'p',
      agent_type: 'claude-code',
      label: 'one',
      config_dir: configDir,
      skip_permissions_default: false,
      logged_in: true,
      created_at: '2026-01-01T00:00:00Z',
    };
    const share = new ConversationShare({
      accounts: { get: () => account, list: () => [account] } as unknown as AccountStore,
      adapters: new AdapterRegistry([
        { ...fakeAdapter({ id: 'claude-code' }), conversationShare: claudeConversationShare },
      ]),
      paths: { profileSessionsDir: () => storeRoot } as unknown as PuddlePaths,
      mutex: new KeyedMutex(),
      events: { record: () => undefined } as unknown as EventStore,
    });
    const adopted = await share.adoptIfNeeded({
      id: SESSION,
      agent_type: 'claude-code',
      account_id: 1,
      agent_session_ref: ref,
    });
    expect(adopted).toBe(true);
    const [storeDir, ...others] = readdirSync(storeRoot);
    expect(others).toEqual([]);
    expect(lstatSync(claudeDir).isSymbolicLink()).toBe(true);

    expect(await claudeStoreKey(worktree)).toEqual({ key: storeDir });
    // The launch from the worktree finds that adopted directory's memory.
    await writeClaudeLaunchSettings(configDir, {
      sessionId: SESSION,
      launchDir: worktree,
      sharedDir,
      storeRoot,
      retentionDays: 30,
    });
    expect(readFileSync(join(sharedDir, 'memory', storeDir!, 'MEMORY.md'), 'utf8')).toBe(
      '- adopted fact\n',
    );
  });

  it('uses the repository root for a subdirectory and the real path through a link', async () => {
    const main = realpathSync(initRepo());
    mkdirSync(join(main, 'src', 'deep'), { recursive: true });
    expect(await claudeStoreKey(join(main, 'src', 'deep'))).toEqual({
      key: claudeProjectKey(main),
    });
    const link = join(temp('puddle-cc-link-'), 'repo');
    symlinkSync(main, link);
    expect(await claudeStoreKey(link)).toEqual({ key: claudeProjectKey(main) });
  });

  it('uses the real directory itself outside a repository', async () => {
    const plain = temp('puddle-cc-plain-');
    expect(await claudeStoreKey(plain)).toEqual({ key: claudeProjectKey(plain) });
  });

  it('fails on a git failure that is not "not a git repository", never forking the memory', async () => {
    // A worktree whose git cannot run must not fall back to its own path:
    // that key names a new, empty memory folder.
    const main = realpathSync(initRepo());
    const worktree = join(temp('puddle-cc-wt-'), 'feature');
    sh(main, 'worktree', 'add', '-b', 'feature', worktree);
    const path = process.env.PATH;
    process.env.PATH = temp('puddle-cc-nogit-');
    try {
      await expect(claudeStoreKey(worktree)).rejects.toThrow(/git/);
    } finally {
      process.env.PATH = path;
    }
  });

  it('names a repository with a separate git dir after its working tree', async () => {
    const root = temp('puddle-cc-sep-');
    const tree = join(root, 'tree');
    sh(root, 'init', '-b', 'main', '--separate-git-dir', join(root, 'meta'), tree);
    expect(await claudeStoreKey(tree)).toEqual({ key: claudeProjectKey(tree) });
  });

  it('gives a reason instead of a key for a bare repository and its linked worktrees', async () => {
    const root = temp('puddle-cc-bare-');
    const bare = join(root, 'repo.git');
    sh(root, 'clone', '--bare', realpathSync(initRepo()), bare);
    expect(await claudeStoreKey(bare)).toEqual({ key: null, reason: 'bare' });
    const worktree = join(root, 'feature');
    sh(bare, 'worktree', 'add', '-b', 'feature', worktree);
    expect(await claudeStoreKey(worktree)).toEqual({ key: null, reason: 'no-main-worktree' });
  });

  it('gives a reason for a linked worktree of a repository with a separate git dir', async () => {
    const root = temp('puddle-cc-sepwt-');
    const tree = join(root, 'tree');
    sh(root, 'init', '-b', 'main', '--separate-git-dir', join(root, 'meta'), tree);
    sh(tree, 'config', 'user.email', 'alice@example.com');
    sh(tree, 'config', 'user.name', 'alice');
    sh(tree, 'commit', '--allow-empty', '-m', 'initial');
    const worktree = join(root, 'feature');
    sh(tree, 'worktree', 'add', '-b', 'feature', worktree);
    expect(await claudeStoreKey(worktree)).toEqual({ key: null, reason: 'no-main-worktree' });
  });
});

describe('launch settings file', () => {
  it('holds the shared memory folder for the repository and the retention floor', async () => {
    const { configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const key = claudeProjectKey(repo)!;
    await writeClaudeLaunchSettings(configDir, {
      sessionId: SESSION,
      launchDir: repo,
      sharedDir,
      storeRoot,
      retentionDays: 3650,
    });
    const file = launchSettingsPath(configDir, SESSION);
    expect(file).toBe(join(configDir, 'puddle-launch', `${SESSION}.json`));
    const settings = readJson(file);
    expect(settings).toEqual({
      autoMemoryDirectory: join(sharedDir, 'memory', key),
      cleanupPeriodDays: 3650,
    });
    expect(lstatSync(join(sharedDir, 'memory', key)).isDirectory()).toBe(true);
    expect(claudeSettingProblem('autoMemoryDirectory', settings.autoMemoryDirectory)).toBeNull();
  });

  it('never carries a retention value below one the account or project already holds', async () => {
    // Command-line settings outrank user, project and local settings, so a
    // launch file holding the floor would lower a higher value set there and
    // let this launch sweep transcripts every account shares.
    const { configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const launch = { sessionId: SESSION, launchDir: repo, sharedDir, storeRoot, retentionDays: 30 };
    const file = launchSettingsPath(configDir, SESSION);

    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 365 }));
    await writeClaudeLaunchSettings(configDir, launch);
    expect(readJson(file).cleanupPeriodDays).toBe(365);

    mkdirSync(join(repo, '.claude'));
    writeFileSync(
      join(repo, '.claude', 'settings.json'),
      JSON.stringify({ cleanupPeriodDays: 400 }),
    );
    writeFileSync(
      join(repo, '.claude', 'settings.local.json'),
      JSON.stringify({ cleanupPeriodDays: 500 }),
    );
    await writeClaudeLaunchSettings(configDir, launch);
    expect(readJson(file).cleanupPeriodDays).toBe(500);

    // A lower value anywhere still gives the floor, and a corrupt project
    // file is passed over.
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 7 }));
    writeFileSync(join(repo, '.claude', 'settings.json'), '{ not json');
    writeFileSync(join(repo, '.claude', 'settings.local.json'), JSON.stringify({}));
    await writeClaudeLaunchSettings(configDir, launch);
    expect(readJson(file).cleanupPeriodDays).toBe(30);

    // A value too large to write safely is left to the file that holds it.
    writeFileSync(join(configDir, 'settings.json'), '{"cleanupPeriodDays": 1e300}');
    await writeClaudeLaunchSettings(configDir, launch);
    expect(readJson(file)).not.toHaveProperty('cleanupPeriodDays');
  });

  it('refuses a corrupt or symlinked account settings file and keeps the earlier launch file', async () => {
    const { root, configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const launch = { sessionId: SESSION, launchDir: repo, sharedDir, storeRoot, retentionDays: 30 };
    const file = launchSettingsPath(configDir, SESSION);
    await writeClaudeLaunchSettings(configDir, launch);
    const before = readFileSync(file, 'utf8');

    writeFileSync(join(configDir, 'settings.json'), '{ not json');
    await expect(writeClaudeLaunchSettings(configDir, launch)).rejects.toThrow(/settings\.json/);
    expect(readFileSync(file, 'utf8')).toBe(before);

    const outside = join(root, 'outside.json');
    writeFileSync(outside, JSON.stringify({ cleanupPeriodDays: 9999 }));
    rmSync(join(configDir, 'settings.json'));
    symlinkSync(outside, join(configDir, 'settings.json'));
    await expect(writeClaudeLaunchSettings(configDir, launch)).rejects.toThrow(/symlink/);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('copies the store memory of the repository once, never moving or overwriting', async () => {
    const { configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const key = claudeProjectKey(repo)!;
    // The adopted store directory for the repository, as ConversationShare keeps it.
    const storeMemory = join(storeRoot, key, 'memory');
    mkdirSync(join(storeMemory, 'topics'), { recursive: true });
    writeFileSync(join(storeMemory, 'MEMORY.md'), '- the build uses pnpm\n');
    writeFileSync(join(storeMemory, 'topics', 'tests.md'), '- run vitest in WSL\n');
    symlinkSync('/etc/hostname', join(storeMemory, 'outside.md'));
    const launch = { sessionId: SESSION, launchDir: repo, sharedDir, storeRoot, retentionDays: 30 };
    await writeClaudeLaunchSettings(configDir, launch);
    const shared = join(sharedDir, 'memory', key);
    expect(readFileSync(join(shared, 'MEMORY.md'), 'utf8')).toBe('- the build uses pnpm\n');
    expect(readFileSync(join(shared, 'topics', 'tests.md'), 'utf8')).toBe('- run vitest in WSL\n');
    // A link is never followed out of the store.
    expect(existsSync(join(shared, 'outside.md'))).toBe(false);
    // Copy, not move: the store keeps its memory.
    expect(readFileSync(join(storeMemory, 'MEMORY.md'), 'utf8')).toBe('- the build uses pnpm\n');

    // Claude edits the shared memory, and the store copy changes later on.
    writeFileSync(join(shared, 'MEMORY.md'), '- the build uses pnpm\n- remembered later\n');
    writeFileSync(join(storeMemory, 'MEMORY.md'), '- stale store text\n');
    writeFileSync(join(storeMemory, 'new.md'), '- added to the store later\n');
    await writeClaudeLaunchSettings(configDir, launch);
    expect(readFileSync(join(shared, 'MEMORY.md'), 'utf8')).toBe(
      '- the build uses pnpm\n- remembered later\n',
    );
    expect(existsSync(join(shared, 'new.md'))).toBe(false);
  });

  it('takes the memory of a repository the store has not adopted from the account itself', async () => {
    const { configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const key = claudeProjectKey(repo)!;
    mkdirSync(join(configDir, 'projects', key, 'memory'), { recursive: true });
    writeFileSync(join(configDir, 'projects', key, 'memory', 'MEMORY.md'), '- local fact\n');
    await writeClaudeLaunchSettings(configDir, {
      sessionId: SESSION,
      launchDir: repo,
      sharedDir,
      storeRoot,
      retentionDays: 30,
    });
    expect(readFileSync(join(sharedDir, 'memory', key, 'MEMORY.md'), 'utf8')).toBe(
      '- local fact\n',
    );
  });

  it('removes an earlier file and writes nothing while shared config is off', async () => {
    const { configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const on = { sessionId: SESSION, launchDir: repo, sharedDir, storeRoot, retentionDays: 30 };
    await writeClaudeLaunchSettings(configDir, on);
    expect(launchSettingsArgs(configDir, SESSION)).toEqual([
      '--settings',
      launchSettingsPath(configDir, SESSION),
    ]);
    await writeClaudeLaunchSettings(configDir, { ...on, sharedDir: null });
    expect(existsSync(launchSettingsPath(configDir, SESSION))).toBe(false);
    expect(launchSettingsArgs(configDir, SESSION)).toEqual([]);
    const fresh = dirs();
    await writeClaudeLaunchSettings(fresh.configDir, { ...on, sharedDir: null });
    expect(existsSync(join(fresh.configDir, 'puddle-launch'))).toBe(false);
  });

  it('refuses a symlinked launch folder and writes nothing through it', async () => {
    const { root, configDir, sharedDir, storeRoot } = dirs();
    const outside = join(root, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(configDir, 'puddle-launch'));
    await expect(
      writeClaudeLaunchSettings(configDir, {
        sessionId: SESSION,
        launchDir: realpathSync(initRepo()),
        sharedDir,
        storeRoot,
        retentionDays: 30,
      }),
    ).rejects.toThrow(/symlink/);
    expect(existsSync(join(outside, `${SESSION}.json`))).toBe(false);
    expect(launchSettingsArgs(configDir, SESSION)).toEqual([]);
  });

  it('refuses a session id that is not a plain name and a retention value Claude refuses', async () => {
    const { configDir, sharedDir, storeRoot } = dirs();
    expect(() => launchSettingsPath(configDir, '../escape')).toThrow();
    expect(launchSettingsArgs(configDir, '../escape')).toEqual([]);
    await expect(
      writeClaudeLaunchSettings(configDir, {
        sessionId: SESSION,
        launchDir: realpathSync(initRepo()),
        sharedDir,
        storeRoot,
        retentionDays: 0,
      }),
    ).rejects.toThrow(/cleanupPeriodDays/);
    expect(existsSync(launchSettingsPath(configDir, SESSION))).toBe(false);
  });

  it('writes no file when the repository path is too long for a key Puddle can compute', async () => {
    const { root, configDir, sharedDir, storeRoot } = dirs();
    let deep = join(root, 'long');
    while (claudeProjectKey(deep) !== null) deep = join(deep, 'segment-of-a-long-path');
    mkdirSync(deep, { recursive: true });
    await expect(
      writeClaudeLaunchSettings(configDir, {
        sessionId: SESSION,
        launchDir: deep,
        sharedDir,
        storeRoot,
        retentionDays: 30,
      }),
    ).rejects.toThrow(/too long/);
    expect(existsSync(launchSettingsPath(configDir, SESSION))).toBe(false);
  });

  it('names the real cause when a repository has no main working tree to key on', async () => {
    const { root, configDir, sharedDir, storeRoot } = dirs();
    const bare = join(root, 'repo.git');
    sh(root, 'clone', '--bare', realpathSync(initRepo()), bare);
    const worktree = join(root, 'feature');
    sh(bare, 'worktree', 'add', '-b', 'feature', worktree);
    const launch = { sessionId: SESSION, sharedDir, storeRoot, retentionDays: 30 };
    const bareError = writeClaudeLaunchSettings(configDir, { ...launch, launchDir: bare });
    await expect(bareError).rejects.toThrow(/bare repository/);
    await expect(bareError).rejects.not.toThrow(/too long/);
    const linked = writeClaudeLaunchSettings(configDir, { ...launch, launchDir: worktree });
    await expect(linked).rejects.toThrow(/main working tree/);
    await expect(linked).rejects.not.toThrow(/too long/);
    expect(existsSync(launchSettingsPath(configDir, SESSION))).toBe(false);
  });

  it('keeps the earlier file when git fails for a reason other than "not a repository"', async () => {
    const { configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const launch = { sessionId: SESSION, launchDir: repo, sharedDir, storeRoot, retentionDays: 30 };
    await writeClaudeLaunchSettings(configDir, launch);
    const before = readFileSync(launchSettingsPath(configDir, SESSION), 'utf8');
    const path = process.env.PATH;
    process.env.PATH = temp('puddle-cc-nogit-');
    try {
      await expect(writeClaudeLaunchSettings(configDir, launch)).rejects.toThrow(/git/);
    } finally {
      process.env.PATH = path;
    }
    expect(readFileSync(launchSettingsPath(configDir, SESSION), 'utf8')).toBe(before);
  });

  it('collects files of sessions that no longer launch on the account, sparing fresh ones', async () => {
    const { configDir, sharedDir, storeRoot } = dirs();
    const repo = realpathSync(initRepo());
    const live = SESSION;
    const gone = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
    const fresh = '9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a';
    for (const sessionId of [live, gone, fresh]) {
      await writeClaudeLaunchSettings(configDir, {
        sessionId,
        launchDir: repo,
        sharedDir,
        storeRoot,
        retentionDays: 30,
      });
    }
    const folder = join(configDir, 'puddle-launch');
    // A temporary file a crashed write left behind, and something not Puddle's.
    writeFileSync(join(folder, `.${gone}.0123456789ab`), '{}');
    writeFileSync(join(folder, 'notes.txt'), 'kept');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    for (const name of [`${live}.json`, `${gone}.json`, `.${gone}.0123456789ab`, 'notes.txt']) {
      utimesSync(join(folder, name), old, old);
    }
    const removed = collectLaunchSettings(configDir, (sessionId) => sessionId === live);
    expect(removed).toBe(2);
    expect(readdirSync(folder).sort()).toEqual(
      [`${fresh}.json`, `${live}.json`, 'notes.txt'].sort(),
    );
    expect(collectLaunchSettings(dirs().configDir, () => false)).toBe(0);
  });

  it('refuses to collect through a symlinked launch folder', () => {
    const { root, configDir } = dirs();
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, `${SESSION}.json`), '{}');
    utimesSync(join(outside, `${SESSION}.json`), new Date(0), new Date(0));
    symlinkSync(outside, join(configDir, 'puddle-launch'));
    expect(() => collectLaunchSettings(configDir, () => false)).toThrow(/symlink/);
    expect(existsSync(join(outside, `${SESSION}.json`))).toBe(true);
  });

  it('accepts only an absolute directory for autoMemoryDirectory', () => {
    expect(claudeSettingProblem('autoMemoryDirectory', '/home/a/memory')).toBeNull();
    expect(claudeSettingProblem('autoMemoryDirectory', 'memory')).toEqual(expect.any(String));
    expect(claudeSettingProblem('autoMemoryDirectory', 3)).toEqual(expect.any(String));
    expect(claudeSettingProblem('autoMemoryDirectory', '')).toEqual(expect.any(String));
    expect(claudeSettingProblem('autoMemoryDirectory', '/a\0b')).toEqual(expect.any(String));
  });
});

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  claudeProjectKey,
  claudeStoreKey,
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
    expect(key).toBe(claudeProjectKey(main));
    expect(await claudeStoreKey(main)).toBe(key);
  });

  it('uses the repository root for a subdirectory and the real path through a link', async () => {
    const main = realpathSync(initRepo());
    mkdirSync(join(main, 'src', 'deep'), { recursive: true });
    expect(await claudeStoreKey(join(main, 'src', 'deep'))).toBe(claudeProjectKey(main));
    const link = join(temp('puddle-cc-link-'), 'repo');
    symlinkSync(main, link);
    expect(await claudeStoreKey(link)).toBe(claudeProjectKey(main));
  });

  it('uses the real directory itself outside a repository', async () => {
    const plain = temp('puddle-cc-plain-');
    expect(await claudeStoreKey(plain)).toBe(claudeProjectKey(plain));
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
    ).rejects.toThrow(/memory/);
    expect(existsSync(launchSettingsPath(configDir, SESSION))).toBe(false);
  });

  it('accepts only an absolute directory for autoMemoryDirectory', () => {
    expect(claudeSettingProblem('autoMemoryDirectory', '/home/a/memory')).toBeNull();
    expect(claudeSettingProblem('autoMemoryDirectory', 'memory')).toEqual(expect.any(String));
    expect(claudeSettingProblem('autoMemoryDirectory', 3)).toEqual(expect.any(String));
    expect(claudeSettingProblem('autoMemoryDirectory', '')).toEqual(expect.any(String));
    expect(claudeSettingProblem('autoMemoryDirectory', '/a\0b')).toEqual(expect.any(String));
  });
});

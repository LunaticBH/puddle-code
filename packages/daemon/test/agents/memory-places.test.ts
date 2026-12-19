import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertPuddleOwnedConfigDir } from '../../src/agents/accounts/owned-dir.js';
import { realMemoryFolder } from '../../src/agents/memory-places.js';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';
import { makeDirLink, plantMemory, treeSnapshot } from '../helpers/project-memory.js';

/**
 * The memory folder guard (memory and history M18a). A place is listed only
 * when every level below the profiles folder is a real folder, with no link
 * (a junction on Windows) on the way, and its real path lies under the real
 * profiles folder. The guard creates nothing.
 */
const dirs = temporaryDirs();
afterEach(() => dirs.removeAll());

function home() {
  const root = realpathSync(dirs.make('puddle-memory-guard-'));
  const profiles = join(root, 'profiles');
  mkdirSync(profiles);
  return { root, profiles };
}

async function unchanged(root: string, check: () => Promise<unknown>): Promise<unknown> {
  const before = treeSnapshot(root);
  const answer = await check();
  expect(treeSnapshot(root)).toEqual(before);
  return answer;
}

describe('realMemoryFolder', () => {
  it('answers ok with the real path for a real folder under the profiles folder', async () => {
    const { root, profiles } = home();
    const dir = join(profiles, 'p1', 'shared', 'claude-code', 'memory', 'k');
    plantMemory(dir, { 'MEMORY.md': 'x' });
    expect(await unchanged(root, () => realMemoryFolder(profiles, dir))).toEqual({
      state: 'ok',
      real: realpathSync(dir),
    });
  });

  it('answers missing for an absent leaf and an absent middle level, creating nothing', async () => {
    const { root, profiles } = home();
    mkdirSync(join(profiles, 'p1', 'shared'), { recursive: true });
    for (const dir of [
      join(profiles, 'p1', 'shared', 'memory'),
      join(profiles, 'p1', 'absent', 'deeper', 'memory'),
    ])
      expect(await unchanged(root, () => realMemoryFolder(profiles, dir))).toEqual({
        state: 'missing',
      });
  });

  it('refuses a link at the leaf and at a middle level', async () => {
    const { root, profiles } = home();
    const real = join(profiles, 'p1', 'real');
    plantMemory(real, { 'MEMORY.md': 'x' });
    makeDirLink(real, join(profiles, 'p1', 'leaf'));
    makeDirLink(join(profiles, 'p1'), join(profiles, 'middle'));
    for (const dir of [join(profiles, 'p1', 'leaf'), join(profiles, 'middle', 'real')])
      expect(await unchanged(root, () => realMemoryFolder(profiles, dir))).toEqual({
        state: 'refused',
      });
  });

  it('refuses a file in place of a folder', async () => {
    const { root, profiles } = home();
    mkdirSync(join(profiles, 'p1'));
    writeFileSync(join(profiles, 'p1', 'shared'), 'not a folder');
    for (const dir of [join(profiles, 'p1', 'shared'), join(profiles, 'p1', 'shared', 'memory')])
      expect(await unchanged(root, () => realMemoryFolder(profiles, dir))).toEqual({
        state: 'refused',
      });
  });

  it('refuses a path outside the profiles folder, and the profiles folder itself', async () => {
    const { root, profiles } = home();
    const outside = join(root, 'elsewhere', 'memory');
    plantMemory(outside, { 'MEMORY.md': 'x' });
    for (const dir of [outside, profiles, join(profiles, '..', 'elsewhere', 'memory')])
      expect(await unchanged(root, () => realMemoryFolder(profiles, dir))).toEqual({
        state: 'refused',
      });
  });

  it('refuses a folder under the profiles folder that links to a folder elsewhere', async () => {
    const { root, profiles } = home();
    const outside = join(root, 'elsewhere');
    plantMemory(outside, { 'MEMORY.md': 'x' });
    mkdirSync(join(profiles, 'p1'));
    makeDirLink(outside, join(profiles, 'p1', 'memory'));
    expect(
      await unchanged(root, () => realMemoryFolder(profiles, join(profiles, 'p1', 'memory'))),
    ).toEqual({ state: 'refused' });
  });

  it('answers ok when the profiles folder itself is reached through a link', async () => {
    const { root } = home();
    const realProfiles = join(root, 'moved', 'profiles');
    const dir = join(realProfiles, 'p1', 'memory');
    plantMemory(dir, { 'MEMORY.md': 'x' });
    const linked = join(root, 'linked-profiles');
    makeDirLink(realProfiles, linked);
    expect(
      await unchanged(root, () => realMemoryFolder(linked, join(linked, 'p1', 'memory'))),
    ).toEqual({ state: 'ok', real: realpathSync(dir) });
  });

  it('refuses an account folder that assertPuddleOwnedConfigDir refuses', async () => {
    const { root, profiles } = home();
    const foreign = join(root, 'dot-claude');
    plantMemory(join(foreign, 'projects', 'k', 'memory'), { 'MEMORY.md': 'x' });
    mkdirSync(join(profiles, 'p1', 'accounts', 'claude-code'), { recursive: true });
    const config = join(profiles, 'p1', 'accounts', 'claude-code', 'work');
    makeDirLink(foreign, config);
    expect(() => assertPuddleOwnedConfigDir({ profilesDir: profiles }, config)).toThrow();
    for (const dir of [config, join(config, 'projects', 'k', 'memory')])
      expect(await unchanged(root, () => realMemoryFolder(profiles, dir))).toEqual({
        state: 'refused',
      });
  });

  it('throws an error other than a missing level', async () => {
    const { profiles } = home();
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    await expect(
      realMemoryFolder(profiles, join(profiles, 'p1', 'memory'), process.platform, {
        lstat: () => Promise.reject(denied),
        realpath: () => Promise.reject(denied),
      } as never),
    ).rejects.toBe(denied);
  });
});

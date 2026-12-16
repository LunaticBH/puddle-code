/**
 * Removing a deleted profile's folder (memory and history X3, F7, F11, F14).
 * The folder is first moved under a private name in the profiles folder, in
 * one rename that either works or changes nothing. The rows go next, and the
 * moved folder is then removed asynchronously with bounded retries. A removal
 * that leaves files behind says so, and the next deletion removes them. A
 * leftover never looks like a profile. Every folder here is synthetic, under a
 * temporary directory.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEFTOVER_NAME,
  detachProfileFolder,
  nodeFolderOps,
  removeProfileLeftovers,
  restoreProfileFolder,
  restoreStrandedFolders,
  type FolderOps,
} from '../../src/http/profile-folder.js';

const PROFILE = 'a1b2c3d4e5';
const OTHER = 'b1b2c3d4e5';
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    // A test may have taken write permission from a folder: give it back first.
    if (process.platform !== 'win32') restoreModes(root);
    rmSync(root, { recursive: true, force: true });
  }
});

function restoreModes(dir: string): void {
  try {
    chmodSync(dir, 0o700);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) restoreModes(join(dir, entry.name));
    }
  } catch {
    // Already gone.
  }
}

function profilesDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'puddle-profile-folder-'));
  roots.push(root);
  const dir = join(root, 'profiles');
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

function profileWith(dir: string, id: string, files = 3): string {
  const folder = join(dir, id);
  mkdirSync(join(folder, 'history', 'claude-app', 'conversations'), { recursive: true });
  for (let n = 0; n < files; n++) {
    writeFileSync(join(folder, 'history', 'claude-app', 'conversations', `${n}.md`), 'chat');
  }
  return folder;
}

const noWait = { sleep: async () => {} };
const busy = (code = 'EBUSY') => Object.assign(new Error(`${code}: held`), { code });
/** Folder steps on a full disk: making a folder fails, renames still work. */
const fullDisk = {
  ...nodeFolderOps,
  mkdir: async () => {
    throw busy('ENOSPC');
  },
} as FolderOps;
const moved = (detached: Awaited<ReturnType<typeof detachProfileFolder>>) => {
  if (typeof detached === 'string' || 'refused' in detached) throw new Error('not moved');
  return detached;
};

describe('moving a profile folder aside', () => {
  it('moves it under a private name that is never a profile id', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    const detached = await detachProfileFolder(dir, PROFILE);
    if (typeof detached === 'string' || 'refused' in detached) throw new Error('not moved');
    expect(existsSync(join(dir, PROFILE))).toBe(false);
    const [leftover] = readdirSync(dir);
    expect(leftover).toMatch(LEFTOVER_NAME);
    expect(leftover).not.toMatch(/^[0-9a-f]{10}$/);
    // A sibling named after the profile, holding the folder's own contents.
    expect(leftover!.endsWith(`-${PROFILE}`)).toBe(true);
    expect(readdirSync(join(dir, leftover!))).toEqual(['history']);
    // Put back when a refusal comes after the move.
    expect(await restoreProfileFolder(detached)).toBe(true);
    expect(readdirSync(dir)).toEqual([PROFILE]);
  });

  it('is missing, with nothing made, when the profile has no folder', async () => {
    const dir = profilesDir();
    expect(await detachProfileFolder(dir, PROFILE)).toBe('missing');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('makes no new folder, so a full disk does not stop it', async () => {
    const dir = profilesDir();
    expect(await detachProfileFolder(dir, PROFILE, { ops: fullDisk })).toBe('missing');
    profileWith(dir, PROFILE);
    const detached = moved(await detachProfileFolder(dir, PROFILE, { ops: fullDisk }));
    expect(existsSync(join(dir, PROFILE))).toBe(false);
    expect(readdirSync(detached.leftover)).toEqual(['history']);
  });

  it('refuses with nothing changed when a Windows rename stays busy past its retries', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    const waits: number[] = [];
    const ops: FolderOps = {
      ...nodeFolderOps,
      rename: async () => {
        throw busy('EPERM');
      },
      sleep: async (ms) => void waits.push(ms),
    };
    expect(await detachProfileFolder(dir, PROFILE, { ops, platform: 'win32' })).toEqual({
      refused: 'EPERM',
    });
    expect(waits).toEqual([100, 200, 400, 800]);
    expect(readdirSync(dir)).toEqual([PROFILE]);
    expect(readdirSync(join(dir, PROFILE))).toEqual(['history']);
  });

  it('moves on a Windows rename that frees up within the retries', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    let refusals = 2;
    const ops: FolderOps = {
      ...nodeFolderOps,
      ...noWait,
      rename: async (from, to) => {
        if (refusals-- > 0) throw busy();
        await nodeFolderOps.rename(from, to);
      },
    };
    const detached = await detachProfileFolder(dir, PROFILE, { ops, platform: 'win32' });
    expect(typeof detached === 'object' && 'leftover' in detached).toBe(true);
    expect(existsSync(join(dir, PROFILE))).toBe(false);
  });
});

describe('removing what was moved aside', () => {
  it('removes the moved folder and says nothing is left', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE, 50);
    const detached = await detachProfileFolder(dir, PROFILE);
    if (typeof detached === 'string' || 'refused' in detached) throw new Error('not moved');
    expect(await removeProfileLeftovers(dir, detached, () => false)).toEqual({ filesLeft: false });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('reports files left after a busy removal, and the next deletion clears them', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    profileWith(dir, OTHER);
    const first = await detachProfileFolder(dir, PROFILE);
    if (typeof first === 'string' || 'refused' in first) throw new Error('not moved');
    const held: FolderOps = {
      ...nodeFolderOps,
      remove: async () => {
        throw busy();
      },
    };
    expect(await removeProfileLeftovers(dir, first, () => false, { ops: held })).toEqual({
      filesLeft: true,
    });
    const leftover = readdirSync(dir).filter((name) => LEFTOVER_NAME.test(name));
    expect(leftover).toHaveLength(1);
    // The next deletion, of another profile, removes its own folder and the leftover.
    const second = await detachProfileFolder(dir, OTHER);
    if (typeof second === 'string' || 'refused' in second) throw new Error('not moved');
    expect(await removeProfileLeftovers(dir, second, () => false)).toEqual({ filesLeft: false });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('sweeps leftovers when the deleted profile had no folder', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    const first = await detachProfileFolder(dir, PROFILE);
    if (typeof first === 'string' || 'refused' in first) throw new Error('not moved');
    const held: FolderOps = { ...nodeFolderOps, remove: async () => Promise.reject(busy()) };
    await removeProfileLeftovers(dir, first, () => false, { ops: held });
    expect(await removeProfileLeftovers(dir, null, () => false)).toEqual({ filesLeft: false });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('never sweeps a leftover that holds a profile whose row still exists', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    moved(await detachProfileFolder(dir, PROFILE));
    // A refusal after the move whose putting back failed: the profile still has its row.
    expect(await removeProfileLeftovers(dir, null, (id) => id === PROFILE)).toEqual({
      filesLeft: false,
    });
    const [leftover] = readdirSync(dir);
    expect(leftover).toMatch(LEFTOVER_NAME);
    expect(readdirSync(join(dir, leftover!))).toEqual(['history']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    // POSIX only: Windows has no folder write permission to take away, and root ignores it.
    'reports files left for an entry it has no permission to remove, never throwing',
    async () => {
      const dir = profilesDir();
      profileWith(dir, PROFILE);
      const detached = await detachProfileFolder(dir, PROFILE);
      if (typeof detached === 'string' || 'refused' in detached) throw new Error('not moved');
      chmodSync(join(detached.leftover, 'history', 'claude-app', 'conversations'), 0o500);
      expect(await removeProfileLeftovers(dir, detached, () => false)).toEqual({
        filesLeft: true,
      });
      expect(readdirSync(dir).filter((name) => LEFTOVER_NAME.test(name))).toHaveLength(1);
    },
  );
});

describe('putting back a folder a refused deletion left aside (X3 review)', () => {
  it('puts back the folder of a profile whose row exists, once nothing stands in its place', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    profileWith(dir, OTHER);
    moved(await detachProfileFolder(dir, PROFILE));
    moved(await detachProfileFolder(dir, OTHER));
    // OTHER's place is taken again: its leftover stays, and is reported.
    mkdirSync(join(dir, OTHER));
    const left = await restoreStrandedFolders(dir, (id) => id === PROFILE || id === OTHER);
    expect(left).toEqual([OTHER]);
    expect(readdirSync(join(dir, PROFILE))).toEqual(['history']);
    expect(readdirSync(dir).filter((name) => LEFTOVER_NAME.test(name))).toHaveLength(1);
  });

  it('leaves the leftover of a deleted profile for the sweep', async () => {
    const dir = profilesDir();
    profileWith(dir, PROFILE);
    moved(await detachProfileFolder(dir, PROFILE));
    expect(await restoreStrandedFolders(dir, () => false)).toEqual([]);
    expect(existsSync(join(dir, PROFILE))).toBe(false);
    expect(readdirSync(dir).filter((name) => LEFTOVER_NAME.test(name))).toHaveLength(1);
  });
});

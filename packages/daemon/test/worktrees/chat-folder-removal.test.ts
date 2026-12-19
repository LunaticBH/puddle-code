/**
 * The bounded removal of a chat folder that was never registered (memory and
 * history M16a). It reuses X3's walk, refuses any path that is not directly
 * under its root, touches nothing that is not the folder its maker made, and
 * ends within one file call of its deadline. Every folder here is synthetic,
 * under a temporary directory.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TreeFs } from '../../src/http/tree-removal.js';
import {
  CHAT_FOLDER_REMOVAL_MS,
  removeFolderBounded,
} from '../../src/worktrees/chat-folder-removal.js';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';

const dirs = temporaryDirs();
afterEach(() => {
  vi.useRealTimers();
  dirs.removeAll();
});

/** A root holding one folder and one file beside it. */
function layout(): { root: string; folder: string; beside: string } {
  const root = dirs.make('puddle-chat-removal-');
  const folder = join(root, 'chat');
  mkdirSync(folder);
  const beside = join(root, 'beside.txt');
  writeFileSync(beside, 'keep');
  return { root, folder, beside };
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/** A file system that records every call and makes none. */
function recordingFs(calls: string[]): TreeFs {
  const record = (name: string) => async () => {
    calls.push(name);
    throw errno('EIO');
  };
  return {
    chmod: record('chmod'),
    lstat: record('lstat'),
    opendir: record('opendir'),
    rmdir: record('rmdir'),
    unlink: record('unlink'),
  } as unknown as TreeFs;
}

/** The real file system with `unlink` waiting `ms` on a timer before it runs. */
function slowFs(ms: number): TreeFs {
  return {
    ...fsp,
    unlink: async (path: Parameters<typeof fsp.unlink>[0]) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return fsp.unlink(path);
    },
  } as TreeFs;
}

/**
 * Fake timers for `setTimeout` only, so real file calls still complete: the
 * clock moves in small steps with a real I/O turn between them until `pending`
 * settles.
 */
function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}
async function settle<T>(pending: Promise<T>, beforeStep?: (elapsed: number) => void): Promise<T> {
  let done = false;
  void pending.finally(() => {
    done = true;
  });
  for (let elapsed = 0; !done && elapsed < 10_000; elapsed += 10) {
    beforeStep?.(elapsed);
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(10);
  }
  return pending;
}

/** The real file system with `unlink` always refused as busy. */
const busyFs = { ...fsp, unlink: async () => Promise.reject(errno('EBUSY')) } as TreeFs;

describe('removeFolderBounded', () => {
  it('has a ten second default bound', () => {
    expect(CHAT_FOLDER_REMOVAL_MS).toBe(10_000);
  });

  it('refuses a path that is not directly under its root before any file call', async () => {
    const { root, folder } = layout();
    const calls: string[] = [];
    const fs = recordingFs(calls);
    const outside = relative(process.cwd(), join(root, '..', 'elsewhere'));
    for (const path of [root, join(folder, 'deeper'), join(root, '..', 'sibling'), outside]) {
      await expect(removeFolderBounded(path, { root, fs }), path).rejects.toThrow(
        'removeFolderBounded refused a path that is not directly under its root',
      );
    }
    expect(calls).toEqual([]);
    expect(existsSync(folder)).toBe(true);
  });

  it('answers removed for a missing folder', async () => {
    const { root } = layout();
    expect(await removeFolderBounded(join(root, 'never'), { root })).toEqual({ removed: true });
  });

  it('removes a folder of 2,000 files in 20 folders and leaves the file beside it', async () => {
    const { root, folder, beside } = layout();
    for (let d = 0; d < 20; d++) {
      const sub = join(folder, `part-${d}`);
      mkdirSync(sub);
      for (let n = 0; n < 100; n++) writeFileSync(join(sub, `${n}.md`), 'x');
    }
    expect(await removeFolderBounded(folder, { root })).toEqual({ removed: true });
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(beside)).toBe(true);
  });

  it('answers not_a_folder for a link or junction and keeps its target', async () => {
    const { root } = layout();
    const target = dirs.make('puddle-chat-removal-target-');
    writeFileSync(join(target, 'kept.md'), 'kept');
    const link = join(root, 'linked');
    // A junction on Windows needs no privilege. POSIX takes a directory link.
    symlinkSync(target, link, 'junction');
    expect(await removeFolderBounded(link, { root })).toEqual({
      removed: false,
      cause: 'not_a_folder',
    });
    expect(readdirSync(target)).toEqual(['kept.md']);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  it('answers not_a_folder for a file', async () => {
    const { root, beside } = layout();
    expect(await removeFolderBounded(beside, { root })).toEqual({
      removed: false,
      cause: 'not_a_folder',
    });
    expect(existsSync(beside)).toBe(true);
  });

  it('answers busy when a file stays busy after the retries', async () => {
    const { root, folder } = layout();
    writeFileSync(join(folder, 'held.md'), 'x');
    const result = await removeFolderBounded(folder, {
      root,
      fs: busyFs,
      sleep: async () => undefined,
    });
    expect(result).toEqual({ removed: false, cause: 'busy' });
    expect(existsSync(join(folder, 'held.md'))).toBe(true);
  });

  it('answers deadline over a slow file system and leaves no timer', async () => {
    fakeClock();
    const { root, folder } = layout();
    for (let n = 0; n < 40; n++) writeFileSync(join(folder, `${n}.md`), 'x');
    const pending = removeFolderBounded(folder, { root, fs: slowFs(100), deadlineMs: 50 });
    expect(await settle(pending)).toEqual({ removed: false, cause: 'deadline' });
    expect(vi.getTimerCount()).toBe(0);
    expect(existsSync(folder)).toBe(true);
  });

  it("answers stopped when the caller's signal fires mid-walk and leaves no timer", async () => {
    fakeClock();
    const { root, folder } = layout();
    for (let n = 0; n < 40; n++) writeFileSync(join(folder, `${n}.md`), 'x');
    const stop = new AbortController();
    const pending = removeFolderBounded(folder, { root, fs: slowFs(100), signal: stop.signal });
    const result = await settle(pending, (elapsed) => {
      if (elapsed === 150) stop.abort(new Error('stop'));
    });
    expect(result).toEqual({ removed: false, cause: 'stopped' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends a retry's pauses at the deadline, never about 1.5 s later", async () => {
    const { root, folder } = layout();
    writeFileSync(join(folder, 'held.md'), 'x');
    const started = Date.now();
    const result = await removeFolderBounded(folder, { root, fs: busyFs, deadlineMs: 50 });
    expect(result).toEqual({ removed: false, cause: 'deadline' });
    expect(Date.now() - started).toBeLessThan(300);
  });

  it('removes the folder its maker saw and leaves one made again in its place', async () => {
    const { root, folder } = layout();
    writeFileSync(join(folder, 'a.md'), 'x');
    const seen = lstatSync(folder, { bigint: true });
    const identity = { dev: seen.dev, ino: seen.ino, birthtimeNs: seen.birthtimeNs };
    expect(await removeFolderBounded(folder, { root, identity })).toEqual({ removed: true });

    const again = join(root, 'again');
    mkdirSync(again);
    const old = lstatSync(again, { bigint: true });
    const oldIdentity = { dev: old.dev, ino: old.ino, birthtimeNs: old.birthtimeNs };
    if (old.birthtimeNs === 0n) {
      // No birth time on this file system: an inode number can be reused at
      // once, so the remade folder cannot be told apart. Recorded, skipped.
      console.info('birthtimeNs is 0 here: the remade-folder case is skipped');
      return;
    }
    rmSync(again, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    mkdirSync(again);
    writeFileSync(join(again, 'mine.txt'), 'mine');
    expect(await removeFolderBounded(again, { root, identity: oldIdentity })).toEqual({
      removed: false,
      cause: 'not_a_folder',
    });
    expect(readdirSync(again)).toEqual(['mine.txt']);
  });

  it('compares only dev and ino when its maker saw no birth time', async () => {
    const { root, folder, beside } = layout();
    writeFileSync(join(folder, 'a.md'), 'x');
    const stat = lstatSync(folder, { bigint: true });
    const identity = { dev: stat.dev, ino: stat.ino, birthtimeNs: 0n };
    // libuv's change-time fallback: the birth time moved as entries were made.
    const lstat = async (path: string, options?: { bigint?: boolean }) => {
      const real = await fsp.lstat(path, options as { bigint: true });
      if (path !== folder || options?.bigint !== true) return real;
      return Object.assign(Object.create(Object.getPrototypeOf(real) as object) as object, real, {
        birthtimeNs: 900_000n,
      });
    };
    const fs = { ...fsp, lstat } as unknown as TreeFs;
    expect(await removeFolderBounded(folder, { root, identity, fs })).toEqual({ removed: true });
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(beside)).toBe(true);
  });

  it('still leaves a folder of another dev or ino when its maker saw no birth time', async () => {
    const { root, folder } = layout();
    writeFileSync(join(folder, 'mine.txt'), 'mine');
    const stat = lstatSync(folder, { bigint: true });
    for (const identity of [
      { dev: stat.dev, ino: stat.ino + 1n, birthtimeNs: 0n },
      { dev: stat.dev + 1n, ino: stat.ino, birthtimeNs: 0n },
    ]) {
      expect(await removeFolderBounded(folder, { root, identity })).toEqual({
        removed: false,
        cause: 'not_a_folder',
      });
    }
    expect(readdirSync(folder)).toEqual(['mine.txt']);
  });

  it.runIf(process.platform === 'win32')(
    'settles a file this process holds open as removed or busy, never a throw',
    async () => {
      const { root, folder } = layout();
      const file = join(folder, 'open.md');
      writeFileSync(file, 'x');
      const handle = await fsp.open(file, 'r');
      try {
        const started = Date.now();
        const result = await removeFolderBounded(folder, { root });
        console.info(`a file Node holds open: ${JSON.stringify(result)}`);
        expect([{ removed: true }, { removed: false, cause: 'busy' }]).toContainEqual(result);
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        await handle.close();
      }
    },
  );
});

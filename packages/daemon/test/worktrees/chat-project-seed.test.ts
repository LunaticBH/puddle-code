import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The chat project seed writer (roadmap chat-mode C31). An intermediate folder
 * that already exists must be a real folder, never a link: the seed is written
 * inside the new folder only. Puddle creates every folder itself, so the test
 * swaps `artifacts/` for a link right after Puddle writes its index, the one
 * moment another process could do the same.
 */
const swap = vi.hoisted(() => ({ target: null as string | null }));
/**
 * Set, it makes a bigint `lstat` of this folder report a birth time that moves
 * on each look, as libuv's change-time fallback does on Linux without `statx`.
 */
const moving = vi.hoisted(() => ({ folder: null as string | null, looks: 0n }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { join: joinPath } = await import('node:path');
  const fs = await import('node:fs');
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const stat = await actual.lstat(...args);
      const bigint = (args[1] as { bigint?: boolean } | undefined)?.bigint === true;
      if (moving.folder === null || String(args[0]) !== moving.folder || !bigint) return stat;
      moving.looks += 1n;
      return Object.assign(Object.create(Object.getPrototypeOf(stat) as object) as object, stat, {
        birthtimeNs: 1_000_000n * moving.looks,
      });
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      await actual.writeFile(...args);
      const path = String(args[0]);
      if (swap.target !== null && path.endsWith(joinPath('artifacts', 'INDEX.md'))) {
        const artifacts = joinPath(path, '..');
        fs.renameSync(artifacts, `${artifacts}-moved`);
        fs.symlinkSync(swap.target, artifacts, 'dir');
      }
    },
  };
});

const { chatSeedFiles, createChatFolder } = await import('../../src/worktrees/chat-project.js');

let base: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-chat-seed-')));
  swap.target = null;
});

afterEach(() => {
  swap.target = null;
  moving.folder = null;
  rmSync(base, { recursive: true, force: true });
});

describe('createChatFolder seed', () => {
  it('never follows a link where an intermediate folder should be', async () => {
    const outside = join(base, 'outside');
    const parent = join(base, 'chats');
    mkdirSync(outside);
    mkdirSync(parent);
    swap.target = outside;
    const target = join(parent, 'linked');
    const seed = chatSeedFiles([
      { chatProjectSeed: () => [{ path: 'artifacts/escape.md', content: 'x' }] },
    ]);
    await expect(createChatFolder(target, 'Linked', seed)).rejects.toThrow(
      'chat project seed folder is not a folder',
    );
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(target)).toBe(false);
    // The new folder, with the test's moved-aside copy inside it, is gone.
    expect(readdirSync(parent)).toEqual([]);
  });

  it('still writes a seed under a folder Puddle created itself', async () => {
    const target = join(base, 'plain');
    const seed = chatSeedFiles([
      { chatProjectSeed: () => [{ path: 'artifacts/notes.md', content: 'x' }] },
    ]);
    const folder = await createChatFolder(target, 'Plain', seed);
    expect(readdirSync(join(folder.path, 'artifacts')).sort()).toEqual(['INDEX.md', 'notes.md']);
  });
});

describe('createChatFolder identity', () => {
  it('keeps the birth time where the file system has a real one', async () => {
    const folder = await createChatFolder(join(base, 'kept'), 'Kept');
    const now = lstatSync(folder.path, { bigint: true });
    // Windows, macOS and Linux with statx keep a birth time that never moves.
    expect(folder.identity).toEqual({ dev: now.dev, ino: now.ino, birthtimeNs: now.birthtimeNs });
  });

  it('keeps no birth time when it moved while the folder was filled', async () => {
    const target = join(base, 'moving');
    moving.folder = target;
    const folder = await createChatFolder(target, 'Moving');
    const now = lstatSync(folder.path, { bigint: true });
    expect(folder.identity).toEqual({ dev: now.dev, ino: now.ino, birthtimeNs: 0n });
  });
});

describe('chatSeedFiles names', () => {
  it('accepts names that only look like Windows devices', () => {
    const paths = ['notes/nullable.md', 'console.md', 'com10.md', 'auxiliary/a.md', 'a.b.md'];
    const files = chatSeedFiles([
      { chatProjectSeed: () => paths.map((path) => ({ path, content: '' })) },
    ]);
    expect(files.map((file) => file.path)).toEqual(paths);
  });
});

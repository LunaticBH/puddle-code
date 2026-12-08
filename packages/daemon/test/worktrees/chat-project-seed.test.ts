import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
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

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { join: joinPath } = await import('node:path');
  const fs = await import('node:fs');
  return {
    ...actual,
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

describe('chatSeedFiles names', () => {
  it('accepts names that only look like Windows devices', () => {
    const paths = ['notes/nullable.md', 'console.md', 'com10.md', 'auxiliary/a.md', 'a.b.md'];
    const files = chatSeedFiles([
      { chatProjectSeed: () => paths.map((path) => ({ path, content: '' })) },
    ]);
    expect(files.map((file) => file.path)).toEqual(paths);
  });
});

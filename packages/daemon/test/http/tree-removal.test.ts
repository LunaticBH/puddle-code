/**
 * Removing a folder tree entry by entry off the daemon's thread (memory and
 * history X3). Links are removed, never followed. Every folder here is
 * synthetic, under a temporary directory.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Dir, OpenDirOptions } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { PARALLEL, removeTree, type TreeFs } from '../../src/http/tree-removal.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'puddle-tree-removal-'));
  roots.push(root);
  return root;
}

it('removes a nested tree of more files than it removes at once', async () => {
  const root = scratch();
  const tree = join(root, 'tree');
  for (let d = 0; d < 3; d++) {
    const sub = join(tree, `a-${d}`, 'b', 'c');
    mkdirSync(sub, { recursive: true });
    for (let n = 0; n < PARALLEL * 3; n++) writeFileSync(join(sub, `${n}.md`), 'x');
    writeFileSync(join(tree, `a-${d}`, 'top.md'), 'x');
  }
  await removeTree(tree);
  expect(existsSync(tree)).toBe(false);
});

it('removes a link to a folder outside, never what it points at', async () => {
  const root = scratch();
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'kept.md'), 'kept');
  const tree = join(root, 'tree');
  mkdirSync(tree);
  // A junction on Windows needs no privilege. POSIX takes a directory link.
  symlinkSync(outside, join(tree, 'link'), 'junction');
  await removeTree(tree);
  expect(existsSync(tree)).toBe(false);
  expect(readFileSync(join(outside, 'kept.md'), 'utf8')).toBe('kept');
});

it('takes a missing path as removed and removes a single file', async () => {
  const root = scratch();
  await removeTree(join(root, 'none'));
  const file = join(root, 'file.md');
  writeFileSync(file, 'x');
  await removeTree(file);
  expect(existsSync(file)).toBe(false);
});

it('starts no entry once its signal has fired, and says why', async () => {
  const root = scratch();
  const tree = join(root, 'tree');
  mkdirSync(join(tree, 'a'), { recursive: true });
  writeFileSync(join(tree, 'a', 'kept.md'), 'x');
  const stop = new AbortController();
  stop.abort(new Error('shutting down'));
  await expect(removeTree(tree, { signal: stop.signal })).rejects.toThrow('shutting down');
  expect(readFileSync(join(tree, 'a', 'kept.md'), 'utf8')).toBe('x');
});

it('reads a folder again when its listing skipped an entry during the removal', async () => {
  // Some file systems (macOS HFS+, APFS and SMB among them) may skip entries
  // while a directory changes under its reader. The first listing of `skipped`
  // here leaves one file out, as such a reader would.
  const root = scratch();
  const tree = join(root, 'tree');
  const skipped = join(tree, 'skipped');
  mkdirSync(skipped, { recursive: true });
  for (let n = 0; n < 5; n++) writeFileSync(join(skipped, `${n}.md`), 'x');
  let listings = 0;
  const fs: TreeFs = {
    ...fsp,
    opendir: (async (path: string, options?: OpenDirOptions) => {
      const dir = await fsp.opendir(path, options);
      if (path !== skipped || listings++ > 0) return dir;
      return {
        close: () => dir.close(),
        async *[Symbol.asyncIterator]() {
          for await (const entry of dir) if (entry.name !== '3.md') yield entry;
        },
      } as unknown as Dir;
    }) as TreeFs['opendir'],
  };
  await removeTree(tree, { fs, sleep: async () => {} });
  expect(existsSync(tree)).toBe(false);
  expect(listings).toBe(2);
});

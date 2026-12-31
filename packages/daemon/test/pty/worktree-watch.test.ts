import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { WorktreeWatch } from '../../src/ws/worktree-watch.js';

it('coalesces a burst of changes and releases unobserved worktrees', async () => {
  const root = mkdtempSync(join(tmpdir(), 'puddle-watch-'));
  const signal = vi.fn();
  const watch = new WorktreeWatch((id) => (id === 'a' ? root : join(root, 'missing')), signal);
  try {
    expect(watch.set(['a', 'b', 'a'])).toEqual(['a']);
    writeFileSync(join(root, 'file'), 'first');
    writeFileSync(join(root, 'file'), 'second');
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith('a'), { timeout: 3000 });
    expect(watch.set([])).toEqual([]);
    expect(signal).toHaveBeenCalledTimes(1);
  } finally {
    watch.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

// A watched worktree must still be removable: on Windows an open directory
// handle could otherwise hold the folder and break worktree removal.
it('lets a watched worktree folder be removed and the name be reused', () => {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-watch-rm-'));
  const root = join(parent, 'tree');
  mkdirSync(join(root, '.git'), { recursive: true });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'file'), 'text');
  const watch = new WorktreeWatch(
    () => root,
    () => {},
  );
  try {
    expect(watch.set(['a'])).toEqual(['a']);
    rmSync(root, { recursive: true });
    expect(existsSync(root)).toBe(false);
    mkdirSync(root);
    expect(existsSync(root)).toBe(true);
    watch.set([]);
    rmSync(root, { recursive: true });
    expect(existsSync(root)).toBe(false);
  } finally {
    watch.dispose();
    rmSync(parent, { recursive: true, force: true });
  }
});

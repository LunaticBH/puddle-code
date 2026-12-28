import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

import { describe, expect, it } from 'vitest';
import {
  WORKTREE_LIST_STALE_MS,
  worktreeListKey,
  worktreeListPath,
} from '../../../src/features/workspace/sessions/worktree-list';

describe('the new-session dialogue’s worktree read (responsiveness L5)', () => {
  it('asks a local 28.58 host for the lean list', () => {
    expect(worktreeListPath(4, { major: 28, minor: 58 }, true)).toBe(
      '/api/repos/4/worktrees?view=list',
    );
  });

  it('asks an older host, an unknown one, or a remote one for the full list', () => {
    // An older host and the remote connector both refuse or ignore the view, and the full
    // reply carries the same list.
    expect(worktreeListPath(4, { major: 28, minor: 57 }, true)).toBe('/api/repos/4/worktrees');
    expect(worktreeListPath(4, undefined, true)).toBe('/api/repos/4/worktrees');
    expect(worktreeListPath(4, { major: 28, minor: 58 }, false)).toBe('/api/repos/4/worktrees');
  });

  it('keeps its answer ten seconds under the repository’s worktree prefix', () => {
    expect(WORKTREE_LIST_STALE_MS).toBe(10_000);
    // Under ['repo-worktrees', id], so a prune or branch delete marks it stale too.
    expect(worktreeListKey(4).slice(0, 2)).toEqual(['repo-worktrees', 4]);
    expect(worktreeListKey(4)).not.toEqual(['repo-worktrees', 4]);
  });
});

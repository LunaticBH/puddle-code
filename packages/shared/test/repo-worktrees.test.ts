import { describe, expect, it } from 'vitest';
import {
  PROTOCOL_VERSION,
  REPO_WORKTREE_LIST_FEATURE,
  repoWorktreeListResponseSchema,
  repoWorktreesQuerySchema,
  supportsApplicationFeature,
} from '../src/index.js';

describe('the lean worktree list (28.63)', () => {
  it('declares the feature floor at 28.63, which the current protocol supports', () => {
    // The current number itself is pinned once, in api.test.ts, and moves with each bump.
    expect(supportsApplicationFeature(PROTOCOL_VERSION, REPO_WORKTREE_LIST_FEATURE)).toBe(true);
    expect(REPO_WORKTREE_LIST_FEATURE).toEqual({ major: 28, minor: 63 });
    expect(supportsApplicationFeature({ major: 28, minor: 57 }, REPO_WORKTREE_LIST_FEATURE)).toBe(
      false,
    );
    expect(supportsApplicationFeature({ major: 28, minor: 63 }, REPO_WORKTREE_LIST_FEATURE)).toBe(
      true,
    );
  });

  it('accepts only the list view, or no view at all', () => {
    expect(repoWorktreesQuerySchema.parse({})).toEqual({});
    expect(repoWorktreesQuerySchema.parse({ view: 'list' })).toEqual({ view: 'list' });
    for (const query of [{ view: 'full' }, { view: '' }, { view: 'list', extra: '1' }])
      expect(repoWorktreesQuerySchema.safeParse(query).success).toBe(false);
  });

  it('reads the lean reply, and the full reply an older host sends in its place', () => {
    const lean = { worktrees: [{ path: '/repo', branch: 'main', is_primary: true }] };
    expect(repoWorktreeListResponseSchema.parse(lean)).toEqual(lean);
    const full = {
      worktrees: [
        { path: '/repo', branch: null, is_primary: true, dirty: true, local_only: false },
      ],
      orphan_branches: [{ name: 'old', local_only: true }],
    };
    expect(repoWorktreeListResponseSchema.parse(full)).toEqual({
      worktrees: [
        { path: '/repo', branch: null, is_primary: true, dirty: true, local_only: false },
      ],
    });
    expect(repoWorktreeListResponseSchema.safeParse({ worktrees: [{ path: '/r' }] }).success).toBe(
      false,
    );
  });
});

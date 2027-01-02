import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { RepoWorktreesResponse } from '@puddle/shared';
import {
  WORKTREE_LIST_STALE_MS,
  worktreeListPath,
} from '../../../src/features/workspace/sessions/worktree-list';
import { settleWorktreeChange, worktreeListKey } from '../../../src/lib/queries/queries';

import { forkPeer } from '../../../../shared/test/helpers/version';
describe('the new-session dialogue’s worktree read (responsiveness L5)', () => {
  it('asks a local fork 73 host for the lean list', () => {
    expect(worktreeListPath(4, forkPeer(73), true)).toBe('/api/repos/4/worktrees?view=list');
  });

  it('asks an older host, an unknown one, or a remote one for the full list', () => {
    // An older host and the remote connector both refuse or ignore the view, and the full
    // reply carries the same list.
    expect(worktreeListPath(4, forkPeer(67), true)).toBe('/api/repos/4/worktrees');
    expect(worktreeListPath(4, undefined, true)).toBe('/api/repos/4/worktrees');
    expect(worktreeListPath(4, forkPeer(73), false)).toBe('/api/repos/4/worktrees');
  });

  it('keeps its answer ten seconds under the repository’s worktree prefix', () => {
    expect(WORKTREE_LIST_STALE_MS).toBe(10_000);
    // Under ['repo-worktrees', id], so a prune or branch delete marks it stale too.
    expect(worktreeListKey(4).slice(0, 2)).toEqual(['repo-worktrees', 4]);
    expect(worktreeListKey(4)).not.toEqual(['repo-worktrees', 4]);
  });

  it('is marked stale by a prune or branch delete, so New agent never offers a removed directory', () => {
    const client = new QueryClient();
    const full = ['repo-worktrees', 4];
    client.setQueryData(full, { worktrees: [{ path: '/gone' }] });
    client.setQueryData(worktreeListKey(4), { worktrees: [{ path: '/gone' }] });
    client.setQueryData(worktreeListKey(5), { worktrees: [] });
    // The reply the prune route answers with: the full list as it is now.
    const reply = { worktrees: [] } as unknown as RepoWorktreesResponse;
    settleWorktreeChange(client, 4, reply);
    expect(client.getQueryData(full)).toEqual(reply);
    expect(client.getQueryState(worktreeListKey(4))?.isInvalidated).toBe(true);
    // The full list was just written, and another repository is untouched.
    expect(client.getQueryState(full)?.isInvalidated).toBe(false);
    expect(client.getQueryState(worktreeListKey(5))?.isInvalidated).toBe(false);
  });
});

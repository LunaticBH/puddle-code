import { expect, it } from 'vitest';
import type { RuntimeIdentity } from '@puddle/shared';
import type { RuntimeStore } from '../../../src/db/stores/runtimes.js';
import { matchesLaunchOwner } from '../../../src/sessions/runtime/launch-guard.js';

it('allows only the reviewed prepared owner after admission, and rejects stop or replacement', () => {
  const identity: RuntimeIdentity = {
    runtime_id: 'runtime',
    incarnation: 'incarnation',
    launch_id: 'launch',
    session_id: 'session',
    project_id: 'project',
    profile_id: 'profile',
    canonical_worktree_path: '/worktree',
  };
  let owner: ReturnType<RuntimeStore['ownerOf']> = null;
  let stopped = false;
  const runtimes = {
    ownerOf: () => owner,
    stopRequested: () => stopped,
  } as unknown as RuntimeStore;
  expect(matchesLaunchOwner(runtimes, 'session')).toBe(true);
  expect(matchesLaunchOwner(runtimes, 'session', identity)).toBe(false);
  owner = { ...identity, active_session_id: 'session', state: 'prepared' } as NonNullable<
    typeof owner
  >;
  expect(matchesLaunchOwner(runtimes, 'session')).toBe(false);
  expect(matchesLaunchOwner(runtimes, 'session', identity)).toBe(true);
  for (const key of ['runtime_id', 'incarnation', 'launch_id', 'session_id'] as const)
    expect(matchesLaunchOwner(runtimes, 'session', { ...identity, [key]: 'replacement' })).toBe(
      false,
    );
  stopped = true;
  expect(matchesLaunchOwner(runtimes, 'session', identity)).toBe(false);
  stopped = false;
  owner.state = 'running';
  expect(matchesLaunchOwner(runtimes, 'session', identity)).toBe(false);
});

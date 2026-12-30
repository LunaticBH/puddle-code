import { describe, expect, it } from 'vitest';
import {
  HUDDLE_RUNTIME_CAPABILITIES,
  HUDDLE_SKIP_PERMISSIONS_FEATURE,
  PROTOCOL_VERSION,
  huddleParameterSchema,
  huddleSkipRefusalSchema,
  huddleSpawnRequestSchema,
  puddlangSpawnSchema,
  supportsApplicationFeature,
  supportsHuddleRuntime,
} from '../../src/index.js';

describe('skip permissions on huddle spawns (28.100)', () => {
  it('names the feature floor', () => {
    expect(HUDDLE_SKIP_PERMISSIONS_FEATURE).toEqual({ major: 28, minor: 100 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HUDDLE_SKIP_PERMISSIONS_FEATURE)).toBe(
      true,
    );
    expect(
      supportsApplicationFeature({ major: 28, minor: 99 }, HUDDLE_SKIP_PERMISSIONS_FEATURE),
    ).toBe(false);
  });

  it('accepts the permissions parameter editor', () => {
    expect(
      huddleParameterSchema.parse({ schema: { type: 'boolean' }, editor: 'permissions' }).editor,
    ).toBe('permissions');
  });

  it('carries an optional boolean on puddlang spawn options', () => {
    const base = { agent: 'claude-code', project: 'p' };
    expect(puddlangSpawnSchema.parse({ ...base, skip_permissions: true }).skip_permissions).toBe(
      true,
    );
    expect(puddlangSpawnSchema.parse(base)).not.toHaveProperty('skip_permissions');
    expect(puddlangSpawnSchema.safeParse({ ...base, skip_permissions: 'yes' }).success).toBe(false);
  });

  it('keeps the private spawn request unchanged unless it skips', () => {
    const request = {
      projectId: 'abcdef1234',
      worktree: '/work/project',
      accountId: 1,
      agent: 'fixture',
      mode: 'interactive',
      title: 'Agent',
    };
    expect(huddleSpawnRequestSchema.parse(request)).toEqual(request);
    expect(huddleSpawnRequestSchema.parse({ ...request, skipPermissions: true })).toEqual({
      ...request,
      skipPermissions: true,
    });
    // False is never written, so a request that does not skip keeps its earlier receipt.
    expect(huddleSpawnRequestSchema.safeParse({ ...request, skipPermissions: false }).success).toBe(
      false,
    );
  });

  it('keeps spawnOptions 1 and older owners supported', () => {
    // 28.107 advertises 2, skip plus model and effort (peer agents X6), and an
    // owner with 1 still runs skip. spawn-options.test.ts covers 2 and 3.
    expect(HUDDLE_RUNTIME_CAPABILITIES.spawnOptions).toBe(2);
    expect(supportsHuddleRuntime(HUDDLE_RUNTIME_CAPABILITIES)).toBe(true);
    expect(supportsHuddleRuntime({ ...HUDDLE_RUNTIME_CAPABILITIES, spawnOptions: 1 })).toBe(true);
    const older = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete older.spawnOptions;
    expect(supportsHuddleRuntime(older)).toBe(true);
  });

  it('refuses spawnOptions without spawns, as PROTOCOL.md says', () => {
    // lifecycle and completedCleanup also need spawns, so drop them to isolate the spawnOptions rule.
    const withoutSpawns = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete withoutSpawns.spawns;
    delete withoutSpawns.lifecycle;
    delete withoutSpawns.completedCleanup;
    const control = { ...withoutSpawns };
    delete control.spawnOptions;
    expect(supportsHuddleRuntime(control)).toBe(true);
    expect(supportsHuddleRuntime(withoutSpawns)).toBe(false);
  });

  it('reads the details of 409 huddle_skip_unavailable', () => {
    for (const reason of ['adapter', 'profile', 'account'] as const)
      expect(huddleSkipRefusalSchema.parse({ reason, account_id: 3 })).toEqual({
        reason,
        account_id: 3,
      });
    expect(huddleSkipRefusalSchema.parse({ reason: 'no_account' })).toEqual({
      reason: 'no_account',
    });
    for (const bad of [{ reason: 'other' }, { reason: 'account', account_id: 0 }])
      expect(huddleSkipRefusalSchema.safeParse(bad).success).toBe(false);
    expect(huddleSkipRefusalSchema.parse({ reason: 'profile', later: true })).toEqual({
      reason: 'profile',
    });
  });
});

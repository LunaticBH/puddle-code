import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  HUDDLE_COMPLETED_CLEANUP_FEATURE,
  HUDDLE_RUNTIME_CAPABILITIES,
  PROTOCOL_VERSION,
  huddleDefinitionSchema,
  huddleOwnerRequestSchema,
  huddleOwnerResponseSchema,
  supportsApplicationFeature,
  supportsHuddleRuntime,
} from '../../src/index.js';

describe('stop-completed cleanup (28.101)', () => {
  it('names the feature floor', () => {
    expect(HUDDLE_COMPLETED_CLEANUP_FEATURE).toEqual({ major: 28, minor: 101 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HUDDLE_COMPLETED_CLEANUP_FEATURE)).toBe(
      true,
    );
    expect(
      supportsApplicationFeature({ major: 28, minor: 100 }, HUDDLE_COMPLETED_CLEANUP_FEATURE),
    ).toBe(false);
  });

  it('accepts the policy and keeps the default', () => {
    const definition = {
      format: 1,
      id: 'a'.repeat(32),
      name: 'Cleanup',
      nodes: [],
      edges: [],
    };
    expect(huddleDefinitionSchema.parse(definition).execution.cleanup).toBe('stop-owned');
    expect(
      huddleDefinitionSchema.parse({ ...definition, execution: { cleanup: 'stop-completed' } })
        .execution.cleanup,
    ).toBe('stop-completed');
    expect(
      huddleDefinitionSchema.safeParse({ ...definition, execution: { cleanup: 'stop-done' } })
        .success,
    ).toBe(false);
  });

  it('advertises completedCleanup 1 only with spawns, and keeps older owners supported', () => {
    expect(HUDDLE_RUNTIME_CAPABILITIES.completedCleanup).toBe(1);
    expect(supportsHuddleRuntime(HUDDLE_RUNTIME_CAPABILITIES)).toBe(true);
    const { completedCleanup: _, ...older } = HUDDLE_RUNTIME_CAPABILITIES;
    expect(supportsHuddleRuntime(older)).toBe(true);
    const {
      spawns: __,
      spawnOptions: ___,
      lifecycle: ____,
      ...noSpawns
    } = HUDDLE_RUNTIME_CAPABILITIES;
    expect(supportsHuddleRuntime(noSpawns)).toBe(false);
    // Only completedCleanup refuses there: without it the same set is supported.
    const { completedCleanup: _____, ...control } = noSpawns;
    expect(supportsHuddleRuntime(control)).toBe(true);
    expect(supportsHuddleRuntime({ ...HUDDLE_RUNTIME_CAPABILITIES, completedCleanup: 2 })).toBe(
      false,
    );
  });

  it('carries the release request and its reply on the private owner channel', () => {
    const scope = {
      owner: {
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        profile_id: '0123456789',
        project_id: 'abcdef1234',
        session_id: randomUUID(),
        canonical_worktree_path: process.cwd(),
      },
      executionId: randomUUID(),
      invocationId: randomUUID(),
      operationId: randomUUID(),
      activationId: randomUUID(),
      revision: 'b'.repeat(64),
    };
    expect(
      huddleOwnerRequestSchema.safeParse({
        t: 'spawn-cleanup-release',
        id: randomUUID(),
        sequence: 1,
        scope,
      }).error,
    ).toBeUndefined();
    expect(
      huddleOwnerResponseSchema.safeParse({
        t: 'spawn-released',
        id: randomUUID(),
        operationId: scope.operationId,
      }).success,
    ).toBe(true);
  });
});

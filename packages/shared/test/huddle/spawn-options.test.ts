import { describe, expect, it } from 'vitest';
import {
  HUDDLE_RUNTIME_CAPABILITIES,
  HUDDLE_SPAWN_LAUNCH_OPTIONS_FEATURE,
  PROTOCOL_VERSION,
  huddleParameterSchema,
  huddleSpawnRequestSchema,
  puddlangSpawnSchema,
  spawnAgentComponent,
  supportsApplicationFeature,
  supportsHuddleRuntime,
} from '../../src/index.js';

/**
 * Model and effort on puddlang and huddle spawns (28.107, peer agents X6). The
 * huddle capability `spawnOptions: 2` means A6's skip plus model and effort.
 */
describe('spawn options (28.107)', () => {
  it('names the feature floor', () => {
    expect(HUDDLE_SPAWN_LAUNCH_OPTIONS_FEATURE).toEqual({ major: 28, minor: 107 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HUDDLE_SPAWN_LAUNCH_OPTIONS_FEATURE)).toBe(
      true,
    );
    expect(
      supportsApplicationFeature({ major: 28, minor: 106 }, HUDDLE_SPAWN_LAUNCH_OPTIONS_FEATURE),
    ).toBe(false);
  });

  it('accepts spawnOptions 1 and 2, refuses 3, and advertises 2', () => {
    expect(HUDDLE_RUNTIME_CAPABILITIES.spawnOptions).toBe(2);
    for (const value of [1, 2])
      expect(supportsHuddleRuntime({ ...HUDDLE_RUNTIME_CAPABILITIES, spawnOptions: value })).toBe(
        true,
      );
    expect(supportsHuddleRuntime({ ...HUDDLE_RUNTIME_CAPABILITIES, spawnOptions: 3 })).toBe(false);
    const older = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete older.spawnOptions;
    expect(supportsHuddleRuntime(older)).toBe(true);
  });

  it('still needs spawns for spawnOptions 2', () => {
    const withoutSpawns = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete withoutSpawns.spawns;
    delete withoutSpawns.lifecycle;
    delete withoutSpawns.completedCleanup;
    expect(supportsHuddleRuntime(withoutSpawns)).toBe(false);
  });

  it('accepts the model and effort parameter editors', () => {
    for (const editor of ['model', 'effort'] as const)
      expect(huddleParameterSchema.parse({ schema: { type: 'string' }, editor }).editor).toBe(
        editor,
      );
  });

  it('carries an optional model and effort on puddlang spawn options', () => {
    const base = { agent: 'claude-code', project: 'p' };
    expect(puddlangSpawnSchema.parse({ ...base, model: 'opus[1m]', effort: 'high' })).toMatchObject(
      { model: 'opus[1m]', effort: 'high' },
    );
    const plain = puddlangSpawnSchema.parse(base);
    expect(plain).not.toHaveProperty('model');
    expect(plain).not.toHaveProperty('effort');
    expect(puddlangSpawnSchema.safeParse({ ...base, model: '--yolo' }).success).toBe(false);
    expect(puddlangSpawnSchema.safeParse({ ...base, effort: 'huge' }).success).toBe(false);
  });

  it('keeps the private spawn request unchanged unless it names a model or effort', () => {
    const request = {
      projectId: 'abcdef1234',
      worktree: '/work/project',
      accountId: 1,
      agent: 'fixture',
      mode: 'interactive',
      title: 'Agent',
    };
    expect(huddleSpawnRequestSchema.parse(request)).toEqual(request);
    expect(huddleSpawnRequestSchema.parse({ ...request, model: 'sonnet', effort: 'low' })).toEqual({
      ...request,
      model: 'sonnet',
      effort: 'low',
    });
    // Null is never written, so a request without a choice keeps its earlier receipt.
    expect(huddleSpawnRequestSchema.safeParse({ ...request, model: null }).success).toBe(false);
    expect(huddleSpawnRequestSchema.safeParse({ ...request, effort: null }).success).toBe(false);
  });

  it('gives the Spawn agent template optional model and effort parameters', () => {
    expect(spawnAgentComponent.parameters.model).toMatchObject({
      editor: 'model',
      required: false,
    });
    expect(spawnAgentComponent.parameters.effort).toMatchObject({
      editor: 'effort',
      required: false,
    });
  });
});

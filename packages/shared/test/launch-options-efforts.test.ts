import { describe, expect, it } from 'vitest';
import {
  AGENT_EFFORTS,
  agentLaunchOptionsSchema,
  agentSettingsSchema,
  agentTypeSchema,
  effortUnsupportedDetailsSchema,
  effortsFor,
  FORK_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
} from '../src/index.js';

/**
 * The per-adapter effort check (fork 104, peer agents X2): an optional
 * per-model effort list in the launch option catalogue and the details of 400
 * `effort_unsupported`.
 */
describe('per-model efforts (fork 104)', () => {
  const catalogue = {
    models: [
      { value: 'alpha', label: 'Alpha', efforts: ['low', 'high'] },
      { value: 'beta', label: 'Beta', efforts: ['high', 'max'] },
      { value: 'delta', label: 'Delta' },
    ],
    efforts: ['medium'],
  };

  it('is served from fork protocol 104 on', () => {
    // The exact current number is pinned once, in api.test.ts.
    expect(PROTOCOL_VERSION.major).toBe(28);
    expect(FORK_PROTOCOL_VERSION).toBeGreaterThanOrEqual(104);
  });

  it('keeps a model entry’s own efforts and leaves them optional', () => {
    expect(agentLaunchOptionsSchema.parse(catalogue)).toEqual(catalogue);
    const agent = {
      id: 'fake',
      display_name: 'Fake',
      capabilities: { resume: true, skip_permissions: false },
      launch_options: catalogue,
    };
    expect(agentTypeSchema.parse(agent).launch_options).toEqual(catalogue);
    expect(
      agentSettingsSchema.parse({
        model: null,
        effort: null,
        choose: 'available',
        launch_options: catalogue,
      }).launch_options,
    ).toEqual(catalogue);
  });

  it('refuses a model entry effort outside the shared list, and more than the shared list holds', () => {
    const bad = (efforts: string[]) => ({
      models: [{ value: 'alpha', label: 'Alpha', efforts }],
      efforts: [],
    });
    expect(agentLaunchOptionsSchema.safeParse(bad(['auto'])).success).toBe(false);
    expect(agentLaunchOptionsSchema.safeParse(bad([...AGENT_EFFORTS, 'low'])).success).toBe(false);
  });

  it('chooses the model’s own list, else the adapter’s, else the union in the shared order', () => {
    const parsed = agentLaunchOptionsSchema.parse(catalogue);
    expect(effortsFor(parsed, 'alpha')).toEqual(['low', 'high']);
    expect(effortsFor(parsed, 'delta')).toEqual(['medium']);
    expect(effortsFor(parsed, 'gamma')).toEqual(['low', 'medium', 'high', 'max']);
    expect(effortsFor(parsed, null)).toEqual(['low', 'medium', 'high', 'max']);
    // An adapter with one list keeps it for every model.
    const plain = agentLaunchOptionsSchema.parse({
      models: [{ value: 'sonnet', label: 'Sonnet' }],
      efforts: ['high', 'low'],
    });
    expect(effortsFor(plain, 'sonnet')).toEqual(['high', 'low']);
    expect(effortsFor(plain, 'other')).toEqual(['high', 'low']);
    expect(effortsFor(plain, null)).toEqual(['high', 'low']);
  });

  it('describes the refusal details as the allowed efforts only', () => {
    expect(effortUnsupportedDetailsSchema.parse({ efforts: ['low'] })).toEqual({
      efforts: ['low'],
    });
    expect(effortUnsupportedDetailsSchema.parse({ efforts: [] })).toEqual({ efforts: [] });
    expect(effortUnsupportedDetailsSchema.safeParse({ efforts: ['auto'] }).success).toBe(false);
    expect(effortUnsupportedDetailsSchema.safeParse({ efforts: [], extra: 1 }).success).toBe(false);
  });
});

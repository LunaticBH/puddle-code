import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentLaunchOptions, CreateSessionRequest } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * The per-adapter effort check (peer agents X2, fork protocol 104). An effort
 * outside the adapter's own list for the chosen model is refused with 400
 * `effort_unsupported`, naming the allowed efforts in `details.efforts`, on
 * create and on agent-settings, before anything is stored or launched. A model
 * entry may carry its own list, as Codex's levels differ per model. A model the
 * catalogue does not list, and the agent's own default model, are checked
 * against the union of every listed level.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

/** Two models with their own levels, one without, and a top-level list. */
const perModel: AgentLaunchOptions = {
  models: [
    { value: 'alpha', label: 'Alpha', efforts: ['low', 'high'] },
    { value: 'beta', label: 'Beta', efforts: ['high', 'max'] },
    { value: 'delta', label: 'Delta' },
  ],
  efforts: ['medium'],
};

function setup(launchOptions: AgentLaunchOptions, options: { supported?: boolean } = {}) {
  const adapter: AgentAdapter = { ...fakeAdapter(), launchOptions };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const launchOptionsSupported = vi.fn(() => options.supported ?? true);
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const create = (body: Partial<CreateSessionRequest> = {}) =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
      ...body,
    });
  const settings = (id: string, model: string | null, effort: string | null) => () =>
    f.service.updateAgentSettings(id, { model, effort } as never);
  return { f, launch, create, settings };
}

const refused = (efforts: string[]) => ({
  status: 400,
  code: 'effort_unsupported',
  details: { efforts },
});

describe('effort check on create', () => {
  it('refuses any effort for an adapter whose list is empty, before anything exists', async () => {
    const { f, launch, create } = setup({
      models: [{ value: 'sonnet', label: 'Sonnet' }],
      efforts: [],
    });
    for (const effort of ['low', 'high', 'max'] as const)
      await expect(create({ effort })).rejects.toMatchObject(refused([]));
    await expect(create({ model: 'sonnet', effort: 'high' })).rejects.toMatchObject(refused([]));
    expect(f.stores.sessions.list()).toHaveLength(0);
    expect(launch).not.toHaveBeenCalled();
    // A model alone is still a choice it takes.
    const session = await create({ model: 'sonnet' });
    expect(session.agent_model).toBe('sonnet');
  });

  it('accepts high for Claude Code', async () => {
    const { create } = setup(claudeCode.launchOptions!);
    const session = await create({ model: 'opus', effort: 'high' });
    expect(session).toMatchObject({ agent_model: 'opus', agent_effort: 'high' });
  });

  it('lists the allowed efforts in the refusal', async () => {
    const { create } = setup({ models: [], efforts: ['low', 'high'] });
    const error = await create({ effort: 'max' }).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject(refused(['low', 'high']));
    expect((error as Error).message).toMatch(/low, high/);
  });

  it('checks a listed model against its own levels', async () => {
    const { create } = setup(perModel);
    await expect(create({ model: 'alpha', effort: 'max' })).rejects.toMatchObject(
      refused(['low', 'high']),
    );
    await expect(create({ model: 'beta', effort: 'low' })).rejects.toMatchObject(
      refused(['high', 'max']),
    );
    expect(await create({ model: 'alpha', effort: 'low' })).toMatchObject({
      agent_effort: 'low',
    });
    expect(await create({ model: 'beta', effort: 'max' })).toMatchObject({ agent_effort: 'max' });
    // A listed model without its own levels takes the adapter's list.
    await expect(create({ model: 'delta', effort: 'high' })).rejects.toMatchObject(
      refused(['medium']),
    );
    expect(await create({ model: 'delta', effort: 'medium' })).toMatchObject({
      agent_effort: 'medium',
    });
  });

  it('checks an unlisted model, and the default model, against the union of the listed levels', async () => {
    const { create } = setup(perModel);
    const union = ['low', 'medium', 'high', 'max'];
    await expect(create({ model: 'gamma', effort: 'xhigh' })).rejects.toMatchObject(refused(union));
    await expect(create({ effort: 'xhigh' })).rejects.toMatchObject(refused(union));
    expect(await create({ model: 'gamma', effort: 'max' })).toMatchObject({
      agent_model: 'gamma',
      agent_effort: 'max',
    });
    expect(await create({ effort: 'low' })).toMatchObject({ agent_effort: 'low' });
  });

  it('refuses the effort before asking the runtime release', async () => {
    const { create } = setup({ models: [], efforts: ['low'] }, { supported: false });
    await expect(create({ effort: 'high' })).rejects.toMatchObject(refused(['low']));
    await expect(create({ effort: 'low' })).rejects.toMatchObject({
      status: 409,
      code: 'launch_options_unsupported',
    });
  });

  it('leaves a choice-free create unchanged', async () => {
    const { launch, create } = setup({ models: [], efforts: [] });
    const session = await create();
    expect(session).not.toHaveProperty('agent_model');
    expect(session).not.toHaveProperty('agent_effort');
    expect(launch).toHaveBeenCalledTimes(1);
  });
});

describe('effort check on agent-settings', () => {
  it('refuses any effort for an adapter whose list is empty, and stores nothing', async () => {
    const { f, create, settings } = setup({ models: [], efforts: [] });
    const session = await create();
    expect(settings(session.id, null, 'high')).toThrow(
      expect.objectContaining(refused([])) as Error,
    );
    expect(settings(session.id, 'sonnet', 'low')).toThrow(
      expect.objectContaining(refused([])) as Error,
    );
    expect(f.service.get(session.id)).not.toHaveProperty('agent_effort');
    expect(f.service.get(session.id)).not.toHaveProperty('agent_model');
    expect(settings(session.id, 'sonnet', null)()).toMatchObject({ model: 'sonnet' });
  });

  it('accepts high for Claude Code', async () => {
    const { create, settings } = setup(claudeCode.launchOptions!);
    const session = await create();
    expect(settings(session.id, 'opus', 'high')()).toMatchObject({
      model: 'opus',
      effort: 'high',
    });
  });

  it('checks per-model levels and the union for an unlisted model', async () => {
    const { f, create, settings } = setup(perModel);
    const session = await create();
    expect(settings(session.id, 'alpha', 'max')).toThrow(
      expect.objectContaining(refused(['low', 'high'])) as Error,
    );
    expect(settings(session.id, 'gamma', 'xhigh')).toThrow(
      expect.objectContaining(refused(['low', 'medium', 'high', 'max'])) as Error,
    );
    expect(f.service.get(session.id)).not.toHaveProperty('agent_effort');
    expect(settings(session.id, 'alpha', 'high')()).toMatchObject({ effort: 'high' });
    expect(settings(session.id, 'gamma', 'max')()).toMatchObject({ effort: 'max' });
  });

  it('always accepts clearing both', async () => {
    for (const options of [perModel, { models: [], efforts: [] }]) {
      const { create, settings } = setup(options);
      const session = await create();
      expect(settings(session.id, null, null)()).toMatchObject({ model: null, effort: null });
    }
  });
});

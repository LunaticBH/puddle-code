import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

/**
 * An automatic switch carries the model whose usage windows chose its target
 * (K19 review). Automatic continue counts the windows of the session's stored
 * model, and the switch launches the stored model again. When the stored model
 * changed while the target was chosen, the target was chosen for another
 * model, so the switch refuses before anything stops.
 */

const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

async function setup() {
  const adapter: AgentAdapter = { ...fakeAdapter(), migrateSession: async () => {} };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({ adapter, runtimeLauncher: { launch } as unknown as RuntimeLauncher });
  fixtures.push(f);
  const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'other');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'creds.json'), '{}');
  const target = f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: 'fake',
    label: 'other',
    config_dir: dir,
    skip_permissions_default: false,
  });
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: f.ids.account,
    title: 'work',
    separate_branch: false,
    separate_worktree: false,
  });
  f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
  f.stores.sessions.setLaunchOptions(session.id, { model: 'haiku', effort: null });
  f.stores.sessions.setStatus(session.id, 'waiting_input');
  vi.spyOn(f.service, 'kill').mockImplementation(async (id) => {
    f.stores.sessions.setStatus(id, 'exited');
    return f.service.get(id);
  });
  launch.mockClear();
  return { f, session, target, launch };
}

describe('an automatic switch and the model it was chosen for', () => {
  it('refuses before anything stops when the stored model changed since the target was chosen', async () => {
    const { f, session, target, launch } = await setup();
    // The chat's model picker stored Fable while automatic continue chose a
    // target by the Haiku windows.
    f.stores.sessions.setLaunchOptions(session.id, { model: 'fable', effort: null });
    await expect(
      f.service.migrate(session.id, target.id, () => true, { expectedModel: 'haiku' }),
    ).rejects.toMatchObject({ status: 409, code: 'migration_model_changed' });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      agent_model: 'fable',
      status: 'waiting_input',
    });
  });

  it('refuses a change made while the switch checks the target, before anything stops', async () => {
    const { f, session, target, launch } = await setup();
    // The model picker does not wait for the switch's lock.
    const service = f.service as unknown as { assertLoggedIn(...args: unknown[]): Promise<void> };
    const original = service.assertLoggedIn.bind(service);
    vi.spyOn(service, 'assertLoggedIn').mockImplementation(async (...args) => {
      f.stores.sessions.setLaunchOptions(session.id, { model: 'fable', effort: null });
      return original(...args);
    });
    await expect(
      f.service.migrate(session.id, target.id, () => true, { expectedModel: 'haiku' }),
    ).rejects.toMatchObject({ code: 'migration_model_changed' });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
  });

  it('refuses a change between a stored model and none, either way', async () => {
    const { f, session, target, launch } = await setup();
    await expect(
      f.service.migrate(session.id, target.id, () => true, { expectedModel: null }),
    ).rejects.toMatchObject({ code: 'migration_model_changed' });
    f.stores.sessions.setLaunchOptions(session.id, { model: null, effort: null });
    await expect(
      f.service.migrate(session.id, target.id, () => true, { expectedModel: 'haiku' }),
    ).rejects.toMatchObject({ code: 'migration_model_changed' });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('moves the session when the stored model is the one counted', async () => {
    const { f, session, target, launch } = await setup();
    await f.service.migrate(session.id, target.id, () => true, { expectedModel: 'haiku' });
    expect(f.service.kill).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: target.id,
      agent_model: 'haiku',
    });
  });

  it('checks no model for a switch that names none, as by hand', async () => {
    const { f, session, target, launch } = await setup();
    f.stores.sessions.setLaunchOptions(session.id, { model: 'fable', effort: null });
    await f.service.migrate(session.id, target.id);
    expect(launch).toHaveBeenCalledOnce();
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });
});

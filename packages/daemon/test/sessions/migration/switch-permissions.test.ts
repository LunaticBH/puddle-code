import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/http/errors.js';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

/**
 * A switch whose target launch is refused before its intent leaves the
 * session's permission mode as it was. The target's launch turns
 * skip-permissions off for an account that never opted in, and the session
 * goes back to its own account, which did.
 */

const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

async function setup(stopped: boolean) {
  const adapter: AgentAdapter = { ...fakeAdapter(), migrateSession: async () => {} };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({ adapter, runtimeLauncher: { launch } as unknown as RuntimeLauncher });
  fixtures.push(f);
  f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: true });
  f.stores.accounts.setSkipPermissionsDefault(f.ids.account, true);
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
  f.stores.sessions.setSkipPermissions(session.id, true);
  f.stores.sessions.setStatus(session.id, stopped ? 'waiting_input' : 'exited');
  vi.spyOn(f.service, 'kill').mockImplementation(async (id) => {
    f.stores.sessions.setStatus(id, 'exited');
    return f.service.get(id);
  });
  launch.mockClear();
  // The target's launch is refused before any intent, as admission would.
  launch.mockRejectedValueOnce(
    new ApiError(503, 'runtime_unavailable', 'No usable service manager.'),
  );
  return { f, session, target, launch };
}

describe('a refused switch and the permission mode', () => {
  it('keeps skip-permissions when the session resumes on its own account', async () => {
    const { f, session, target, launch } = await setup(true);
    await expect(f.service.migrate(session.id, target.id)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/continues on the original account/),
    });
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[0]![2]?.provider?.skip_permissions).toBe(false);
    expect(launch.mock.calls[1]![2]?.provider).toMatchObject({
      config_dir: f.stores.accounts.get(f.ids.account).config_dir,
      skip_permissions: true,
    });
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      skip_permissions: true,
    });
  });

  it('keeps skip-permissions on a session that was not running', async () => {
    const { f, session, target, launch } = await setup(false);
    await expect(f.service.migrate(session.id, target.id)).rejects.toMatchObject({
      code: 'runtime_unavailable',
    });
    expect(launch).toHaveBeenCalledOnce();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      skip_permissions: true,
    });
  });
});

/**
 * K12: an automatic switch (`keepPermissions`) never moves a session that
 * runs without permission prompts to an account that would ask, and never
 * turns the skip on for an account that did not opt in. A switch by hand keeps
 * moving it with prompts on, as the dialog says.
 */
describe('an automatic switch and the permission mode', () => {
  const kept = { keepPermissions: true } as const;

  it('refuses a target that would ask, before anything stops', async () => {
    const { f, session, target, launch } = await setup(true);
    await expect(f.service.migrate(session.id, target.id, () => true, kept)).rejects.toMatchObject({
      status: 409,
      code: 'migration_prompts',
    });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      skip_permissions: true,
      status: 'waiting_input',
    });
    expect(f.stores.accounts.get(target.id).skip_permissions_default).toBe(false);
  });

  it('refuses when the profile no longer permits it, even on an account that opted in', async () => {
    const { f, session, target, launch } = await setup(true);
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: false });
    await expect(f.service.migrate(session.id, target.id, () => true, kept)).rejects.toMatchObject({
      code: 'migration_prompts',
    });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
  });

  it('carries the skip to a target that opted in', async () => {
    const { f, session, target, launch } = await setup(true);
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    launch.mockReset();
    launch.mockResolvedValue(undefined);
    await f.service.migrate(session.id, target.id, () => true, kept);
    expect(launch).toHaveBeenCalledOnce();
    expect(launch.mock.calls[0]![2]?.provider).toMatchObject({
      config_dir: target.config_dir,
      skip_permissions: true,
    });
    expect(f.service.get(session.id)).toMatchObject({
      account_id: target.id,
      skip_permissions: true,
    });
  });

  it('finishes the move when the profile gate closes after the source stopped', async () => {
    const { f, session, target, launch } = await setup(true);
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    launch.mockReset();
    launch.mockResolvedValue(undefined);
    // The owner closes the gate while the stop runs, after the last pre-stop
    // check. Prompts now return on every account, so refusing here would only
    // leave the session stopped.
    vi.mocked(f.service.kill).mockImplementation(async (id) => {
      f.stores.sessions.setStatus(id, 'exited');
      f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: false });
      return f.service.get(id);
    });
    await f.service.migrate(session.id, target.id, () => true, kept);
    expect(f.service.kill).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
    expect(launch.mock.calls[0]![2]?.provider).toMatchObject({
      config_dir: target.config_dir,
      skip_permissions: false,
    });
    expect(f.service.get(session.id)).toMatchObject({
      account_id: target.id,
      skip_permissions: false,
    });
    expect(f.stores.accounts.get(target.id).skip_permissions_default).toBe(true);
  });

  it('moves a session that runs with prompts to any target', async () => {
    const { f, session, target, launch } = await setup(true);
    f.stores.sessions.setSkipPermissions(session.id, false);
    launch.mockReset();
    launch.mockResolvedValue(undefined);
    await f.service.migrate(session.id, target.id, () => true, kept);
    expect(launch).toHaveBeenCalledOnce();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: target.id,
      skip_permissions: false,
    });
  });
});

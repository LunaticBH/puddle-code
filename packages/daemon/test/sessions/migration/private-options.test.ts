import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentLaunchOptions } from '@puddle/shared';
import type { AgentAdapter, FolderTrustHooks } from '../../../src/agents/adapter.js';
import { ApiError } from '../../../src/http/errors.js';
import type {
  RuntimeLauncher,
  RuntimeSelectedRelease,
} from '../../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

/**
 * Private migration options for a model move (peer agents X5). A daemon caller,
 * the peer `move` of 3.16, continues a chat on another account of the same agent
 * with a new model and effort, no folder trust carry and skip taken from the
 * target account alone. The public migrate route sends none of them.
 */

const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

const catalogue: AgentLaunchOptions = {
  models: [{ value: 'sonnet', label: 'Sonnet' }],
  efforts: ['low', 'medium', 'high'],
};

interface Setup {
  /** Whether the selected runtime release names the agent (peer agents X3). */
  named?: boolean;
  /** The target account's own recorded trust answer for the worktree. */
  targetTrusts?: boolean;
  /** The platform the session service decides by, the real one by default. */
  platform?: NodeJS.Platform;
}

async function setup({ named = true, targetTrusts = false, platform }: Setup = {}) {
  const read = vi.fn<FolderTrustHooks['read']>((account) =>
    account.config_dir === target.config_dir && !targetTrusts ? 'not_accepted' : 'accepted',
  );
  const carry = vi.fn<FolderTrustHooks['carry']>(() => 'carried');
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    migrateSession: async () => {},
    launchOptions: catalogue,
    folderTrust: { read, carry },
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const launchOptionsSupported = vi.fn((agent: string) => named && agent === 'fake');
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported } as unknown as RuntimeLauncher,
    ...(platform ? { platform } : {}),
  });
  fixtures.push(f);
  f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: true });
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
  f.stores.sessions.setLaunchOptions(session.id, { model: 'sonnet', effort: 'low' });
  f.stores.sessions.setStatus(session.id, 'waiting_input');
  vi.spyOn(f.service, 'kill').mockImplementation(async (id) => {
    f.stores.sessions.setStatus(id, 'exited');
    return f.service.get(id);
  });
  launch.mockClear();
  read.mockClear();
  return { f, session, target, launch, read, carry, adapter, launchOptionsSupported };
}

const provider = (launch: ReturnType<typeof vi.fn<RuntimeLauncher['launch']>>, call: number) =>
  launch.mock.calls[call]![2]?.provider;

describe('a new model and effort with the account switch', () => {
  const pair = { launchOptions: { model: 'opus', effort: 'high' } } as const;

  it('reaches the target launch, is stored once the switch commits and goes with every later resume', async () => {
    const { f, session, target, launch } = await setup();
    let storedAtLaunch: unknown;
    launch.mockImplementationOnce(async () => {
      storedAtLaunch = f.stores.sessions.get(session.id).agent_model;
    });
    await f.service.migrate(session.id, target.id, () => true, pair);
    expect(launch).toHaveBeenCalledOnce();
    expect(provider(launch, 0)).toMatchObject({
      config_dir: target.config_dir,
      model: 'opus',
      effort: 'high',
    });
    expect(storedAtLaunch).toBe('opus');
    expect(f.service.get(session.id)).toMatchObject({
      account_id: target.id,
      agent_model: 'opus',
      agent_effort: 'high',
    });
    // A later resume of the moved chat carries the pair with no option.
    f.stores.sessions.setStatus(session.id, 'exited');
    writeFileSync(join(target.config_dir, 'conv-exact-ref'), '');
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(provider(launch, 1)).toMatchObject({
      config_dir: target.config_dir,
      model: 'opus',
      effort: 'high',
    });
  });

  it('stores nothing when the target launch is refused, and the source resumes with its own pair', async () => {
    const { f, session, target, launch } = await setup();
    launch.mockRejectedValueOnce(
      new ApiError(503, 'runtime_unavailable', 'No usable service manager.'),
    );
    await expect(f.service.migrate(session.id, target.id, () => true, pair)).rejects.toThrow();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(provider(launch, 0)).toMatchObject({ model: 'opus', effort: 'high' });
    expect(provider(launch, 1)).toMatchObject({
      config_dir: f.stores.accounts.get(f.ids.account).config_dir,
      model: 'sonnet',
      effort: 'low',
    });
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      agent_model: 'sonnet',
      agent_effort: 'low',
    });
  });

  it('stores nothing when the switch is refused before the stop', async () => {
    const { f, session, target, launch } = await setup();
    const service = f.service as unknown as { assertLoggedIn(...args: unknown[]): Promise<void> };
    vi.spyOn(service, 'assertLoggedIn').mockRejectedValueOnce(
      ApiError.conflict('account_logged_out', 'Log in first'),
    );
    await expect(f.service.migrate(session.id, target.id, () => true, pair)).rejects.toMatchObject({
      code: 'account_logged_out',
    });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({ agent_model: 'sonnet', agent_effort: 'low' });
  });

  it("refuses an effort outside the adapter's list before the source stops", async () => {
    const { f, session, target, launch } = await setup();
    await expect(
      f.service.migrate(session.id, target.id, () => true, {
        launchOptions: { model: 'sonnet', effort: 'max' },
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'effort_unsupported',
      details: { efforts: ['low', 'medium', 'high'] },
    });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      agent_effort: 'low',
      status: 'waiting_input',
    });
  });

  it('refuses an agent the selected release does not name before the source stops', async () => {
    const { f, session, target, launch } = await setup({ named: false });
    // The stored pair is cleared, so only the new one needs the release.
    f.stores.sessions.setLaunchOptions(session.id, { model: null, effort: null });
    await expect(f.service.migrate(session.id, target.id, () => true, pair)).rejects.toMatchObject({
      status: 409,
      code: 'launch_options_unsupported',
    });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({ account_id: f.ids.account });
  });

  it('clears a stored pair the selected release cannot launch, since the target launch carries none', async () => {
    const { f, session, target, launch } = await setup({ named: false });
    // The stored {sonnet, low} alone would refuse a plain resume on this release.
    await f.service.migrate(session.id, target.id, () => true, {
      launchOptions: { model: null, effort: null },
    });
    expect(f.service.kill).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
    expect(provider(launch, 0)).toMatchObject({ config_dir: target.config_dir });
    expect(provider(launch, 0)?.model).toBeUndefined();
    expect(provider(launch, 0)?.effort).toBeUndefined();
    const moved = f.service.get(session.id);
    expect(moved.account_id).toBe(target.id);
    expect(moved.agent_model ?? null).toBeNull();
    expect(moved.agent_effort ?? null).toBeNull();
  });

  it('refuses when the release stops naming the agent while the switch checks the target', async () => {
    const { f, session, target, launch, launchOptionsSupported } = await setup();
    f.stores.sessions.setLaunchOptions(session.id, { model: null, effort: null });
    const service = f.service as unknown as { assertLoggedIn(...args: unknown[]): Promise<void> };
    const original = service.assertLoggedIn.bind(service);
    vi.spyOn(service, 'assertLoggedIn').mockImplementation(async (...args) => {
      launchOptionsSupported.mockReturnValue(false);
      return original(...args);
    });
    await expect(f.service.migrate(session.id, target.id, () => true, pair)).rejects.toMatchObject({
      code: 'launch_options_unsupported',
    });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });
});

describe('no folder trust carry', () => {
  const noCarry = { carryTrust: false } as const;

  it('refuses with folder_trust_required before the stop when only the source trusts the folder', async () => {
    const { f, session, target, launch, carry } = await setup();
    await expect(
      f.service.migrate(session.id, target.id, () => true, noCarry),
    ).rejects.toMatchObject({ status: 409, code: 'folder_trust_required' });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(carry).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      status: 'waiting_input',
    });
  });

  it('moves to a target that trusts the folder and writes nothing into it', async () => {
    const { f, session, target, launch, carry } = await setup({ targetTrusts: true });
    await f.service.migrate(session.id, target.id, () => true, noCarry);
    expect(launch).toHaveBeenCalledOnce();
    expect(carry).not.toHaveBeenCalled();
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });

  it('needs no recorded answer from an agent with no trust question', async () => {
    const { f, session, target, launch, adapter } = await setup();
    delete adapter.folderTrust;
    await f.service.migrate(session.id, target.id, () => true, noCarry);
    expect(launch).toHaveBeenCalledOnce();
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });

  it('goes back to the source when the target stops trusting the folder while the source stops', async () => {
    const { f, session, target, launch, read, carry } = await setup({ targetTrusts: true });
    vi.mocked(f.service.kill).mockImplementation(async (id) => {
      f.stores.sessions.setStatus(id, 'exited');
      read.mockImplementation((account) =>
        account.config_dir === target.config_dir ? 'not_accepted' : 'accepted',
      );
      return f.service.get(id);
    });
    await expect(
      f.service.migrate(session.id, target.id, () => true, noCarry),
    ).rejects.toMatchObject({ code: 'folder_trust_required' });
    expect(carry).not.toHaveBeenCalled();
    // The source resumed: the only launch is on the source account.
    expect(launch).toHaveBeenCalledOnce();
    expect(provider(launch, 0)?.config_dir).toBe(f.stores.accounts.get(f.ids.account).config_dir);
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
  });
});

describe('skip taken from the target account', () => {
  const fromTarget = { skip: 'target_account' } as const;

  it('turns skip on for a target that permits it, though the source ran with prompts', async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true });
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, false);
    await f.service.migrate(session.id, target.id, () => true, fromTarget);
    expect(provider(launch, 0)).toMatchObject({
      config_dir: target.config_dir,
      skip_permissions: true,
    });
    expect(f.service.get(session.id).skip_permissions).toBe(true);
  });

  it('runs with prompts on a target that has not opted in, though the source skipped them', async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true });
    f.stores.accounts.setSkipPermissionsDefault(f.ids.account, true);
    f.stores.sessions.setSkipPermissions(session.id, true);
    await f.service.migrate(session.id, target.id, () => true, fromTarget);
    expect(provider(launch, 0)).toMatchObject({ skip_permissions: false });
    expect(f.service.get(session.id).skip_permissions).toBe(false);
  });

  it('runs with prompts when the profile gate is closed, whatever the target opted into', async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true });
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: false });
    await f.service.migrate(session.id, target.id, () => true, fromTarget);
    expect(provider(launch, 0)).toMatchObject({ skip_permissions: false });
  });

  it("runs with prompts when the profile's neverSkip is on, though the target opted in", async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true });
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, false);
    f.stores.profiles.patchSettings(f.ids.profile, { peerLimits: { neverSkip: true } });
    await f.service.migrate(session.id, target.id, () => true, fromTarget);
    expect(provider(launch, 0)).toMatchObject({
      config_dir: target.config_dir,
      skip_permissions: false,
    });
    expect(f.service.get(session.id).skip_permissions).toBe(false);
  });

  it("turns a source's skip off when neverSkip is on, though the target opted in", async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true });
    f.stores.accounts.setSkipPermissionsDefault(f.ids.account, true);
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, true);
    f.stores.profiles.patchSettings(f.ids.profile, { peerLimits: { neverSkip: true } });
    await f.service.migrate(session.id, target.id, () => true, fromTarget);
    expect(provider(launch, 0)).toMatchObject({
      config_dir: target.config_dir,
      skip_permissions: false,
    });
    expect(f.service.get(session.id).skip_permissions).toBe(false);
  });

  it('refuses before the stop when neverSkip would drop a skip the agent cannot take back', async () => {
    const { f, session, target, launch, adapter } = await setup({ targetTrusts: true });
    adapter.promptsRestoreRefusal = async () => 'The agent keeps running without prompts.';
    f.stores.accounts.setSkipPermissionsDefault(f.ids.account, true);
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, true);
    f.stores.profiles.patchSettings(f.ids.profile, { peerLimits: { neverSkip: true } });
    await expect(
      f.service.migrate(session.id, target.id, () => true, fromTarget),
    ).rejects.toMatchObject({ code: 'skip_downgrade_unsupported' });
    expect(f.service.kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      skip_permissions: true,
    });
  });

  it('leaves the skip the target launch wrote when that launch may have run', async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true });
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, false);
    // The guard called with no release is the legacy backend's signal that its
    // spawn may follow: a failure after it may have started the target.
    launch.mockImplementationOnce(async (_id, _build, options) => {
      options?.beforeLaunch?.(undefined as unknown as RuntimeSelectedRelease);
      throw new Error('lost after the spawn');
    });
    await expect(f.service.migrate(session.id, target.id, () => true, fromTarget)).rejects.toThrow(
      'lost after the spawn',
    );
    // No source resume follows a launch that may have run.
    expect(launch).toHaveBeenCalledOnce();
    expect(f.service.get(session.id).skip_permissions).toBe(true);
  });

  it('puts the source skip choice back when the target launch is refused', async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true });
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, false);
    launch.mockRejectedValueOnce(
      new ApiError(503, 'runtime_unavailable', 'No usable service manager.'),
    );
    await expect(
      f.service.migrate(session.id, target.id, () => true, fromTarget),
    ).rejects.toThrow();
    expect(provider(launch, 0)).toMatchObject({ skip_permissions: true });
    expect(provider(launch, 1)).toMatchObject({ skip_permissions: false });
    expect(f.service.get(session.id)).toMatchObject({
      account_id: f.ids.account,
      skip_permissions: false,
    });
  });
});

describe('the Windows check of the target launch', () => {
  interface Planned {
    launchOpts: { model?: string; effort?: string; skipPermissions: boolean };
    args: string[];
  }
  const plans = (f: ReturnType<typeof fixture>) => {
    const service = f.service as unknown as {
      checkWindowsResume(...args: unknown[]): void;
      resumeLaunch(...args: unknown[]): Planned;
    };
    const check = vi.spyOn(service, 'checkWindowsResume');
    const plan = vi.spyOn(service, 'resumeLaunch');
    return { check, plan };
  };

  it("plans the move's pair and the target's skip before anything is stored", async () => {
    const { f, session, target, launch } = await setup({ targetTrusts: true, platform: 'win32' });
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, false);
    const { check, plan } = plans(f);
    await f.service.migrate(session.id, target.id, () => true, {
      launchOptions: { model: 'opus', effort: 'high' },
      skip: 'target_account',
    });
    expect(check).toHaveBeenCalledOnce();
    expect(check.mock.calls[0]![5]).toEqual({
      choice: { model: 'opus', effort: 'high' },
      skip: true,
    });
    // The first plan is the check's, made while the row still holds the old pair.
    const planned = plan.mock.results[0]!.value as Planned;
    expect(planned.launchOpts).toMatchObject({
      model: 'opus',
      effort: 'high',
      skipPermissions: true,
    });
    expect(launch).toHaveBeenCalledOnce();
  });

  it("plans prompts when the profile's neverSkip is on", async () => {
    const { f, session, target } = await setup({ targetTrusts: true, platform: 'win32' });
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.profiles.patchSettings(f.ids.profile, { peerLimits: { neverSkip: true } });
    const { check, plan } = plans(f);
    await f.service.migrate(session.id, target.id, () => true, { skip: 'target_account' });
    expect(check.mock.calls[0]![5]).toEqual({ skip: false });
    expect((plan.mock.results[0]!.value as Planned).launchOpts.skipPermissions).toBe(false);
  });
});

describe('a migration without the options', () => {
  it('carries trust, keeps the stored pair and the session skip choice as today', async () => {
    const { f, session, target, launch, carry } = await setup();
    f.stores.accounts.setSkipPermissionsDefault(target.id, true);
    f.stores.sessions.setSkipPermissions(session.id, false);
    await f.service.migrate(session.id, target.id);
    expect(carry).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
    expect(provider(launch, 0)).toMatchObject({
      config_dir: target.config_dir,
      skip_permissions: false,
      model: 'sonnet',
      effort: 'low',
    });
    expect(f.service.get(session.id)).toMatchObject({
      account_id: target.id,
      agent_model: 'sonnet',
      agent_effort: 'low',
      skip_permissions: false,
    });
  });
});

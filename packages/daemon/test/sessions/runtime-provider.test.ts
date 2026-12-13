import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * K23: an agent added after runtime releases began listing their providers
 * (Antigravity) launches only on a selected release that names it. An older
 * owner has no such adapter and would fail after the launch intent was
 * written, so the check runs before anything exists, as `accountEnv` does.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

function setup(listed = true) {
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    ...(listed ? { runtimeProviderListed: true as const } : {}),
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_session, _command, opts = {}) => {
    opts.beforeIntent?.();
  });
  const providerListed = vi.fn((_id: string) => true);
  const f = fixture({
    adapter,
    runtimeLauncher: {
      launch,
      providerListed,
      accountEnvSupported: () => true,
      launchOptionsSupported: () => true,
      freshRefsSupported: () => true,
    } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const create = () =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
    });
  return { f, adapter, launch, providerListed, create };
}

const refused = { status: 409, code: 'agent_runtime_unsupported' };

describe('an agent the selected runtime release must list (K23)', () => {
  it('asks the launcher to check the release it pins for this provider', async () => {
    const { adapter, launch, providerListed, create } = setup();
    await create();
    expect(providerListed).toHaveBeenCalledWith(adapter.id);
    expect(launch.mock.calls[0]![2]).toMatchObject({ listedProvider: adapter.id });
  });

  it('refuses to create one before anything exists when the release does not list it', async () => {
    const { f, launch, providerListed, create } = setup();
    providerListed.mockReturnValue(false);
    const before = f.stores.sessions.list().length;
    await expect(create()).rejects.toMatchObject(refused);
    expect(f.stores.sessions.list()).toHaveLength(before);
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses to resume one once the selected release does not list it, and changes nothing', async () => {
    const { f, launch, providerListed, create } = setup();
    const session = await create();
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(session.id, 'exited');
    const events = f.stores.events.list(session.id).length;
    // The runtime selector was rolled back to a release from before K23.
    providerListed.mockReturnValue(false);
    await expect(f.service.resume(session.id)).rejects.toMatchObject(refused);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(f.service.get(session.id)).toMatchObject({
      status: 'exited',
      agent_session_ref: 'exact-ref',
    });
    expect(f.stores.events.list(session.id)).toHaveLength(events);
  });

  it('leaves an agent every release has alone', async () => {
    const { launch, providerListed, create } = setup(false);
    await create();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0]![2]).not.toHaveProperty('listedProvider');
    expect(providerListed).not.toHaveBeenCalled();
  });
});

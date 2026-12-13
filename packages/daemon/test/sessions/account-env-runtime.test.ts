import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * K22 review: the owner, not the daemon, sets an agent's account environment
 * and takes out the adapter's `unsetEnv`. A runtime release from before K22
 * would launch Gemini CLI without `GEMINI_FORCE_FILE_STORAGE` (so every account
 * shares one keychain entry) and with any inherited key. An agent that takes
 * variables out therefore needs a selected release that declares
 * `accountEnv: 1`, checked before anything is written, as a stored model is.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

function setup(options: { unsetEnv?: readonly string[] } = {}) {
  const { unsetEnv = ['FAKE_API_KEY'] } = options;
  const adapter: AgentAdapter = { ...fakeAdapter(), unsetEnv };
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_session, _command, opts = {}) => {
    opts.beforeIntent?.();
  });
  const accountEnvSupported = vi.fn(() => true);
  const f = fixture({
    adapter,
    runtimeLauncher: {
      launch,
      accountEnvSupported,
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
  return { f, launch, accountEnvSupported, create };
}

const refused = { status: 409, code: 'account_env_unsupported' };

describe('an agent whose isolation the owner sets (K22 review)', () => {
  it('asks the launcher to check the release it pins', async () => {
    const { launch, create } = setup();
    await create();
    expect(launch.mock.calls[0]![2]).toMatchObject({ accountEnv: true });
  });

  it('refuses to create one before anything exists when the release lacks accountEnv', async () => {
    const { f, launch, accountEnvSupported, create } = setup();
    accountEnvSupported.mockReturnValue(false);
    const before = f.stores.sessions.list().length;
    await expect(create()).rejects.toMatchObject(refused);
    expect(f.stores.sessions.list()).toHaveLength(before);
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses to resume one once the selected release lacks accountEnv, and changes nothing', async () => {
    const { f, launch, accountEnvSupported, create } = setup();
    const session = await create();
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(session.id, 'exited');
    const events = f.stores.events.list(session.id).length;
    // The runtime selector was rolled back to a release from before K22.
    accountEnvSupported.mockReturnValue(false);
    await expect(f.service.resume(session.id)).rejects.toMatchObject(refused);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(f.service.get(session.id)).toMatchObject({
      status: 'exited',
      agent_session_ref: 'exact-ref',
    });
    expect(f.stores.events.list(session.id)).toHaveLength(events);
    accountEnvSupported.mockReturnValue(true);
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[1]![2]).toMatchObject({ accountEnv: true });
  });

  it('leaves an agent that takes nothing out alone', async () => {
    const { launch, accountEnvSupported, create } = setup({ unsetEnv: [] });
    accountEnvSupported.mockReturnValue(false);
    await create();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0]![2]).not.toHaveProperty('accountEnv');
    expect(accountEnvSupported).not.toHaveBeenCalled();
  });
});

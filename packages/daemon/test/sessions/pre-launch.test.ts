import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, SharedApplyContext } from '../../src/agents/adapter.js';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { AccountPreLaunch } from '../../src/sessions/pre-launch.js';
import type { NoticeEvent } from '../../src/sessions/service.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

type Step = ['floor', string, number] | ['apply', string, boolean] | ['launch', string];

const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

/**
 * The fake agent with a retention floor and shared config hooks that record
 * when they run, launched through a fake independent launcher that records
 * each dispatch. `floor` and `apply` replace the hooks' bodies.
 */
function setup(
  hooks: {
    floor?: (configDir: string) => void;
    apply?: (configDir: string) => void;
    launchSettings?: () => void;
  } = {},
) {
  const steps: Step[] = [];
  /** Each per-launch settings call: config dir, launch directory, setting on. */
  const launches: Array<[string, string, boolean]> = [];
  const launch = vi.fn<RuntimeLauncher['launch']>(async (sessionId) => {
    steps.push(['launch', sessionId]);
  });
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    migrateSession: async () => {},
    applyTranscriptRetention: (account, days) => {
      hooks.floor?.(account.config_dir);
      steps.push(['floor', account.config_dir, days]);
    },
    sharedConfig: {
      seed: () => {},
      apply: (account, _sharedDir, context?: SharedApplyContext) => {
        hooks.apply?.(account.config_dir);
        steps.push(['apply', account.config_dir, context?.accountIdle === true]);
        return { items: [] };
      },
      compare: () => ({ items: [] }),
      adopt: () => null,
      reset: () => null,
      launchSettings: async (account, launch) => {
        hooks.launchSettings?.();
        launches.push([account.config_dir, launch.launchDir, launch.sharedDir !== null]);
      },
    },
  };
  const f = fixture({ adapter, runtimeLauncher: { launch } as unknown as RuntimeLauncher });
  fixtures.push(f);
  f.stores.profiles.patchSettings(f.ids.profile, {
    sharedAgentConfig: true,
    transcriptRetentionDays: 4000,
  });
  const notices: NoticeEvent[] = [];
  f.service.on('notice', (notice: NoticeEvent) => notices.push(notice));
  const account = f.stores.accounts.get(f.ids.account);
  const addAccount = (label: string) => {
    const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', label);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'creds.json'), '{}');
    return f.stores.accounts.create({
      profile_id: f.ids.profile,
      agent_type: 'fake',
      label,
      config_dir: dir,
      skip_permissions_default: false,
    });
  };
  const create = (accountId = account.id, title = 'work') =>
    f.service.create({
      project_id: f.ids.project,
      account_id: accountId,
      title,
      separate_branch: false,
      separate_worktree: false,
    });
  /** A session that is not live any more, ready to resume or migrate. */
  const exited = async () => {
    const session = await create();
    f.stores.sessions.setStatus(session.id, 'exited');
    steps.length = 0;
    launch.mockClear();
    return session;
  };
  return { f, steps, launches, launch, notices, account, addAccount, create, exited };
}

describe('pre-launch apply', () => {
  it('raises the floor and applies shared config before create dispatches the launch', async () => {
    const { steps, account, create } = setup();
    const session = await create();
    expect(steps).toEqual([
      ['floor', account.config_dir, 4000],
      ['apply', account.config_dir, true],
      ['launch', session.id],
    ]);
  });

  it('applies before resume dispatches the launch', async () => {
    const { f, steps, account, exited } = setup();
    const session = await exited();
    await f.service.resume(session.id);
    expect(steps).toEqual([
      ['floor', account.config_dir, 4000],
      ['apply', account.config_dir, true],
      ['launch', session.id],
    ]);
  });

  it('applies to the target account before migrate dispatches the launch', async () => {
    const { f, steps, addAccount, exited } = setup();
    const target = addAccount('work');
    const session = await exited();
    await f.service.migrate(session.id, target.id);
    expect(f.service.get(session.id).account_id).toBe(target.id);
    expect(steps).toEqual([
      ['floor', target.config_dir, 4000],
      ['apply', target.config_dir, true],
      ['launch', session.id],
    ]);
  });

  it('skips the shared config apply while the setting is off and still raises the floor', async () => {
    const { f, steps, account, create } = setup();
    f.stores.profiles.patchSettings(f.ids.profile, { sharedAgentConfig: false });
    const session = await create();
    expect(steps).toEqual([
      ['floor', account.config_dir, 4000],
      ['launch', session.id],
    ]);
  });

  it('launches after a failed shared config apply and raises one notice', async () => {
    const { steps, launch, notices, create } = setup({
      apply: () => {
        throw new Error('/somewhere/puddle-shared.json: corrupt');
      },
    });
    const session = await create();
    expect(launch).toHaveBeenCalledOnce();
    expect(steps.map(([step]) => step)).toEqual(['floor', 'launch']);
    expect(notices).toEqual([
      expect.objectContaining({
        level: 'warning',
        title: 'Shared agent config not applied',
        session: session.id,
        detail: expect.stringContaining('corrupt'),
      }),
    ]);
  });

  it('raises the create notice only once the session row exists', async () => {
    const { f, notices, create } = setup({
      apply: () => {
        throw new Error('/somewhere/puddle-shared.json: corrupt');
      },
    });
    const rowAtNotice: boolean[] = [];
    f.service.on('notice', (notice: NoticeEvent) => {
      rowAtNotice.push(f.stores.sessions.list().some(({ id }) => id === notice.session));
    });
    await create();
    expect(notices).toHaveLength(1);
    expect(rowAtNotice).toEqual([true]);
  });

  it('raises no notice when create fails after a failed shared config apply', async () => {
    const { f, launch, notices, create } = setup({
      apply: () => {
        throw new Error('/somewhere/puddle-shared.json: corrupt');
      },
    });
    vi.spyOn(f.stores.sessions, 'create').mockImplementation(() => {
      throw new Error('placement insert failed');
    });
    await expect(create()).rejects.toThrow('placement insert failed');
    expect(launch).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it('refuses create when the floor cannot be confirmed, before any placement or launch', async () => {
    const { f, steps, launch, create } = setup({
      floor: () => {
        throw new Error('settings.json: corrupt');
      },
    });
    const before = f.stores.sessions.list();
    await expect(create()).rejects.toMatchObject({ status: 409, code: 'retention_unconfirmed' });
    expect(launch).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
    expect(f.stores.sessions.list()).toEqual(before);
  });

  it('refuses resume when the floor cannot be confirmed and leaves the session as it was', async () => {
    let broken = false;
    const { f, launch, exited } = setup({
      floor: () => {
        if (broken) throw new Error('settings.json: corrupt');
      },
    });
    const session = await exited();
    broken = true;
    await expect(f.service.resume(session.id)).rejects.toMatchObject({
      status: 409,
      code: 'retention_unconfirmed',
    });
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id).status).toBe('exited');
  });

  it('refuses migrate before anything changes when the target floor cannot be confirmed', async () => {
    const { f, launch, account, addAccount, exited } = setup({
      floor: (dir) => {
        if (dir.endsWith('work')) throw new Error('settings.json: corrupt');
      },
    });
    const target = addAccount('work');
    const session = await exited();
    await expect(f.service.migrate(session.id, target.id)).rejects.toMatchObject({
      status: 409,
      code: 'retention_unconfirmed',
    });
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id).account_id).toBe(account.id);
    expect(f.stores.events.list(session.id).map(({ type }) => type)).not.toContain('migrated');
  });

  it('marks the account idle only when no other session on it is live', async () => {
    const { steps, addAccount, create } = setup();
    const other = addAccount('other');
    await create(undefined, 'first');
    await create(undefined, 'second');
    await create(other.id, 'third');
    expect(steps.filter(([step]) => step === 'apply').map((step) => step[2])).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('never calls the adapter for an account outside the profiles tree', async () => {
    const { f, steps } = setup();
    const outside = mkdtempSync(join(tmpdir(), 'puddle-foreign-'));
    const account = { ...f.stores.accounts.get(f.ids.account), config_dir: outside };
    const preLaunch = new AccountPreLaunch({
      paths: f.paths,
      profiles: f.stores.profiles,
      sessions: f.stores.sessions,
      sharedConfig: f.sharedConfig,
    });
    await expect(
      preLaunch.prepare('session', account, f.adapters.get('fake')),
    ).rejects.toMatchObject({ status: 409, code: 'retention_unconfirmed' });
    expect(steps).toEqual([]);
  });

  it('writes the per-launch settings for the repository on create and the worktree after', async () => {
    const { f, launches, addAccount, create } = setup();
    const target = addAccount('work');
    const session = await create();
    const worktree = f.service.get(session.id).worktree_path;
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id);
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.migrate(session.id, target.id);
    const account = f.stores.accounts.get(f.ids.account);
    expect(launches).toEqual([
      [account.config_dir, f.repoPath, true],
      [account.config_dir, worktree, true],
      [target.config_dir, worktree, true],
    ]);
  });

  it('still asks the adapter while the setting is off, so it can remove an earlier file', async () => {
    const { f, launches, create } = setup();
    f.stores.profiles.patchSettings(f.ids.profile, { sharedAgentConfig: false });
    await create();
    expect(launches.map(([, , on]) => on)).toEqual([false]);
  });

  it('launches after failed per-launch settings and raises one notice', async () => {
    const { launch, notices, create } = setup({
      launchSettings: () => {
        throw new Error('no memory folder for this repository');
      },
    });
    const session = await create();
    expect(launch).toHaveBeenCalledOnce();
    expect(notices).toEqual([
      expect.objectContaining({
        title: 'Shared agent config not applied',
        session: session.id,
        detail: expect.stringContaining('no memory folder'),
      }),
    ]);
  });

  it('counts a live runtime owner on the account as a live session', async () => {
    const { f, steps, exited } = setup();
    const session = await exited();
    const live = await f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      title: 'owner',
      separate_branch: false,
      separate_worktree: false,
    });
    // A row whose status lags behind its live owner still keeps the account busy.
    f.stores.sessions.setStatus(live.id, 'exited');
    vi.spyOn(f.stores.runtimes, 'live').mockReturnValue([
      { account_id: f.ids.account, active_session_id: live.id } as never,
    ]);
    steps.length = 0;
    await f.service.resume(session.id);
    expect(steps.find(([step]) => step === 'apply')?.[2]).toBe(false);
  });

  it("counts the launching session's own live owner, as a runtime restart has one", async () => {
    const { f, steps, account, exited } = setup();
    const session = await exited();
    vi.spyOn(f.stores.runtimes, 'live').mockReturnValue([
      { account_id: account.id, active_session_id: session.id } as never,
    ]);
    const preLaunch = new AccountPreLaunch({
      paths: f.paths,
      profiles: f.stores.profiles,
      sessions: f.stores.sessions,
      runtimes: f.stores.runtimes,
      sharedConfig: f.sharedConfig,
    });
    await preLaunch.prepare(session.id, account, f.adapters.get('fake'));
    expect(steps.find(([step]) => step === 'apply')?.[2]).toBe(false);
  });
});

describe('the history skill before a launch (M14a)', () => {
  /** A pre-launch step whose history skill call is recorded in the same step list. */
  function withSkill(options: { shared?: boolean; floor?: () => void } = {}) {
    const { f, steps, account } = setup(options.floor ? { floor: options.floor } : {});
    const order = steps as unknown as unknown[][];
    const account_ = vi.fn(async (target: { id: number }, opts?: { beforeLaunch?: boolean }) => {
      order.push(['skill', target.id, opts]);
    });
    const preLaunch = new AccountPreLaunch({
      paths: f.paths,
      profiles: f.stores.profiles,
      sessions: f.stores.sessions,
      ...(options.shared === false ? {} : { sharedConfig: f.sharedConfig }),
      historySkill: { account: account_ },
    });
    return { f, order, account, account_, preLaunch };
  }

  it('runs once with beforeLaunch, after the floor and before the shared config apply', async () => {
    const { f, order, account, account_, preLaunch } = withSkill();
    await preLaunch.prepare('session', account, f.adapters.get('fake'));
    expect(account_).toHaveBeenCalledExactlyOnceWith(account, { beforeLaunch: true });
    expect(order).toEqual([
      ['floor', account.config_dir, 4000],
      ['skill', account.id, { beforeLaunch: true }],
      ['apply', account.config_dir, true],
    ]);
  });

  it('still runs on a host with no shared config', async () => {
    const { f, order, account, account_, preLaunch } = withSkill({ shared: false });
    expect(await preLaunch.prepare('session', account, f.adapters.get('fake'))).toEqual({
      sharedConfigError: null,
    });
    expect(account_).toHaveBeenCalledExactlyOnceWith(account, { beforeLaunch: true });
    expect(order).toEqual([
      ['floor', account.config_dir, 4000],
      ['skill', account.id, { beforeLaunch: true }],
    ]);
  });

  it('runs nothing when the floor refuses the launch', async () => {
    const { f, account, account_, preLaunch } = withSkill({
      floor: () => {
        throw new Error('settings.json: corrupt');
      },
    });
    await expect(
      preLaunch.prepare('session', account, f.adapters.get('fake')),
    ).rejects.toMatchObject({ status: 409, code: 'retention_unconfirmed' });
    expect(account_).not.toHaveBeenCalled();
  });
});

describe('pre-launch apply with the Claude adapter', () => {
  /** A Claude account in the fixture's profile, with the real shared config manager. */
  function claude() {
    const f = fixture();
    fixtures.push(f);
    const dir = f.paths.accountConfigDir(f.ids.profile, 'claude-code', 'main');
    mkdirSync(dir, { recursive: true });
    const account = f.stores.accounts.create({
      profile_id: f.ids.profile,
      agent_type: 'claude-code',
      label: 'main',
      config_dir: dir,
      skip_permissions_default: false,
    });
    const adapters = new AdapterRegistry([claudeCode]);
    const sharedConfig = new ProfileSharedConfig({
      accounts: f.stores.accounts,
      adapters,
      profiles: f.stores.profiles,
      paths: f.paths,
      mutex: new KeyedMutex(),
    });
    const preLaunch = new AccountPreLaunch({
      paths: f.paths,
      profiles: f.stores.profiles,
      sessions: f.stores.sessions,
      runtimes: f.stores.runtimes,
      sharedConfig,
    });
    return { f, dir, account, sharedConfig, preLaunch };
  }

  it('writes the floor and the shared CLAUDE.md into the account', async () => {
    const { f, dir, account, sharedConfig, preLaunch } = claude();
    f.stores.profiles.patchSettings(f.ids.profile, {
      transcriptRetentionDays: 5000,
      sharedAgentConfig: true,
    });
    await sharedConfig.enable(f.ids.profile);
    const shared = join(f.paths.profileSharedDir(f.ids.profile, 'claude-code'), 'CLAUDE.md');
    writeFileSync(shared, '# rules edited after the last apply\n');
    const outcome = await preLaunch.prepare('session', account, claudeCode);
    expect(outcome).toEqual({ sharedConfigError: null });
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as {
      cleanupPeriodDays: number;
    };
    expect(settings.cleanupPeriodDays).toBe(5000);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe(
      '# rules edited after the last apply\n',
    );
  });

  it('gives a Claude launch the shared memory folder of its repository', async () => {
    const { f, dir, account, preLaunch } = claude();
    const session = '3e9f6a1e-2f4c-4d1a-9c55-6a1c0e9b2d3f';
    const file = join(dir, 'puddle-launch', `${session}.json`);
    f.stores.profiles.patchSettings(f.ids.profile, { sharedAgentConfig: true });
    const outcome = await preLaunch.prepare(session, account, claudeCode, f.repoPath);
    expect(outcome).toEqual({ sharedConfigError: null });
    const settings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(settings).toEqual({
      autoMemoryDirectory: expect.stringContaining(
        join(f.paths.profileSharedDir(f.ids.profile, 'claude-code'), 'memory'),
      ),
      cleanupPeriodDays: 3650,
    });
    f.stores.profiles.patchSettings(f.ids.profile, { sharedAgentConfig: false });
    await preLaunch.prepare(session, account, claudeCode, f.repoPath);
    expect(existsSync(file)).toBe(false);
  });

  it('refuses a corrupt settings.json and leaves it as it was', async () => {
    const { dir, account, preLaunch } = claude();
    writeFileSync(join(dir, 'settings.json'), '{ not json');
    await expect(preLaunch.prepare('session', account, claudeCode)).rejects.toMatchObject({
      status: 409,
      code: 'retention_unconfirmed',
    });
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{ not json');
  });

  it('merges shared MCP servers only while no other session on the account is live', async () => {
    const { f, dir, account, preLaunch } = claude();
    f.stores.profiles.patchSettings(f.ids.profile, { sharedAgentConfig: true });
    const shared = f.paths.profileSharedDir(f.ids.profile, 'claude-code');
    mkdirSync(shared, { recursive: true });
    const server = { type: 'stdio', command: 'docs-server', args: [] };
    writeFileSync(join(shared, 'mcp.json'), JSON.stringify({ mcpServers: { docs: server } }));
    writeFileSync(join(dir, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }));
    const servers = () =>
      (JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')) as { mcpServers?: unknown })
        .mcpServers;
    const live = vi
      .spyOn(f.stores.runtimes, 'live')
      .mockReturnValue([{ account_id: account.id, active_session_id: 'another-session' } as never]);
    await preLaunch.prepare('session', account, claudeCode);
    expect(servers()).toBeUndefined();
    live.mockReturnValue([]);
    await preLaunch.prepare('session', account, claudeCode);
    expect(servers()).toEqual({ docs: server });
  });

  it('reports a corrupt ledger without refusing the launch', async () => {
    const { f, dir, account, preLaunch } = claude();
    f.stores.profiles.patchSettings(f.ids.profile, { sharedAgentConfig: true });
    writeFileSync(join(dir, 'puddle-shared.json'), '{ not json');
    const outcome = await preLaunch.prepare('session', account, claudeCode);
    expect(outcome.sharedConfigError).toEqual(expect.any(String));
    expect(outcome.sharedConfigError).not.toContain('not json');
    expect(readFileSync(join(dir, 'puddle-shared.json'), 'utf8')).toBe('{ not json');
  });
});

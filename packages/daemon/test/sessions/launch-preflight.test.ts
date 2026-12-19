/**
 * The launch refusals that need no write, in one place (memory and history
 * M16a, contract C9 and V2): `SessionService.preflightLaunch` answers the same
 * code, status and message `create` throws for the same input, in the same
 * order, and with `recordLogin` false writes no row, no file and no account
 * setting. `create` calls it, so the two cannot drift. Every agent here is the
 * deterministic fake, every volume a probe answer, every clock injected.
 */
import Database from 'better-sqlite3';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StorageStatus } from '@puddle/shared';
import { LoginAnswers } from '../../src/agents/accounts/login-answers.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { clearBinaryCache } from '../../src/agents/binary.js';
import { AgentLaunchError } from '../../src/agents/launch-error.js';
import type { ApiError } from '../../src/http/errors.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import type { LaunchPreflightInput } from '../../src/sessions/launch-preflight.js';
import { StorageMonitor } from '../../src/storage/monitor.js';
import { disposeFixture, fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';

type Volume = StorageStatus['volumes'][number];

const open: Fixture[] = [];
afterEach(() => {
  for (const f of open.splice(0)) disposeFixture(f);
  clearBinaryCache();
});

interface Setup {
  adapter?: Partial<AgentAdapter>;
  accountEnv?: boolean;
  providerListed?: boolean;
  platform?: NodeJS.Platform;
  /** Makes reading `launchOptions` throw a TypeError, as a broken adapter might. */
  brokenLaunchOptions?: boolean;
}

function setup(options: Setup = {}) {
  clearBinaryCache();
  let now = 1_000_000;
  const checks = vi.fn(async (account: { config_dir: string }) =>
    readdirSync(account.config_dir).includes('creds.json'),
  );
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    checkLoggedIn: checks,
    ...options.adapter,
  } as AgentAdapter;
  if (options.brokenLaunchOptions)
    Object.defineProperty(adapter, 'launchOptions', {
      get() {
        throw new TypeError('broken adapter');
      },
    });
  // Each config volume answer is set per test. Every other path is fine.
  const volumes = new Map<string, Volume['level']>();
  const probe = vi.fn(async (path: string): Promise<Volume> => ({
    path,
    available_bytes: volumes.get(path) === 'unknown' ? null : 10 * 1024 ** 3,
    available_inodes: null,
    level: volumes.get(path) ?? 'ok',
  }));
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_session, _command, opts = {}) => {
    opts.beforeIntent?.();
  });
  const f = fixture({
    adapter,
    platform: options.platform ?? 'win32',
    storage: new StorageMonitor(() => [], probe),
    loginAnswers: new LoginAnswers({ now: () => now }),
    runtimeLauncher: {
      launch,
      accountEnvSupported: () => options.accountEnv ?? true,
      providerListed: () => options.providerListed ?? true,
      launchOptionsSupported: () => true,
      freshRefsSupported: () => true,
    } as unknown as RuntimeLauncher,
  });
  open.push(f);
  f.stores.accounts.setLoggedIn(f.ids.account, true);
  const account = f.stores.accounts.get(f.ids.account);
  return {
    f,
    account,
    checks,
    probe,
    volumes,
    launch,
    advance: (ms: number) => (now += ms),
    input: (more: Partial<LaunchPreflightInput> = {}): LaunchPreflightInput => ({
      profileId: f.ids.profile,
      accountId: account.id,
      prompts: () => [''],
      ...more,
    }),
  };
}

type Made = ReturnType<typeof setup>;

/** What `create` throws for the same launch, from a chat project so its prompt goes alone. */
async function createRefusal(t: Made, more: Record<string, unknown> = {}) {
  const repo = t.f.stores.repos.create({
    path: join(t.f.paths.home, `chat-${Math.random().toString(36).slice(2)}`),
    default_base_branch: '',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = t.f.stores.projects.create(
    { profile_id: t.f.ids.profile, repo_id: repo.id, name: `chat ${repo.id}` },
    'chat',
  );
  return t.f.service
    .create({ project_id: project.id, account_id: t.account.id, ...more } as never)
    .then(
      () => null,
      (error: unknown) => error as ApiError,
    );
}

/** Rows, account fields and files a preflight must leave as they were. */
function written(t: Made) {
  const db = new Database(t.f.paths.dbFile, { readonly: true });
  try {
    const count = (table: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const config = t.account.config_dir;
    return {
      sessions: count('sessions'),
      events: count('events'),
      projects: count('projects'),
      account: t.f.stores.accounts.get(t.account.id),
      worktrees: readdirSync(t.f.paths.worktreesDir).sort(),
      config: readdirSync(config, { recursive: true, encoding: 'utf8' })
        .sort()
        .map((name) => {
          const path = join(config, name);
          let text: string | null = null;
          try {
            text = readFileSync(path, 'utf8');
          } catch {
            // A folder.
          }
          return [name, text];
        }),
    };
  } finally {
    db.close();
  }
}

const BUDGET_PLUS_ONE = 'x'.repeat(24_001);

/** Each refusal case: the setup, how to provoke it and the input fields both take. */
const CASES: {
  name: string;
  code: string;
  setup?: Setup;
  arrange?: (t: Made) => void;
  preflight?: Partial<LaunchPreflightInput>;
  create?: Record<string, unknown>;
}[] = [
  {
    name: 'an unknown account',
    code: 'not_found',
    preflight: { accountId: 99_999 },
    create: { account_id: 99_999 },
  },
  {
    name: 'a critical config volume',
    code: 'storage_full',
    arrange: (t) => t.volumes.set(t.account.config_dir, 'critical'),
  },
  {
    name: 'an unknown config volume',
    code: 'storage_unavailable',
    arrange: (t) => t.volumes.set(t.account.config_dir, 'unknown'),
  },
  {
    name: 'an account of another profile',
    code: 'foreign_account',
    arrange: (t) => {
      const other = t.f.stores.profiles.create({ name: 'bob', branch_prefix: 'bob/' });
      t.f.stores.projects.create({ profile_id: other.id, repo_id: t.f.ids.repo, name: 'bobs' });
      const project = t.f.stores.projects.list(other.id)[0]!;
      // The account stays in alice's profile, the launch is for bob's.
      Object.assign(t, { foreignProfile: other.id, foreignProject: project.id });
    },
  },
  {
    name: 'an unsupported launch option',
    code: 'launch_options_unsupported',
    setup: { adapter: { launchOptions: undefined } },
    preflight: { model: 'sonnet' },
    create: { model: 'sonnet' },
  },
  {
    name: 'an account environment the runtime cannot set',
    code: 'account_env_unsupported',
    setup: { adapter: { unsetEnv: ['FAKE_API_KEY'] }, accountEnv: false },
  },
  {
    name: 'a provider the runtime does not list',
    code: 'agent_runtime_unsupported',
    setup: { adapter: { runtimeProviderListed: true }, providerListed: false },
  },
  {
    name: 'a missing binary',
    code: 'agent_not_installed',
    setup: { adapter: { binary: 'puddle-no-such-agent-binary' } },
  },
  {
    name: 'a logged out account',
    code: 'account_logged_out',
    arrange: (t) => rmSync(join(t.account.config_dir, 'creds.json')),
  },
  {
    name: 'a check that throws',
    code: 'account_logged_out',
    setup: {
      adapter: {
        checkLoggedIn: async () => {
          throw new Error('no answer');
        },
      },
    },
  },
  {
    name: 'a launch error from the check',
    code: 'agent_launch_failed',
    setup: {
      adapter: {
        checkLoggedIn: async () => {
          throw new AgentLaunchError('The agent is too old to ask.');
        },
      },
    },
  },
  {
    name: 'a refused skip',
    code: 'skip_permissions_denied',
    preflight: { skipPermissions: true },
    create: { skip_permissions: true },
  },
  {
    name: 'a prompt past the Windows budget',
    code: 'prompt_too_long',
    preflight: { prompts: () => [BUDGET_PLUS_ONE] },
    create: { prompt: BUDGET_PLUS_ONE },
  },
];

describe('SessionService.preflightLaunch', () => {
  for (const c of CASES) {
    it(`answers what create throws, and writes nothing: ${c.name}`, async () => {
      const t = setup(c.setup);
      c.arrange?.(t);
      const foreign = (t as unknown as { foreignProfile?: string }).foreignProfile;
      const before = written(t);
      const answer = await t.f.service.preflightLaunch(
        t.input({ ...(foreign ? { profileId: foreign } : {}), ...c.preflight }),
      );
      expect(written(t)).toEqual(before);
      expect(answer.ok).toBe(false);
      if (answer.ok) return;
      expect(answer.code).toBe(c.code);

      const thrown = foreign
        ? await t.f.service
            .create({
              project_id: (t as unknown as { foreignProject: string }).foreignProject,
              account_id: t.account.id,
            })
            .then(
              () => null,
              (error: unknown) => error as ApiError,
            )
        : await createRefusal(t, c.create);
      expect(thrown).not.toBeNull();
      expect({ code: answer.code, status: answer.status, message: answer.message }).toEqual({
        code: thrown!.code,
        status: thrown!.status,
        message: thrown!.message,
      });
      expect(answer.details).toEqual(thrown!.details);
      if (answer.details === undefined) expect('details' in answer).toBe(false);
    });
  }

  it('checks the binary before the skip, and the config volume before the profile', async () => {
    const t = setup({ adapter: { binary: 'puddle-no-such-agent-binary' } });
    const missing = await t.f.service.preflightLaunch(t.input({ skipPermissions: true }));
    expect(missing).toMatchObject({ ok: false, code: 'agent_not_installed' });

    const u = setup();
    u.volumes.set(u.account.config_dir, 'critical');
    const other = u.f.stores.profiles.create({ name: 'carol', branch_prefix: 'carol/' });
    const full = await u.f.service.preflightLaunch(u.input({ profileId: other.id }));
    expect(full).toMatchObject({ ok: false, code: 'storage_full' });
  });

  it('answers ok with what create launches with, and writes nothing', async () => {
    const t = setup({ adapter: { launchOptions: { models: [], efforts: [] } as never } });
    const before = written(t);
    const answer = await t.f.service.preflightLaunch(t.input({ model: 'sonnet' }));
    expect(answer).toMatchObject({
      ok: true,
      skip: false,
      launchChoice: { model: 'sonnet', effort: null },
    });
    if (!answer.ok) return;
    expect(answer.account.id).toBe(t.account.id);
    expect(answer.adapter.id).toBe('fake');
    expect(written(t)).toEqual(before);
  });

  it('leaves the stored flag on a false answer, which create then clears', async () => {
    const t = setup();
    rmSync(join(t.account.config_dir, 'creds.json'));
    const answer = await t.f.service.preflightLaunch(t.input());
    expect(answer).toMatchObject({
      ok: false,
      code: 'account_logged_out',
      details: { login: 'logged_out' },
    });
    expect(t.f.stores.accounts.get(t.account.id).logged_in).toBe(true);

    await expect(
      t.f.service.create({ project_id: t.f.ids.project, account_id: t.account.id }),
    ).rejects.toMatchObject({ code: 'account_logged_out' });
    expect(t.f.stores.accounts.get(t.account.id).logged_in).toBe(false);
  });

  it('says unanswered for a check that throws', async () => {
    const t = setup({
      adapter: {
        checkLoggedIn: async () => {
          throw new Error('no answer');
        },
      },
    });
    expect(await t.f.service.preflightLaunch(t.input())).toMatchObject({
      ok: false,
      code: 'account_logged_out',
      details: { login: 'unanswered' },
    });
  });

  it('reuses a positive answer for 60 s and checks again at 60 s', async () => {
    const t = setup();
    expect((await t.f.service.preflightLaunch(t.input())).ok).toBe(true);
    t.advance(59_999);
    expect((await t.f.service.preflightLaunch(t.input())).ok).toBe(true);
    expect(t.checks).toHaveBeenCalledTimes(1);
    t.advance(1);
    expect((await t.f.service.preflightLaunch(t.input())).ok).toBe(true);
    expect(t.checks).toHaveBeenCalledTimes(2);
  });

  it('rejects an unexpected failure instead of answering', async () => {
    const t = setup({ brokenLaunchOptions: true });
    await expect(t.f.service.preflightLaunch(t.input({ model: 'sonnet' }))).rejects.toThrow(
      'broken adapter',
    );
  });
});

describe('SessionService.create and the preflight', () => {
  it('calls it once per agent create with recordLogin, and never for a terminal', async () => {
    const t = setup({ platform: process.platform });
    const spy = vi.spyOn(t.f.service, 'preflightLaunch');
    await t.f.service.create({
      project_id: t.f.ids.project,
      account_id: t.account.id,
      separate_branch: false,
      separate_worktree: false,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({
      profileId: t.f.ids.profile,
      accountId: t.account.id,
      agentMode: 'interactive',
      recordLogin: true,
    });
    spy.mockClear();
    await t.f.service.create({ project_id: t.f.ids.project, kind: 'terminal' });
    expect(spy).not.toHaveBeenCalled();
  });
});

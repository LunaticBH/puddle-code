import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSchema, type Account, type Profile } from '@puddle/shared';
import { LoginAnswers } from '../../src/agents/accounts/login-answers.js';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError } from '../../src/http/errors.js';
import {
  accountRoutes,
  assertAccountLabelFits,
  clearAccountConfigDir,
} from '../../src/http/routes/accounts.js';
import { planPtySpawn } from '../../src/pty/pty-spawn.js';
import { ConversationCatalogue } from '../../src/sessions/conversation-catalogue.js';
import type { ConversationShare } from '../../src/sessions/conversation-share.js';
import { startDaemon, type RunningDaemon } from '../helpers/authorised-daemon.js';
import { fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * An account's config directory holds its agent login, settings and
 * conversation links (SPEC §2: every account gets a fresh, puddle-owned
 * directory). Creating an account must never write into, adopt, or clean up a
 * directory that belongs to another account.
 */

let fx: Fixture;
let app: Hono;
let catalogue: ConversationCatalogue;

beforeAll(() => {
  fx = fixture();
  catalogue = new ConversationCatalogue({
    ...fx.stores,
    adapters: fx.adapters,
    worktrees: fx.worktrees,
  });
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route('/api/accounts', accountRoutes({ ...fx.stores, ...fx, catalogue }));
});

afterAll(async () => {
  await catalogue.dispose();
});

function request(method: string, path: string, body: unknown) {
  return app.request(`/api/accounts${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function create(label: string, extra: Record<string, unknown> = {}): Promise<Response> {
  return request('POST', '', { profile_id: fx.ids.profile, agent_type: 'fake', label, ...extra });
}

async function created(label: string): Promise<Account> {
  const response = await create(label);
  expect(response.status).toBe(201);
  return accountSchema.parse(await response.json());
}

describe('account config directories', () => {
  it('refuses a duplicate label without touching the existing account directory', async () => {
    const work = await created('work');
    const marker = join(work.config_dir, 'creds.json');
    writeFileSync(marker, 'work login');

    const duplicate = await create('work');
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe(
      'account_exists',
    );
    // The 409 must not clean up a directory this request did not create.
    expect(readFileSync(marker, 'utf8')).toBe('work login');

    // An import under the same label must not copy over the existing login either.
    const source = mkdtempSync(join(tmpdir(), 'puddle-import-source-'));
    writeFileSync(join(source, 'creds.json'), 'imported login');
    const imported = await create('work', { import_dir: source });
    expect(imported.status).toBe(409);
    expect(readFileSync(marker, 'utf8')).toBe('work login');
    expect(fx.stores.accounts.get(work.id).config_dir).toBe(work.config_dir);
  });

  it('gives a new account its own directory when a renamed account kept the old one', async () => {
    const first = await created('shared-name');
    const marker = join(first.config_dir, 'creds.json');
    writeFileSync(marker, 'first login');
    const renamed = await request('PATCH', `/${first.id}`, { label: 'renamed-away' });
    expect(renamed.status).toBe(200);
    // A rename moves only the label; the directory stays put.
    expect(accountSchema.parse(await renamed.json()).config_dir).toBe(first.config_dir);

    const second = await created('shared-name');
    expect(second.label).toBe('shared-name');
    expect(resolve(second.config_dir)).not.toBe(resolve(first.config_dir));
    expect(readFileSync(marker, 'utf8')).toBe('first login');

    // Every account in the profile still owns a distinct directory.
    const dirs = fx.stores.accounts.list(fx.ids.profile).map((a) => resolve(a.config_dir));
    expect(new Set(dirs).size).toBe(dirs.length);
  });
});

describe('transcript retention floor at account creation', () => {
  /**
   * The shared conversation store is linked into a new account by
   * backfillAccount, and Claude's sweep in that account would delete the
   * shared transcripts. So the floor must already be on disk when the link
   * appears, for a fresh directory and for an import alike.
   */
  function claudeApp(seen: Array<number | undefined>, adapter: AgentAdapter = claudeCode) {
    const share = {
      backfillAccount: async (account: Account) => {
        const settings = JSON.parse(
          readFileSync(join(account.config_dir, 'settings.json'), 'utf8'),
        ) as { cleanupPeriodDays?: number };
        seen.push(settings.cleanupPeriodDays);
      },
    } as unknown as ConversationShare;
    const routes = new Hono();
    routes.onError((err, c) =>
      c.json({ error: { message: String(err) } }, err instanceof ApiError ? 400 : 500),
    );
    routes.route(
      '/api/accounts',
      accountRoutes({
        ...fx.stores,
        ...fx,
        // The real catalogue only knows the fixture's adapters.
        catalogue: {
          reconcileWatchers: () => {},
          refreshProject: () => {},
        } as unknown as ConversationCatalogue,
        share,
        adapters: new AdapterRegistry([adapter]),
      }),
    );
    return (label: string, extra: Record<string, unknown> = {}) =>
      routes.request('/api/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          profile_id: fx.ids.profile,
          agent_type: adapter.id,
          label,
          ...extra,
        }),
      });
  }

  it("writes the profile's floor into a fresh directory before linking the store", async () => {
    fx.stores.profiles.patchSettings(fx.ids.profile, { transcriptRetentionDays: 4000 });
    const seen: Array<number | undefined> = [];
    const response = await claudeApp(seen)('retention-fresh');
    expect(response.status).toBe(201);
    expect(seen).toEqual([4000]);
  });

  it('raises a low value an imported directory brought along before linking the store', async () => {
    fx.stores.profiles.patchSettings(fx.ids.profile, { transcriptRetentionDays: 3650 });
    const source = mkdtempSync(join(tmpdir(), 'puddle-import-source-'));
    writeFileSync(join(source, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 14 }));
    const seen: Array<number | undefined> = [];
    const response = await claudeApp(seen)('retention-import', { import_dir: source });
    expect(response.status).toBe(201);
    expect(seen).toEqual([3650]);
    expect(JSON.parse(readFileSync(join(source, 'settings.json'), 'utf8'))).toEqual({
      cleanupPeriodDays: 14,
    });
  });

  it('refuses the account and removes only its own directory when the floor cannot be written', async () => {
    const seen: Array<number | undefined> = [];
    const adapter: AgentAdapter = {
      ...claudeCode,
      applyTranscriptRetention: () => {
        throw new Error('settings.json: not a valid JSON object');
      },
    };
    const response = await claudeApp(seen, adapter)('retention-broken');
    expect(response.status).toBe(500);
    expect(seen).toEqual([]);
    expect(fx.stores.accounts.list(fx.ids.profile).map((a) => a.label)).not.toContain(
      'retention-broken',
    );
    const dir = fx.paths.accountConfigDir(fx.ids.profile, 'claude-code', 'retention-broken');
    expect(existsSync(dir)).toBe(false);
  });
});

describe('transcript retention floor before the usage probe', () => {
  /**
   * `claude -p /usage` is a plain print-mode run, so it starts Claude's
   * transcript sweep too. A browser can ask for usage before the startup
   * reconcile reaches an account, so the route confirms the floor first.
   */
  /** Nothing read yet and nothing in flight. */
  const idle = {
    value: undefined,
    capturedAt: null,
    checkedAt: null,
    failed: false,
    fresh: false,
    running: false,
  };

  function usageApp(adapter: AgentAdapter) {
    const routes = new Hono();
    routes.route(
      '/api/accounts',
      accountRoutes({ ...fx.stores, ...fx, catalogue, adapters: new AdapterRegistry([adapter]) }),
    );
    return routes;
  }

  function loggedInClaude(label: string): Account {
    const dir = fx.paths.accountConfigDir(fx.ids.profile, 'claude-code', label);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 30 }));
    const account = fx.stores.accounts.create({
      profile_id: fx.ids.profile,
      agent_type: 'claude-code',
      label,
      config_dir: dir,
      skip_permissions_default: false,
    });
    fx.stores.accounts.setLoggedIn(account.id, true);
    return account;
  }

  it('raises the floor before asking the agent for usage', async () => {
    fx.stores.profiles.patchSettings(fx.ids.profile, { transcriptRetentionDays: 3650 });
    const account = loggedInClaude('usage-floor');
    const seen: unknown[] = [];
    const adapter: AgentAdapter = {
      ...claudeCode,
      usageStats: () => null,
      liveUsage: () => null,
      // The route asks for a background read (fork 66); the floor must already hold then.
      readSubscriptionUsage: (a, { refresh }) => {
        if (refresh) {
          const raw = readFileSync(join(a.config_dir, 'settings.json'), 'utf8');
          seen.push((JSON.parse(raw) as { cleanupPeriodDays?: unknown }).cleanupPeriodDays);
        }
        return { reading: idle, settled: null };
      },
    };
    const response = await usageApp(adapter).request(`/api/accounts/${account.id}/usage`);
    expect(response.status).toBe(200);
    expect(seen).toEqual([3650]);
  });

  it('skips the usage probe when the floor cannot be confirmed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const account = loggedInClaude('usage-broken');
      writeFileSync(join(account.config_dir, 'settings.json'), '{ not json');
      const probe = vi.fn(async () => []);
      const refreshes: boolean[] = [];
      const adapter: AgentAdapter = {
        ...claudeCode,
        usageStats: () => null,
        liveUsage: () => null,
        subscriptionUsage: probe,
        readSubscriptionUsage: (_a, { refresh }) => {
          refreshes.push(refresh);
          return { reading: idle, settled: null };
        },
      };
      const response = await usageApp(adapter).request(`/api/accounts/${account.id}/usage`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        subscription: unknown;
        subscription_state: unknown;
      };
      expect(body.subscription).toBeNull();
      expect(body.subscription_state).toBe('unavailable');
      expect(refreshes).toEqual([false]);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('shared profile config at account creation', () => {
  /**
   * A new account joins the profile's shared config at once (SPEC §5), after
   * the store is linked in, without waiting for the next startup reconcile.
   * A failure there never fails the creation: the account row is already saved.
   */
  function sharedApp(order: string[]) {
    const adapters = new AdapterRegistry([claudeCode]);
    const sharedConfig = new ProfileSharedConfig({
      ...fx.stores,
      adapters,
      paths: fx.paths,
      mutex: new KeyedMutex(),
    });
    const applyAccountLogged = sharedConfig.applyAccountLogged.bind(sharedConfig);
    sharedConfig.applyAccountLogged = async (account) => {
      order.push('shared-config');
      return applyAccountLogged(account);
    };
    const routes = new Hono();
    routes.route(
      '/api/accounts',
      accountRoutes({
        ...fx.stores,
        ...fx,
        catalogue: {
          reconcileWatchers: () => {},
          refreshProject: () => {},
        } as unknown as ConversationCatalogue,
        share: {
          backfillAccount: async () => {
            order.push('backfill');
          },
        } as unknown as ConversationShare,
        adapters,
        sharedConfig,
      }),
    );
    return (profileId: string, label: string) =>
      routes.request('/api/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profile_id: profileId, agent_type: 'claude-code', label }),
      });
  }

  function sharedProfile(name: string, on: boolean): string {
    const profile = fx.stores.profiles.create({ name, branch_prefix: '' });
    fx.stores.profiles.patchSettings(profile.id, { sharedAgentConfig: on });
    const dir = fx.paths.profileSharedDir(profile.id, 'claude-code');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'CLAUDE.md'), '# shared rules\n');
    return profile.id;
  }

  it('copies the shared CLAUDE.md into a new account after linking the store', async () => {
    const order: string[] = [];
    const profileId = sharedProfile('shared-on', true);
    const response = await sharedApp(order)(profileId, 'joined');
    expect(response.status).toBe(201);
    const account = accountSchema.parse(await response.json());
    expect(readFileSync(join(account.config_dir, 'CLAUDE.md'), 'utf8')).toBe('# shared rules\n');
    expect(order).toEqual(['backfill', 'shared-config']);
  });

  it('copies nothing while shared config is off', async () => {
    const profileId = sharedProfile('shared-off', false);
    const response = await sharedApp([])(profileId, 'alone');
    expect(response.status).toBe(201);
    const account = accountSchema.parse(await response.json());
    expect(existsSync(join(account.config_dir, 'CLAUDE.md'))).toBe(false);
  });

  it('still creates the account when the shared config cannot be applied', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const profile = fx.stores.profiles.create({ name: 'shared-broken', branch_prefix: '' });
      fx.stores.profiles.patchSettings(profile.id, { sharedAgentConfig: true });
      const outside = mkdtempSync(join(tmpdir(), 'puddle-shared-outside-'));
      mkdirSync(join(fx.paths.profilesDir, profile.id, 'shared'), { recursive: true });
      symlinkSync(outside, fx.paths.profileSharedDir(profile.id, 'claude-code'));
      const response = await sharedApp([])(profile.id, 'kept');
      expect(response.status).toBe(201);
      const account = accountSchema.parse(await response.json());
      expect(existsSync(join(account.config_dir, 'CLAUDE.md'))).toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`account ${account.id}`));
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the history skill at account creation and deletion (M14a)', () => {
  function skillApp(order: string[], settledGate?: Promise<void>) {
    const account = vi.fn(async (target: Account, options?: { beforeLaunch?: boolean }) => {
      order.push(`skill ${target.id} ${JSON.stringify(options ?? null)}`);
    });
    const settled = vi.fn(async (id: number) => {
      order.push(`settled ${id}`);
      await settledGate;
    });
    const routes = new Hono();
    routes.route(
      '/api/accounts',
      accountRoutes({
        ...fx.stores,
        ...fx,
        catalogue: {
          reconcileWatchers: () => order.push('watchers'),
          refreshProject: () => {},
        } as unknown as ConversationCatalogue,
        share: { backfillAccount: async () => {} } as unknown as ConversationShare,
        sharedConfig: {
          applyAccountLogged: async () => {
            order.push('shared-config');
            return null;
          },
        },
        historySkill: { account, settled },
      }),
    );
    const post = (body: Record<string, unknown>) =>
      routes.request('/api/accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profile_id: fx.ids.profile, agent_type: 'fake', ...body }),
      });
    return { account, settled, routes, post };
  }

  it('runs once for a created and an imported account, after shared config, with the stored row', async () => {
    const source = mkdtempSync(join(tmpdir(), 'puddle-import-skill-'));
    try {
      for (const body of [
        { label: 'skill-made' },
        { label: 'skill-imported', import_dir: source },
      ]) {
        const order: string[] = [];
        const { account, post } = skillApp(order);
        const response = await post(body);
        expect(response.status).toBe(201);
        const created = accountSchema.parse(await response.json());
        expect(account).toHaveBeenCalledOnce();
        expect(account.mock.calls[0]).toEqual([fx.stores.accounts.get(created.id)]);
        expect(order).toEqual(['shared-config', `skill ${created.id} null`, 'watchers']);
      }
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  });

  it('waits for the account lock to settle before removing the folder', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const order: string[] = [];
    const { settled, post, routes } = skillApp(order, gate);
    const created = accountSchema.parse(await (await post({ label: 'skill-deleted' })).json());
    const removal = routes.request(`/api/accounts/${created.id}`, { method: 'DELETE' });
    await vi.waitFor(() => expect(settled).toHaveBeenCalledExactlyOnceWith(created.id));
    await new Promise((resolve) => setImmediate(resolve));
    expect(existsSync(created.config_dir)).toBe(true);
    open();
    expect((await removal).status).toBe(204);
    expect(existsSync(created.config_dir)).toBe(false);
  });
});

describe('kept login answers on an account change', () => {
  it('clears the answer when the account is changed or removed', async () => {
    const answers = new LoginAnswers({ now: () => 1_000_000 });
    const changing = new Hono();
    changing.route(
      '/api/accounts',
      accountRoutes({
        ...fx.stores,
        ...fx,
        // Earlier cases leave Claude accounts this fixture's adapters do not know.
        catalogue: {
          reconcileWatchers: () => {},
          refreshProject: () => {},
        } as unknown as ConversationCatalogue,
        loginAnswers: answers,
      }),
    );
    const send = (method: string, path: string, body?: unknown) =>
      changing.request(`/api/accounts${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const made = await send('POST', '', {
      profile_id: fx.ids.profile,
      agent_type: 'fake',
      label: 'answered',
    });
    expect(made.status, await made.clone().text()).toBe(201);
    const account = accountSchema.parse(await made.json());
    const keep = async () => {
      await answers.check(fx.stores.accounts.get(account.id), 'launch', async () => true);
      expect(answers.fresh(account, ['launch'])).toBe(true);
    };

    await keep();
    expect((await send('PATCH', `/${account.id}`, { label: 'renamed' })).status).toBe(200);
    expect(answers.fresh(account, ['launch'])).toBe(false);

    await keep();
    const skip = await send('PATCH', `/${account.id}`, { skip_permissions_default: true });
    expect(skip.status).toBe(200);
    expect(answers.fresh(account, ['launch'])).toBe(false);

    await keep();
    expect((await send('DELETE', `/${account.id}`)).status).toBe(204);
    expect(answers.fresh(account, ['launch'])).toBe(false);
  });
});

describe('a sign-in check that does not answer on import (K21 review)', () => {
  it('creates the account and leaves its flag as created, instead of failing the request', async () => {
    const adapter: AgentAdapter = {
      ...fakeAdapter(),
      checkLoggedIn: async () => {
        throw new Error('the check did not answer');
      },
    };
    const routes = new Hono();
    routes.onError((err, c) =>
      c.json({ error: { message: String(err) } }, err instanceof ApiError ? 400 : 500),
    );
    routes.route(
      '/api/accounts',
      accountRoutes({
        ...fx.stores,
        ...fx,
        catalogue: {
          reconcileWatchers: () => {},
          refreshProject: () => {},
        } as unknown as ConversationCatalogue,
        adapters: new AdapterRegistry([adapter]),
      }),
    );
    const source = mkdtempSync(join(tmpdir(), 'puddle-import-source-'));
    writeFileSync(join(source, 'creds.json'), 'imported login');
    const response = await routes.request('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        profile_id: fx.ids.profile,
        agent_type: 'fake',
        label: 'import-unanswered',
        import_dir: source,
      }),
    });
    expect(response.status).toBe(201);
    expect(accountSchema.parse(await response.json()).logged_in).toBe(false);
  });
});

describe('one account per computer user (K23)', () => {
  const NOTE = 'This agent keeps one sign-in for this computer user.';

  function singleApp(adapter: AgentAdapter) {
    const routes = new Hono();
    routes.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code, message: err.message } }, err.status as 409)
        : c.json({ error: { code: 'internal', message: String(err) } }, 500),
    );
    routes.route(
      '/api/accounts',
      accountRoutes({
        ...fx.stores,
        ...fx,
        catalogue: {
          reconcileWatchers: () => {},
          refreshProject: () => {},
        } as unknown as ConversationCatalogue,
        adapters: new AdapterRegistry([adapter, fakeAdapter()]),
      }),
    );
    return {
      create: (profileId: string, label: string, agent = adapter.id) =>
        routes.request('/api/accounts', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ profile_id: profileId, agent_type: agent, label }),
        }),
      remove: (id: number) => routes.request(`/api/accounts/${id}`, { method: 'DELETE' }),
    };
  }

  function single(id: string, extra: Partial<AgentAdapter> = {}): AgentAdapter {
    return { ...fakeAdapter({ id }), singleAccountPerHost: { note: NOTE }, ...extra };
  }

  const ofAgent = (id: string) => fx.stores.accounts.list().filter((a) => a.agent_type === id);

  it('refuses a second account in another profile before touching the filesystem', async () => {
    const app = singleApp(single('single-a'));
    const other = fx.stores.profiles.create({ name: 'K23 other', branch_prefix: 'k23-other' });
    const first = await app.create(fx.ids.profile, 'mine');
    expect(first.status).toBe(201);
    const second = await app.create(other.id, 'theirs');
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: { code: 'single_account', message: NOTE } });
    // Nor a second one in the same profile, under another name.
    const again = await app.create(fx.ids.profile, 'another');
    expect(again.status).toBe(409);
    expect(ofAgent('single-a').map((a) => a.label)).toEqual(['mine']);
    expect(existsSync(fx.paths.accountConfigDir(other.id, 'single-a', 'theirs'))).toBe(false);
    expect(existsSync(fx.paths.accountConfigDir(fx.ids.profile, 'single-a', 'another'))).toBe(
      false,
    );
    // Other agents keep as many accounts as they like.
    expect((await app.create(fx.ids.profile, 'fake-one', 'fake')).status).toBe(201);
    expect((await app.create(other.id, 'fake-two', 'fake')).status).toBe(201);
  });

  it('refuses an account that another request created while this one prepared its folder', async () => {
    const other = fx.stores.profiles.create({ name: 'K23 race', branch_prefix: 'k23-race' });
    let competing = false;
    const adapter = single('single-b', {
      prepareConfigDir: () => {
        if (competing) return;
        competing = true;
        // What a concurrent request in another profile would have committed by now.
        fx.stores.accounts.create({
          profile_id: other.id,
          agent_type: 'single-b',
          label: 'first',
          config_dir: mkdtempSync(join(tmpdir(), 'puddle-k23-race-')),
          skip_permissions_default: false,
        });
      },
    });
    const response = await singleApp(adapter).create(fx.ids.profile, 'late');
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'single_account',
    );
    expect(ofAgent('single-b').map((a) => a.label)).toEqual(['first']);
    // Its own folder, made by this request, is removed again.
    expect(existsSync(fx.paths.accountConfigDir(fx.ids.profile, 'single-b', 'late'))).toBe(false);
  });

  it('takes a new account once the one there was is removed', async () => {
    const app = singleApp(single('single-c'));
    const first = accountSchema.parse(await (await app.create(fx.ids.profile, 'one')).json());
    expect((await app.remove(first.id)).status).toBe(204);
    expect((await app.create(fx.ids.profile, 'two')).status).toBe(201);
    expect(ofAgent('single-c').map((a) => a.label)).toEqual(['two']);
  });
});

describe('login watch routes (K21)', () => {
  function watched(adapter?: AgentAdapter) {
    const calls: string[] = [];
    const spawned: object[] = [];
    const commands: Array<{ file: string; args: string[] }> = [];
    const live = new Set<string>();
    const ptys = {
      has: (stream: string, term: string) => term === 'agent' && live.has(stream),
      spawn: (stream: string, _term: string, file: string, args: string[], opts: object) => {
        live.add(stream);
        calls.push(`spawn ${stream}`);
        spawned.push(opts);
        commands.push({ file, args });
      },
      killAll: (stream: string) => calls.push(`kill ${stream}`),
      forget: (stream: string) => calls.push(`retire ${stream}`),
    };
    const logins = {
      opened: vi.fn((account: Account) => void calls.push(`watch ${account.id}`)),
      closeLogin: vi.fn(async (_id: number) => ({
        logged_in: true,
        login_state: 'signed_in' as const,
        running: false,
      })),
      forget: vi.fn((id: number) => void calls.push(`forget ${id}`)),
      verify: vi.fn((_profile: string) => 2),
    };
    const routes = new Hono();
    routes.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code } }, err.status as 400)
        : c.json({ error: { code: 'internal', message: String(err) } }, 500),
    );
    const deps = {
      ...fx.stores,
      ...fx,
      ptys: ptys as unknown as Fixture['ptys'],
      catalogue: {
        reconcileWatchers: () => {},
        refreshProject: () => {},
      } as unknown as ConversationCatalogue,
      ...(adapter ? { adapters: new AdapterRegistry([adapter]) } : {}),
    };
    routes.route('/api/accounts', accountRoutes({ ...deps, logins }));
    const bare = new Hono();
    bare.route('/api/accounts', accountRoutes(deps));
    const send = (method: string, path: string, body?: unknown, app = routes) =>
      app.request(`/api/accounts${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    // Through the stub catalogue: earlier cases leave accounts the real one cannot read.
    const make = async (label: string) => {
      const made = await send('POST', '', {
        profile_id: fx.ids.profile,
        agent_type: 'fake',
        label,
      });
      expect(made.status, await made.clone().text()).toBe(201);
      return accountSchema.parse(await made.json());
    };
    return { calls, spawned, commands, live, logins, send, bare, make };
  }

  // Peer agents X53: Claude Code's agent view stays off in the sign-in
  // terminal's final environment, whatever the daemon's own environment says.
  it('starts a Claude Code login with its agent view off over the daemon environment', async () => {
    const NAME = 'CLAUDE_CODE_DISABLE_AGENT_VIEW';
    const fake = fakeAdapter();
    const w = watched({
      ...fake,
      env: (account) => ({ ...fake.env(account), ...claudeCode.env(account) }),
      ...(claudeCode.loginFolder ? { loginFolder: claudeCode.loginFolder } : {}),
      ...(claudeCode.unsetEnv ? { unsetEnv: claudeCode.unsetEnv } : {}),
    });
    const account = await w.make('agent-view-login');
    expect((await w.send('POST', `/${account.id}/login`)).status).toBe(200);
    const [opts] = w.spawned as Array<{ env?: Record<string, string>; unsetEnv?: string[] }>;
    const [command] = w.commands;
    // PtyManager's composition: the daemon's environment below the options.
    const final = planPtySpawn(command!.file, command!.args, opts!.env, {
      base: { ...process.env, [NAME]: '0', claude_code_disable_agent_view: '0' },
      ...(opts!.unsetEnv ? { unset: opts!.unsetEnv } : {}),
    });
    const values = Object.keys(final.env)
      .filter((key) => (process.platform === 'win32' ? key.toUpperCase() === NAME : key === NAME))
      .map((key) => final.env[key]);
    expect(values).toEqual(['1']);
  });

  // A login's screen can show sign-in addresses (K21 review): no log, no snapshot.
  it('starts the login agent with neither a log nor a saved screen', async () => {
    const w = watched();
    const account = await w.make('kept-off-disk');
    expect((await w.send('POST', `/${account.id}/login`)).status).toBe(200);
    expect(w.spawned).toEqual([expect.objectContaining({ record: false, persistScreen: false })]);
  });

  // K22: an inherited key would sign the login in as some other account.
  it('starts the login agent without the variables its adapter takes out', async () => {
    const w = watched({ ...fakeAdapter(), unsetEnv: ['PUDDLE_TEST_KEY', 'CI'] });
    const account = await w.make('unset-login');
    expect((await w.send('POST', `/${account.id}/login`)).status).toBe(200);
    expect(w.spawned).toEqual([expect.objectContaining({ unsetEnv: ['PUDDLE_TEST_KEY', 'CI'] })]);
  });

  // K22: Gemini asked whether to trust Puddle's own home. A login runs in an
  // empty folder Puddle made inside the account instead, with the variables
  // the adapter gives the login alone.
  it('starts a login in an empty folder inside the account when its adapter asks', async () => {
    const w = watched({
      ...fakeAdapter(),
      loginFolder: { name: 'puddle-login', env: { PUDDLE_TEST_LOGIN_ONLY: 'yes' } },
    });
    const account = await w.make('login-folder');
    expect((await w.send('POST', `/${account.id}/login`)).status).toBe(200);
    const folder = join(realpathSync(account.config_dir), 'puddle-login');
    expect(w.spawned).toEqual([
      expect.objectContaining({
        cwd: folder,
        env: { FAKE_CONFIG_DIR: account.config_dir, PUDDLE_TEST_LOGIN_ONLY: 'yes' },
      }),
    ]);
    expect(statSync(folder).isDirectory()).toBe(true);
    expect(readdirSync(folder)).toEqual([]);
    if (process.platform !== 'win32') expect(statSync(folder).mode & 0o077).toBe(0);
  });

  it('starts a login in Puddle’s home when its adapter names no folder', async () => {
    const w = watched();
    const account = await w.make('login-home');
    expect((await w.send('POST', `/${account.id}/login`)).status).toBe(200);
    expect(w.spawned).toEqual([expect.objectContaining({ cwd: fx.paths.home })]);
  });

  it('refuses a login whose folder is taken by something else, and starts nothing', async () => {
    const w = watched({ ...fakeAdapter(), loginFolder: { name: 'puddle-login' } });
    const account = await w.make('login-taken');
    writeFileSync(join(account.config_dir, 'puddle-login'), 'not a folder');
    const res = await w.send('POST', `/${account.id}/login`);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: 'foreign_config_dir' } });
    expect(w.spawned).toEqual([]);
    expect(w.calls).toEqual([]);
  });

  it('watches a login when it opens and again when it is opened again', async () => {
    const w = watched();
    const account = await w.make('watched');
    expect((await w.send('POST', `/${account.id}/login`)).status).toBe(200);
    expect((await w.send('POST', `/${account.id}/login`)).status).toBe(200);
    expect(w.calls).toEqual([
      `spawn login-${account.id}`,
      `watch ${account.id}`,
      `watch ${account.id}`,
    ]);
  });

  it('answers a closed login dialog from the watch, or from the stored flag without one', async () => {
    const w = watched();
    const account = await w.make('closed');
    const closed = await w.send('POST', `/${account.id}/login/close`);
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({
      logged_in: true,
      login_state: 'signed_in',
      running: false,
    });
    expect(w.logins.closeLogin).toHaveBeenCalledWith(account.id);
    w.live.add(`login-${account.id}`);
    const bare = await w.send('POST', `/${account.id}/login/close`, undefined, w.bare);
    expect(await bare.json()).toEqual({ logged_in: false, login_state: null, running: true });
    expect((await w.send('POST', '/999999/login/close')).status).toBe(404);
  });

  it('starts the re-check at once with 202, and refuses an unknown profile', async () => {
    const w = watched();
    const verify = await w.send('POST', '/verify', { profile_id: fx.ids.profile });
    expect(verify.status).toBe(202);
    expect(await verify.json()).toEqual({ checking: 2 });
    expect(w.logins.verify).toHaveBeenCalledWith(fx.ids.profile);
    expect((await w.send('POST', '/verify', { profile_id: 'nope' })).status).toBe(404);
    expect((await w.send('POST', '/verify', {})).status).toBe(400);
    const bare = await w.send('POST', '/verify', { profile_id: fx.ids.profile }, w.bare);
    expect(await bare.json()).toEqual({ checking: 0 });
  });

  it('forgets the watch before the login PTY of a deleted account is killed', async () => {
    const w = watched();
    const account = await w.make('deleted');
    expect((await w.send('DELETE', `/${account.id}`)).status).toBe(204);
    expect(w.calls).toEqual([
      `forget ${account.id}`,
      `kill login-${account.id}`,
      `retire login-${account.id}`,
    ]);
  });
});

/**
 * A label names its account's config directory, which NTFS looks up without
 * case and without trailing dots, so on Windows labels the database tells
 * apart could share one directory and one login (SPEC §2: every account gets
 * a fresh directory). Injected platform, so it runs on every host.
 */
describe('account labels on a Windows host', () => {
  const fits =
    (label: string, siblings: string[] = []) =>
    () =>
      assertAccountLabelFits(label, () => siblings, 'win32');

  it('refuses names Windows cannot store as a directory', () => {
    for (const label of ['work.', 'con', 'NUL', 'com1']) {
      expect(fits(label), label).toThrow(expect.objectContaining({ code: 'invalid_name' }));
    }
    expect(fits('work.2')).not.toThrow();
  });

  it('refuses a case variant of another label for the same agent', () => {
    expect(fits('Work', ['work'])).toThrow(
      expect.objectContaining({ code: 'account_exists', status: 409 }),
    );
    expect(fits('work', ['personal'])).not.toThrow();
  });

  it('leaves POSIX labels exactly as they were', () => {
    expect(() => assertAccountLabelFits('Work.', () => ['work.'], 'linux')).not.toThrow();
  });
});

describe('a directory already at a new account label', () => {
  let profiles: string;
  let dir: string;
  beforeEach(() => {
    profiles = mkdtempSync(join(tmpdir(), 'puddle-account-dir-'));
    dir = join(profiles, 'p', 'accounts', 'fake', 'work');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'settings.json'), 'login');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(profiles, { recursive: true, force: true, maxRetries: 5 });
  });

  it('is a live clash while an account row, such as a renamed one, still names it', async () => {
    await expect(
      clearAccountConfigDir('work', dir, () => [dir], profiles, 'win32'),
    ).rejects.toThrow(expect.objectContaining({ code: 'account_exists', status: 409 }));
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('login');
  });

  it('leaves POSIX exactly as it was: nothing checked, nothing removed', async () => {
    await clearAccountConfigDir('work', dir, () => [], profiles, 'linux');
    await clearAccountConfigDir('work', dir, () => [dir], profiles, 'linux');
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('login');
  });

  it.runIf(process.platform === 'win32')(
    'compares the row without case or separator differences on Windows',
    async () => {
      const spelt = dir.toUpperCase().replaceAll('\\', '/');
      await expect(
        clearAccountConfigDir('work', dir, () => [spelt], profiles, 'win32'),
      ).rejects.toThrow(expect.objectContaining({ code: 'account_exists' }));
      expect(existsSync(dir)).toBe(true);
    },
  );

  it.runIf(process.platform === 'win32')(
    'removes a leftover no account names on Windows, instead of answering account_exists',
    async () => {
      await clearAccountConfigDir('work', dir, () => [join(profiles, 'other')], profiles, 'win32');
      expect(existsSync(dir)).toBe(false);
    },
  );

  it.runIf(process.platform === 'win32')(
    'answers path_busy with the cause while the leftover is still held on Windows',
    async () => {
      const holder = spawn(
        process.execPath,
        ['-e', "process.stdout.write('ready'); setTimeout(() => {}, 20000)"],
        { cwd: dir, windowsHide: true },
      );
      try {
        await new Promise((resolve) => holder.stdout.once('data', resolve));
        const failure = await clearAccountConfigDir('work', dir, () => [], profiles, 'win32').then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toMatchObject({ code: 'path_busy', status: 409 });
        expect(['EBUSY', 'EPERM', 'EACCES']).toContain(
          (failure as { details: { cause: string } }).details.cause,
        );
        expect(existsSync(dir)).toBe(true);
      } finally {
        holder.kill();
        await new Promise((resolve) => holder.once('exit', resolve));
      }
    },
  );
});

describe.runIf(process.platform === 'win32')('account labels over HTTP on Windows', () => {
  let home: string;
  let daemon: RunningDaemon;
  let profile: Profile;

  function req(method: string, path: string, body?: unknown) {
    return fetch(`http://127.0.0.1:${daemon.port}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${daemon.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }
  const create = (label: string) =>
    req('POST', '/api/accounts', { profile_id: profile.id, agent_type: 'fake', label });

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'puddle-account-labels-'));
    daemon = await startDaemon({
      home,
      port: 0,
      adapters: [fakeAdapter()],
      version: 'account-labels',
    });
    profile = (await (
      await req('POST', '/api/profiles', { name: 'alice', branch_prefix: 'alice/' })
    ).json()) as Profile;
  });
  afterAll(async () => {
    await daemon?.stop().catch(() => undefined);
    if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });

  it('never gives two accounts one config directory', async () => {
    const work = (await (await create('work')).json()) as Account;
    writeFileSync(join(work.config_dir, 'settings.json'), 'work login');

    const variant = await create('Work');
    expect(variant.status).toBe(409);
    expect(((await variant.json()) as { error: { code: string } }).error.code).toBe(
      'account_exists',
    );
    // The 409 path removes only what this request created: work's login survives.
    expect(readFileSync(join(work.config_dir, 'settings.json'), 'utf8')).toBe('work login');

    const dotted = await create('work.');
    expect(dotted.status).toBe(400);
    expect(existsSync(join(home, 'profiles', profile.id, 'accounts', 'fake', 'work.'))).toBe(false);

    // A renamed account keeps its directory, so a new account of its old label
    // gets a directory of its own beside it, and the renamed login survives.
    expect((await req('PATCH', `/api/accounts/${work.id}`, { label: 'renamed' })).status).toBe(200);
    const reused = await create('work');
    expect(reused.status).toBe(201);
    const fresh = (await reused.json()) as Account;
    expect(fresh.config_dir.toLowerCase()).not.toBe(work.config_dir.toLowerCase());
    expect(readFileSync(join(work.config_dir, 'settings.json'), 'utf8')).toBe('work login');
    const other = (await (await create('other')).json()) as Account;
    expect((await req('PATCH', `/api/accounts/${other.id}`, { label: 'RENAMED' })).status).toBe(
      409,
    );
    // A case-only rename of an account's own label is not a clash.
    expect((await req('PATCH', `/api/accounts/${other.id}`, { label: 'Other' })).status).toBe(200);
  });

  it('creates a deleted label again although its folder outlived the account', async () => {
    const gone = (await (await create('gone')).json()) as Account;
    expect((await req('DELETE', `/api/accounts/${gone.id}`)).status).toBe(204);
    // As when the just-killed login terminal still held the folder at delete.
    mkdirSync(gone.config_dir, { recursive: true });
    writeFileSync(join(gone.config_dir, 'settings.json'), 'stale login');

    const again = await create('gone');
    expect(again.status).toBe(201);
    const fresh = (await again.json()) as Account;
    expect(existsSync(join(fresh.config_dir, 'settings.json'))).toBe(false);
  });
});

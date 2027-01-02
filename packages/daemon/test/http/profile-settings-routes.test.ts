import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { CLAUDE_STANDING_RULES } from '../../src/agents/claude-code/shared/standing-rules.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError } from '../../src/http/errors.js';
import { profileRoutes } from '../../src/http/routes/profiles.js';
import { fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * Changing a profile's transcript retention floor applies it to every Claude
 * account of that profile at once, raising lower values and leaving higher
 * ones alone, so a floor raised in Settings protects the shared store now
 * rather than at the next boot.
 */

let fx: Fixture;
let app: Hono;

beforeEach(() => {
  fx = fixture();
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  const adapters = new AdapterRegistry([claudeCode]);
  app.route(
    '/api/profiles',
    profileRoutes({
      ...fx.stores,
      ...fx,
      adapters,
      sharedConfig: new ProfileSharedConfig({
        ...fx.stores,
        adapters,
        paths: fx.paths,
        mutex: new KeyedMutex(),
      }),
    }),
  );
});

function claudeAccount(profileId: string, label: string, cleanupPeriodDays?: number): Account {
  const dir = fx.paths.accountConfigDir(profileId, 'claude-code', label);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify(cleanupPeriodDays === undefined ? {} : { cleanupPeriodDays }),
  );
  return fx.stores.accounts.create({
    profile_id: profileId,
    agent_type: 'claude-code',
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

function retention(account: Account): unknown {
  const raw = readFileSync(join(account.config_dir, 'settings.json'), 'utf8');
  return (JSON.parse(raw) as { cleanupPeriodDays?: unknown }).cleanupPeriodDays;
}

function patch(profileId: string, body: unknown) {
  return app.request(`/api/profiles/${profileId}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('profile transcript retention setting', () => {
  it('applies a new floor to every Claude account of the profile and no other', async () => {
    const low = claudeAccount(fx.ids.profile, 'low', 30);
    const absent = claudeAccount(fx.ids.profile, 'absent');
    const high = claudeAccount(fx.ids.profile, 'high', 90000);
    const other = fx.stores.profiles.create({ name: 'other', branch_prefix: '' });
    const foreign = claudeAccount(other.id, 'foreign', 30);

    const response = await patch(fx.ids.profile, { transcriptRetentionDays: 5000 });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { transcriptRetentionDays: number };
    expect(body.transcriptRetentionDays).toBe(5000);
    expect(retention(low)).toBe(5000);
    expect(retention(absent)).toBe(5000);
    expect(retention(high)).toBe(90000);
    expect(retention(foreign)).toBe(30);
  });

  it('refuses a value outside 1 to 36500 with 400 and writes nothing', async () => {
    const account = claudeAccount(fx.ids.profile, 'kept', 30);
    for (const value of [0, -1, 36501, 2.5, '3650']) {
      const response = await patch(fx.ids.profile, { transcriptRetentionDays: value });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'invalid_request',
      );
    }
    expect(fx.stores.profiles.getSettings(fx.ids.profile).transcriptRetentionDays).toBe(3650);
    expect(retention(account)).toBe(30);
  });

  it('leaves account files alone when the floor does not change', async () => {
    const account = claudeAccount(fx.ids.profile, 'untouched', 30);
    const response = await patch(fx.ids.profile, { captureSessionEnv: false });
    expect(response.status).toBe(200);
    expect(retention(account)).toBe(30);
  });

  it('skips an account whose directory is outside the profiles tree and updates the rest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const outside = mkdtempSync(join(tmpdir(), 'puddle-foreign-config-'));
      writeFileSync(join(outside, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 30 }));
      const stray = fx.stores.accounts.create({
        profile_id: fx.ids.profile,
        agent_type: 'claude-code',
        label: 'stray',
        config_dir: outside,
        skip_permissions_default: false,
      });
      const owned = claudeAccount(fx.ids.profile, 'owned', 30);
      const response = await patch(fx.ids.profile, { transcriptRetentionDays: 4000 });
      expect(response.status).toBe(200);
      expect(retention(stray)).toBe(30);
      expect(retention(owned)).toBe(4000);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`account ${stray.id}`));
    } finally {
      warn.mockRestore();
    }
  });
});

describe('profile shared agent config setting', () => {
  const sharedClaudeMd = (profileId: string) =>
    join(fx.paths.profileSharedDir(profileId, 'claude-code'), 'CLAUDE.md');
  const accountClaudeMd = (account: Account) => join(account.config_dir, 'CLAUDE.md');

  it('seeds the shared folder and copies it into every Claude account when turned on', async () => {
    const work = claudeAccount(fx.ids.profile, 'work');
    const home = claudeAccount(fx.ids.profile, 'home');
    const other = fx.stores.profiles.create({ name: 'other', branch_prefix: '' });
    const foreign = claudeAccount(other.id, 'foreign');

    const response = await patch(fx.ids.profile, { sharedAgentConfig: true });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { sharedAgentConfig: boolean }).sharedAgentConfig).toBe(
      true,
    );
    expect(readFileSync(sharedClaudeMd(fx.ids.profile), 'utf8')).toBe(CLAUDE_STANDING_RULES);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe(CLAUDE_STANDING_RULES);
    expect(readFileSync(accountClaudeMd(home), 'utf8')).toBe(CLAUDE_STANDING_RULES);
    expect(existsSync(accountClaudeMd(foreign))).toBe(false);
    expect(existsSync(sharedClaudeMd(other.id))).toBe(false);
  });

  it('does nothing more while it stays on, and leaves copies in place when turned off', async () => {
    const work = claudeAccount(fx.ids.profile, 'work');
    expect((await patch(fx.ids.profile, { sharedAgentConfig: true })).status).toBe(200);
    unlinkSync(sharedClaudeMd(fx.ids.profile));
    unlinkSync(accountClaudeMd(work));

    expect((await patch(fx.ids.profile, { captureSessionEnv: false })).status).toBe(200);
    expect((await patch(fx.ids.profile, { sharedAgentConfig: true })).status).toBe(200);
    expect(existsSync(sharedClaudeMd(fx.ids.profile))).toBe(false);
    expect(existsSync(accountClaudeMd(work))).toBe(false);

    writeFileSync(accountClaudeMd(work), '# kept\n');
    expect((await patch(fx.ids.profile, { sharedAgentConfig: false })).status).toBe(200);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe('# kept\n');
  });

  it('refuses a value that is not a boolean with 400 and writes nothing', async () => {
    claudeAccount(fx.ids.profile, 'work');
    for (const value of ['true', 1, null]) {
      const response = await patch(fx.ids.profile, { sharedAgentConfig: value });
      expect(response.status).toBe(400);
    }
    expect(fx.stores.profiles.getSettings(fx.ids.profile).sharedAgentConfig).toBe(false);
    expect(existsSync(sharedClaudeMd(fx.ids.profile))).toBe(false);
  });
});

describe('profile auto-continue settings', () => {
  it('stores the toggle and the continue message', async () => {
    const response = await patch(fx.ids.profile, {
      autoContinue: true,
      autoContinueTemplate: 'Carry on from where you stopped.',
    });
    expect(response.status).toBe(200);
    const settings = fx.stores.profiles.getSettings(fx.ids.profile);
    expect(settings.autoContinue).toBe(true);
    expect(settings.autoContinueTemplate).toBe('Carry on from where you stopped.');
  });

  it('refuses a continue message that starts with a dash and keeps the stored one', async () => {
    expect((await patch(fx.ids.profile, { autoContinueTemplate: 'Go on.' })).status).toBe(200);
    for (const value of ['-p', '  --resume x']) {
      const response = await patch(fx.ids.profile, { autoContinueTemplate: value });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'invalid_continue_prompt',
      );
    }
    expect(fx.stores.profiles.getSettings(fx.ids.profile).autoContinueTemplate).toBe('Go on.');
  });

  it('still saves other keys while an older host left a refused message stored', async () => {
    fx.stores.profiles.patchSettings(fx.ids.profile, { autoContinueTemplate: '-legacy' });
    expect((await patch(fx.ids.profile, { captureSessionEnv: false })).status).toBe(200);
  });
});

/**
 * On a Windows host the route refuses what the agent's resume launch would
 * refuse (SPEC §5, "Auto-continue"): a line break always, and %, ! or a quote
 * when the agent starts through cmd.exe. Nothing is started to find out.
 */
describe('the continue message on a Windows host', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** Serves the routes for `platform`, with a switchable agent started from a `kind` file. */
  function host(platform: NodeJS.Platform, kind: 'batch' | 'exe') {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-agent-bin-'));
    folders.push(dir);
    const binary = join(dir, kind === 'batch' ? 'agent.cmd' : 'agent.exe');
    writeFileSync(binary, kind === 'batch' ? '@echo off\r\n"%~dp0\\agent-real.exe" %*\r\n' : '');
    const adapters = new AdapterRegistry([
      { ...fakeAdapter(), binary, migrateSession: async () => {} },
    ]);
    app = new Hono();
    app.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
        : c.json({ error: { code: 'internal', message: String(err) } }, 500),
    );
    app.route(
      '/api/profiles',
      profileRoutes({
        ...fx.stores,
        ...fx,
        adapters,
        platform,
        environment: {},
        sharedConfig: new ProfileSharedConfig({
          ...fx.stores,
          adapters,
          paths: fx.paths,
          mutex: new KeyedMutex(),
        }),
      }),
    );
  }

  async function refusal(value: string) {
    const response = await patch(fx.ids.profile, { autoContinueTemplate: value });
    if (response.status === 200) return null;
    expect(response.status).toBe(400);
    return ((await response.json()) as { error: { code: string; message: string } }).error;
  }

  it('refuses %, ! and a quote when the agent starts through cmd.exe', async () => {
    host('win32', 'batch');
    expect(await refusal('Go on.')).toBeNull();
    for (const [value, shown] of [
      ['Use 100% of it.', "'%'"],
      ['Go on!', "'!'"],
      ['Say "done".', `'"'`],
    ] as const)
      expect(await refusal(value)).toEqual({
        code: 'invalid_continue_prompt',
        message: `Fake Agent starts through cmd.exe on this host, so the continue message cannot contain ${shown}.`,
      });
    expect(fx.stores.profiles.getSettings(fx.ids.profile).autoContinueTemplate).toBe('Go on.');
  });

  it('accepts them when the agent is an executable, and refuses a line break either way', async () => {
    host('win32', 'exe');
    expect(await refusal('Use 100% of it! Say "done".')).toBeNull();
    expect(await refusal('One.\nTwo.')).toEqual({
      code: 'invalid_continue_prompt',
      message: 'On a Windows host the continue message must be a single line.',
    });
    expect(await refusal('x'.repeat(24_001))).toEqual({
      code: 'invalid_continue_prompt',
      message:
        'On a Windows host the continue message must fit in 24,000 characters. Shorten it by 1.',
    });
  });

  // Settings sync sends every synced Sessions key in one patch. A message this
  // host already holds is not new, so it never blocks the other keys.
  it('does not refuse an unchanged message sent with other keys', async () => {
    host('win32', 'batch');
    fx.stores.profiles.patchSettings(fx.ids.profile, { autoContinueTemplate: 'Go on!\nNow.' });
    const response = await patch(fx.ids.profile, {
      autoContinueTemplate: 'Go on!\nNow.',
      restartTemplate: 'Picked up again.',
    });
    expect(response.status).toBe(200);
    const stored = fx.stores.profiles.getSettings(fx.ids.profile);
    expect(stored.restartTemplate).toBe('Picked up again.');
    expect(stored.autoContinueTemplate).toBe('Go on!\nNow.');
  });

  it.each(['linux', 'darwin'] as const)('accepts every one of them on %s', async (platform) => {
    host(platform, 'batch');
    for (const value of ['Use 100% of it! Say "done".', 'One.\nTwo.', 'x'.repeat(24_001)])
      expect(await refusal(value)).toBeNull();
  });
});

describe('profile chat projects root (fork 65)', () => {
  it('stores an absolute or home-relative folder and refuses anything else', async () => {
    expect((await patch(fx.ids.profile, { chatProjectsRoot: '~/chats' })).status).toBe(200);
    for (const value of ['chats', './chats', '', 'two\nlines']) {
      const response = await patch(fx.ids.profile, { chatProjectsRoot: value });
      expect(response.status, JSON.stringify(value)).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'invalid_chat_projects_root',
      );
    }
    expect(fx.stores.profiles.getSettings(fx.ids.profile).chatProjectsRoot).toBe('~/chats');
    expect((await patch(fx.ids.profile, { chatProjectsRoot: '/srv/chats' })).status).toBe(200);
  });
});

describe('the past-chat search skill setting (M12a)', () => {
  function grantsApp() {
    const order: string[] = [];
    let gate: Promise<void> | null = null;
    const settingChanged = vi.fn(async (profileId: string, enabled: boolean) => {
      order.push(`grants:${profileId}:${enabled}`);
      if (gate) await gate;
    });
    let skillGate: Promise<void> | null = null;
    const profileChanged = vi.fn(async (profileId: string) => {
      order.push(`skill:${profileId}`);
      if (skillGate) await skillGate;
    });
    const adapters = new AdapterRegistry([claudeCode]);
    const sharedConfig = new ProfileSharedConfig({
      ...fx.stores,
      adapters,
      paths: fx.paths,
      mutex: new KeyedMutex(),
    });
    const enable = sharedConfig.enable.bind(sharedConfig);
    vi.spyOn(sharedConfig, 'enable').mockImplementation(async (id) => {
      order.push(`shared:${id}`);
      return enable(id);
    });
    const routes = new Hono();
    routes.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
        : c.json({ error: { code: 'internal', message: String(err) } }, 500),
    );
    routes.route(
      '/api/profiles',
      profileRoutes({
        ...fx.stores,
        ...fx,
        adapters,
        sharedConfig,
        historyGrants: { settingChanged },
        historySkill: { profileChanged },
      }),
    );
    const send = (body: unknown) =>
      routes.request(`/api/profiles/${fx.ids.profile}/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    return {
      order,
      settingChanged,
      profileChanged,
      send,
      routes,
      holdSkill: () => {
        let open!: () => void;
        skillGate = new Promise((resolve) => (open = resolve));
        return () => {
          skillGate = null;
          open();
        };
      },
      hold: () => {
        let open!: () => void;
        gate = new Promise((resolve) => (open = resolve));
        return () => {
          gate = null;
          open();
        };
      },
    };
  }

  it('reads as on for a profile that never stored it', async () => {
    const { routes } = grantsApp();
    const response = await routes.request(`/api/profiles/${fx.ids.profile}/settings`);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { historySkill: unknown }).historySkill).toBe(true);
  });

  it('tells the grant store once when the value changes, and never for a repeat or another key', async () => {
    const { settingChanged, send } = grantsApp();
    expect((await send({ historySkill: false })).status).toBe(200);
    expect(settingChanged).toHaveBeenCalledExactlyOnceWith(fx.ids.profile, false);
    expect((await send({ historySkill: false })).status).toBe(200);
    expect((await send({ captureSessionEnv: false })).status).toBe(200);
    expect(settingChanged).toHaveBeenCalledTimes(1);
    expect((await send({ historySkill: true })).status).toBe(200);
    expect(settingChanged).toHaveBeenLastCalledWith(fx.ids.profile, true);
    expect(settingChanged).toHaveBeenCalledTimes(2);
  });

  it('refuses a value that is not a boolean with 400 and tells the grant store nothing', async () => {
    const { settingChanged, send } = grantsApp();
    for (const value of [1, 'false', null])
      expect((await send({ historySkill: value })).status).toBe(400);
    expect(settingChanged).not.toHaveBeenCalled();
    expect(fx.stores.profiles.getSettings(fx.ids.profile).historySkill).toBe(true);
  });

  it('replies only once the grant store has settled', async () => {
    const { send, hold } = grantsApp();
    const open = hold();
    let replied = false;
    const reply = send({ historySkill: false }).then((response) => {
      replied = true;
      return response;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(replied).toBe(false);
    open();
    expect((await reply).status).toBe(200);
  });

  it('tells the grant store before the shared agent config is turned on', async () => {
    const { order, send } = grantsApp();
    claudeAccount(fx.ids.profile, 'work');
    expect((await send({ historySkill: false, sharedAgentConfig: true })).status).toBe(200);
    expect(order).toEqual([
      `grants:${fx.ids.profile}:false`,
      `skill:${fx.ids.profile}`,
      `shared:${fx.ids.profile}`,
    ]);
  });

  it('updates the skill copies after the grants, before the reply, on a changed value only (M14a)', async () => {
    const { order, send, hold, holdSkill, profileChanged } = grantsApp();
    const openGrants = hold();
    const openSkill = holdSkill();
    let replied = false;
    const reply = send({ historySkill: false }).then((response) => {
      replied = true;
      return response;
    });
    await vi.waitFor(() => expect(order).toEqual([`grants:${fx.ids.profile}:false`]));
    expect(profileChanged).not.toHaveBeenCalled();
    openGrants();
    await vi.waitFor(() => expect(profileChanged).toHaveBeenCalledExactlyOnceWith(fx.ids.profile));
    await new Promise((resolve) => setImmediate(resolve));
    expect(replied).toBe(false);
    openSkill();
    expect((await reply).status).toBe(200);
    expect((await send({ historySkill: false })).status).toBe(200);
    expect((await send({ captureSessionEnv: false })).status).toBe(200);
    expect(profileChanged).toHaveBeenCalledOnce();
    expect(order).toEqual([`grants:${fx.ids.profile}:false`, `skill:${fx.ids.profile}`]);
  });
});

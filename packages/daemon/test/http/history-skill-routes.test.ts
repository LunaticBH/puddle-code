import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_SKILL_REPORT_STATES,
  historySkillReportSchema,
  type Account,
} from '@puddle/shared';
import {
  HistorySkillEndingError,
  HistorySkillInstaller,
  type HistorySkillProfileInspection,
} from '../../src/agents/accounts/history-skill-installer.js';
import { HISTORY_SKILL_STATES, type HistorySkillState } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { HISTORY_SKILL_NAME } from '../../src/agents/claude-code/skills/puddle-history-assets.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError } from '../../src/http/errors.js';
import { historySkillRoutes } from '../../src/http/routes/history/skill.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../src/paths.js';
import { treeSnapshot } from '../helpers/history-skill-io.js';

/**
 * The history skill report (application 28.84, memory and history M14b, SPEC
 * §6): `GET /api/profiles/:id/history-skill`, computed on each read from the
 * installer's read-only inspection (M14a). Every account folder is a fake one
 * in a private temporary home. No real Claude runs.
 */

let root: string;
let paths: PuddlePaths;
let db: Db;
let profiles: ProfileStore;
let accounts: AccountStore;
let profileId: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'puddle-history-skill-route-'));
  paths = resolvePaths(join(root, 'puddle'));
  ensureHome(paths);
  db = openDatabase(paths.dbFile);
  profiles = new ProfileStore(db);
  accounts = new AccountStore(db);
  profileId = profiles.create({ name: 'main', branch_prefix: '' }).id;
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function mount(historySkill: Pick<HistorySkillInstaller, 'inspectProfile'>): Hono {
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route('/api/profiles', historySkillRoutes({ profiles, historySkill }));
  return app;
}

/** A synthetic account row: never stored, never a real folder. */
function fakeAccount(id: number, label: string): Account {
  return {
    id,
    profile_id: profileId,
    agent_type: 'claude-code',
    label,
    config_dir: join(root, 'synthetic-config', `account-${id}`),
    skip_permissions_default: false,
    logged_in: false,
    created_at: '2026-12-19T00:00:00.000Z',
  };
}

function stub(inspection: HistorySkillProfileInspection | Promise<never>) {
  const inspectProfile = vi.fn(async () => inspection);
  return { inspectProfile };
}

const get = (app: Hono, path = `/api/profiles/${profileId}/history-skill`) => app.request(path);

describe('GET /api/profiles/:id/history-skill', () => {
  it('names the same states, in the same order, as the installer (M14a)', () => {
    expect([...HISTORY_SKILL_STATES]).toEqual([...HISTORY_SKILL_REPORT_STATES]);
  });

  it('answers 400 for a bad id and 404 for an unknown profile, without inspecting', async () => {
    const s = stub({ enabled: true, accounts: [], shared: 'off', limited: false });
    const app = mount(s);
    expect((await get(app, '/api/profiles/not-hex/history-skill')).status).toBe(400);
    const missing = await get(app, '/api/profiles/0123456789/history-skill');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('not_found');
    expect(s.inspectProfile).not.toHaveBeenCalled();
  });

  it('answers 400 invalid_request for any query, without inspecting', async () => {
    const s = stub({ enabled: true, accounts: [], shared: 'off', limited: false });
    const app = mount(s);
    for (const query of ['?x=1', '?limit=5', '?x'] as const) {
      const res = await get(app, `/api/profiles/${profileId}/history-skill${query}`);
      expect(res.status, query).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'invalid_request',
      );
    }
    expect(s.inspectProfile).not.toHaveBeenCalled();
  });

  it('reports each account in the inspection order, asking for 65 accounts', async () => {
    const s = stub({
      enabled: true,
      shared: 'clear',
      accounts: [
        { account: fakeAccount(7, 'work'), state: 'edited' },
        { account: fakeAccount(3, 'personal'), state: 'installed' },
      ],
      limited: false,
    });
    const res = await get(mount(s));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enabled: true,
      shared: 'clear',
      accounts: [
        { account_id: 7, label: 'work', state: 'edited' },
        { account_id: 3, label: 'personal', state: 'installed' },
      ],
      accounts_cut: false,
    });
    expect(s.inspectProfile).toHaveBeenCalledTimes(1);
    expect(s.inspectProfile).toHaveBeenCalledWith(profileId, { limit: 65 });
  });

  it('keeps 64 accounts and says so when there are more', async () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        account: fakeAccount(i + 1, `a${i + 1}`),
        state: 'installed' as HistorySkillState,
      }));
    const cut = historySkillReportSchema.parse(
      await (
        await get(mount(stub({ enabled: true, shared: 'off', accounts: many(65), limited: false })))
      ).json(),
    );
    expect(cut.accounts).toHaveLength(64);
    expect(cut.accounts.at(-1)?.account_id).toBe(64);
    expect(cut.accounts_cut).toBe(true);
    const full = historySkillReportSchema.parse(
      await (
        await get(mount(stub({ enabled: true, shared: 'off', accounts: many(64), limited: false })))
      ).json(),
    );
    expect(full.accounts).toHaveLength(64);
    expect(full.accounts_cut).toBe(false);
  });

  it('says more exist when the inspection stopped at its limit with fewer results (an account deleted during the read)', async () => {
    const many = Array.from({ length: 64 }, (_, i) => ({
      account: fakeAccount(i + 1, `a${i + 1}`),
      state: 'installed' as HistorySkillState,
    }));
    const report = historySkillReportSchema.parse(
      await (
        await get(mount(stub({ enabled: true, shared: 'off', accounts: many, limited: true })))
      ).json(),
    );
    expect(report.accounts).toHaveLength(64);
    expect(report.accounts_cut).toBe(true);
  });

  it('passes any stored label unchanged (T21) and never a folder path', async () => {
    const long = 'L'.repeat(100);
    const one = fakeAccount(1, long);
    const two = fakeAccount(2, '');
    const res = await get(
      mount(
        stub({
          enabled: false,
          shared: 'off',
          accounts: [
            { account: one, state: 'removal_due' },
            { account: two, state: 'off' },
          ],
          limited: false,
        }),
      ),
    );
    const text = await res.text();
    const report = historySkillReportSchema.parse(JSON.parse(text));
    expect(report.accounts.map((a) => a.label)).toEqual([long, '']);
    expect(text).not.toContain('config_dir');
    expect(text).not.toContain(JSON.stringify(one.config_dir).slice(1, -1));
    expect(text).not.toContain('synthetic-config');
  });

  it('reports a profile with no Claude account', async () => {
    const res = await get(
      mount(stub({ enabled: true, accounts: [], shared: 'off', limited: false })),
    );
    expect(await res.json()).toEqual({
      enabled: true,
      shared: 'off',
      accounts: [],
      accounts_cut: false,
    });
  });

  it('answers 503 host_maintenance while the profile is being deleted', async () => {
    const s = {
      inspectProfile: vi.fn(async () => Promise.reject(new HistorySkillEndingError(profileId))),
    };
    const res = await get(mount(s));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: { code: 'host_maintenance', message: 'This profile is being deleted.' },
    });
  });

  it('answers 500 for a state outside the wire list (drift guard)', async () => {
    const res = await get(
      mount(
        stub({
          enabled: true,
          shared: 'off',
          accounts: [{ account: fakeAccount(1, 'w'), state: 'removed' as HistorySkillState }],
          limited: false,
        }),
      ),
    );
    expect(res.status).toBe(500);
  });

  it('answers 500 for any other rejection', async () => {
    const s = { inspectProfile: vi.fn(async () => Promise.reject(new Error('bug'))) };
    expect((await get(mount(s))).status).toBe(500);
  });
});

describe('the report over a real inspection', () => {
  it('reports an edited copy and changes nothing in the account folder', async () => {
    const installer = new HistorySkillInstaller({
      accounts,
      adapters: new AdapterRegistry([claudeCode]),
      profiles,
      paths,
      sharedConfig: { isEnabled: () => false },
      mutex: new KeyedMutex(),
      log: () => {},
    });
    const dir = paths.accountConfigDir(profileId, 'claude-code', 'work');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const account = accounts.create({
      profile_id: profileId,
      agent_type: 'claude-code',
      label: 'work',
      config_dir: dir,
      skip_permissions_default: false,
    });
    // Puddle's own copy, installed by the real installer, then changed by hand.
    await installer.account(account);
    writeFileSync(join(dir, 'skills', HISTORY_SKILL_NAME, 'SKILL.md'), 'changed by the owner\n');
    const before = treeSnapshot(dir);
    const res = await get(mount(installer));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enabled: true,
      shared: 'off',
      accounts: [{ account_id: account.id, label: 'work', state: 'edited' }],
      accounts_cut: false,
    });
    expect(treeSnapshot(dir)).toEqual(before);
  });
});

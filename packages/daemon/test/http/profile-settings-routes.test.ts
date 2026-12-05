import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { ApiError } from '../../src/http/errors.js';
import { profileRoutes } from '../../src/http/routes/profiles.js';
import { fixture, type Fixture } from '../helpers/daemon-fixtures.js';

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
  app.route(
    '/api/profiles',
    profileRoutes({ ...fx.stores, ...fx, adapters: new AdapterRegistry([claudeCode]) }),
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

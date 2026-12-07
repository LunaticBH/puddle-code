import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, Profile } from '@puddle/shared';
import { assertAccountLabelFits, clearAccountConfigDir } from '../../src/http/routes/accounts.js';
import { startDaemon, type RunningDaemon } from '../helpers/authorised-daemon.js';
import { fakeAdapter } from '../helpers/daemon-fixtures.js';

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

    // A renamed account keeps its directory, so its old label cannot be reused.
    expect((await req('PATCH', `/api/accounts/${work.id}`, { label: 'renamed' })).status).toBe(200);
    expect((await create('work')).status).toBe(409);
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

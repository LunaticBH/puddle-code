import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { LoginAnswers } from '../../src/agents/accounts/login-answers.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { clearBinaryCache } from '../../src/agents/binary.js';
import { ApiError } from '../../src/http/errors.js';
import type { StorageMonitor } from '../../src/storage/monitor.js';
import { fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';

const execFileAsync = promisify(execFile);

/**
 * The login check before a launch (roadmap responsiveness D4, L3). A positive
 * answer is reused for 60 seconds, so a second create or a resume within the
 * minute starts no `auth status`. When there is no fresh answer the check runs
 * again and still refuses before anything is created. A launch that fails
 * clears the answer. The adapter's check runs a fake `claude` by its absolute
 * path, never through PATH, and each start appends a line to a counter file in
 * the account's directory. The cache's clock is injected.
 */

const SHIM = `#!/bin/sh
echo "$*" >> "$CLAUDE_CONFIG_DIR/fake-calls"
if [ -e "$CLAUDE_CONFIG_DIR/creds.json" ]; then
  printf '{"loggedIn": true}\\n'
else
  printf '{"loggedIn": false}\\n'
  exit 1
fi
`;

let shimDir: string;
let shim: string;
const open: Fixture[] = [];

beforeAll(() => {
  shimDir = mkdtempSync(join(tmpdir(), 'puddle-login-guard-'));
  shim = join(shimDir, 'claude');
  writeFileSync(shim, SHIM, { mode: 0o700 });
});

afterAll(() => {
  rmSync(shimDir, { recursive: true, force: true });
});

afterEach(async () => {
  for (const f of open.splice(0)) {
    for (const session of f.stores.sessions.list()) {
      await f.service.kill(session.id).catch(() => undefined);
    }
  }
});

/** Everything under a directory, 0 when it does not exist. */
function entries(dir: string): number {
  return existsSync(dir) ? readdirSync(dir, { recursive: true }).length : 0;
}

/** The fake adapter, with a login check that starts the fake `claude`. */
function countingAdapter(): AgentAdapter {
  return {
    ...fakeAdapter(),
    async checkLoggedIn(account: Account) {
      try {
        const { stdout } = await execFileAsync(shim, ['auth', 'status'], {
          env: { CLAUDE_CONFIG_DIR: account.config_dir },
          windowsHide: true,
        });
        return (JSON.parse(stdout) as { loggedIn?: boolean }).loggedIn === true;
      } catch {
        return false;
      }
    },
  };
}

function setup(options: { storage?: StorageMonitor } = {}) {
  clearBinaryCache();
  let now = 1_000_000;
  const answers = new LoginAnswers({ now: () => now });
  const f = fixture({ adapter: countingAdapter(), loginAnswers: answers, ...options });
  open.push(f);
  f.stores.accounts.setLoggedIn(f.ids.account, true);
  const account = f.stores.accounts.get(f.ids.account);
  const starts = () => {
    const file = join(account.config_dir, 'fake-calls');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').length : 0;
  };
  const create = () => f.service.create({ project_id: f.ids.project, account_id: account.id });
  return {
    f,
    answers,
    account,
    starts,
    create,
    advance: (ms: number) => (now += ms),
    logOut: () => rmSync(join(account.config_dir, 'creds.json')),
  };
}

describe('the login check before a launch', () => {
  it('reuses a positive answer for a minute across create and resume', async () => {
    const t = setup();
    const first = await t.create();
    expect(t.starts()).toBe(1);

    t.advance(30_000);
    await t.create();
    await t.f.service.kill(first.id);
    await t.f.service.resume(first.id);
    expect(t.starts()).toBe(1);

    t.advance(30_000);
    await t.create();
    expect(t.starts()).toBe(2);
  });

  it('accepts a fresh positive answer from the subscription check', async () => {
    const t = setup();
    await t.answers.check(t.account, 'subscription', async () => true);
    await t.create();
    expect(t.starts()).toBe(0);
  });

  it('checks again after a clear and refuses before anything is created', async () => {
    const t = setup();
    await t.create();
    const sessions = t.f.stores.sessions.list().length;
    const worktrees = entries(t.f.paths.worktreesDir);

    // A login terminal exit, say, after which the account is logged out.
    t.answers.clear(t.account.id);
    t.logOut();

    await expect(t.create()).rejects.toMatchObject({ status: 409, code: 'account_logged_out' });
    expect(t.starts()).toBe(2);
    expect(t.f.stores.sessions.list()).toHaveLength(sessions);
    expect(entries(t.f.paths.worktreesDir)).toBe(worktrees);
    expect(t.f.stores.accounts.get(t.account.id).logged_in).toBe(false);
  });

  // K21 review: a timeout or unreadable answer is no answer at all.
  it('refuses on a check that did not answer, and leaves the stored flag alone', async () => {
    clearBinaryCache();
    const f = fixture({
      adapter: {
        ...fakeAdapter(),
        checkLoggedIn: async () => {
          throw new Error('the check did not answer');
        },
      },
      loginAnswers: new LoginAnswers(),
    });
    open.push(f);
    f.stores.accounts.setLoggedIn(f.ids.account, true);
    const sessions = f.stores.sessions.list().length;
    await expect(
      f.service.create({ project_id: f.ids.project, account_id: f.ids.account }),
    ).rejects.toMatchObject({ status: 409, code: 'account_logged_out' });
    expect(f.stores.sessions.list()).toHaveLength(sessions);
    expect(f.stores.accounts.get(f.ids.account).logged_in).toBe(true);
  });

  it('says logged_out in the refusal of a false answer (memory and history M16a)', async () => {
    const t = setup();
    t.logOut();
    const error = await t.create().then(
      () => null,
      (e: unknown) => e as ApiError,
    );
    expect(error).toMatchObject({ status: 409, code: 'account_logged_out' });
    expect(error?.details).toEqual({ login: 'logged_out' });
    expect(t.f.stores.accounts.get(t.account.id).logged_in).toBe(false);
  });

  it('asks again after a negative answer', async () => {
    const t = setup();
    t.logOut();
    await expect(t.create()).rejects.toMatchObject({ code: 'account_logged_out' });
    await expect(t.create()).rejects.toMatchObject({ code: 'account_logged_out' });
    expect(t.starts()).toBe(2);
  });

  it('clears the answer when a launch fails, so the next launch checks again', async () => {
    let refuseLaunch = false;
    const storage = {
      // The launch's own admission names the account directory beside the worktree.
      async assertAdmission(paths: string[]) {
        if (refuseLaunch && paths.length > 1 && paths.some((p) => p.includes('/profiles/')))
          throw new ApiError(507, 'storage_full', 'No space left for this launch');
      },
      setPendingRuntimeCount() {},
    } as unknown as StorageMonitor;
    const t = setup({ storage });
    await t.create();
    expect(t.starts()).toBe(1);

    refuseLaunch = true;
    await expect(t.create()).rejects.toMatchObject({ status: 507 });
    expect(t.starts()).toBe(1);

    refuseLaunch = false;
    await t.create();
    expect(t.starts()).toBe(2);
  });
});

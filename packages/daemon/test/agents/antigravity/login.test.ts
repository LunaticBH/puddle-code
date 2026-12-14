import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { accountSchema, type Account } from '@puddle/shared';
import { getEnv } from '@puddle/shared/node/platform';
import {
  ANTIGRAVITY_UNSET_ENV,
  antigravityHome,
} from '../../../src/agents/antigravity/account-env.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';
import {
  ANTIGRAVITY_LOGIN_HINT,
  antigravitySignedIn,
} from '../../../src/agents/antigravity/login.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { ApiError } from '../../../src/http/errors.js';
import { accountRoutes } from '../../../src/http/routes/accounts.js';
import type { ConversationCatalogue } from '../../../src/sessions/conversation-catalogue.js';
import { fixture, type Fixture } from '../../helpers/daemon-fixtures.js';
import { writeFakeExecutable } from '../../helpers/fake-executable.js';

/**
 * Antigravity's sign-in is the computer user's, kept in the OS credential
 * store (research, not yet seen live). Puddle asks `agy login --status`,
 * whose exit code says it (0 signed in, 1 not, documented from 1.5.28 and
 * observed as 1 on a fresh 1.5.30 home, 2026-12-13), and never reads the
 * store. Every case runs a deterministic stand-in for agy, never the real CLI.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A stand-in agy that logs what it was given and answers as FAKE_AGY_* say. */
const FAKE_AGY = `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const pick = (name) => process.env[name] ?? null;
appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({
  args,
  env: {
    USERPROFILE: pick('USERPROFILE'),
    HOME: pick('HOME'),
    AGY_CLI_DISABLE_AUTO_UPDATE: pick('AGY_CLI_DISABLE_AUTO_UPDATE'),
    GEMINI_API_KEY: pick('GEMINI_API_KEY'),
    AGY_ADC_AUTH: pick('AGY_ADC_AUTH'),
    CLAUDECODE: pick('CLAUDECODE'),
    ANTHROPIC_API_KEY: pick('ANTHROPIC_API_KEY'),
  },
}) + '\\n');
if (args[0] === '--version') {
  process.stdout.write((process.env.FAKE_AGY_VERSION ?? '1.5.30') + '\\n');
  process.exit(0);
}
if (args[0] === 'login' && args[1] === '--status') {
  if (process.env.FAKE_AGY_HANG === '1') setTimeout(() => {}, 20000);
  else {
    process.stdout.write('OUTPUT-MARKER\\n');
    process.exit(Number(process.env.FAKE_AGY_EXIT ?? '0'));
  }
} else process.exit(64);
`;

interface Logged {
  args: string[];
  env: Record<string, string | null>;
}

function fakeAgy(vars: Record<string, string>) {
  const bin = temp('puddle-agy-bin-');
  writeFakeExecutable(bin, 'agy', FAKE_AGY);
  const log = join(temp('puddle-agy-log-'), 'calls.jsonl');
  const base: Record<string, string | undefined> = {
    ...process.env,
    PATH: [bin, dirname(process.execPath), getEnv(process.env, 'PATH') ?? ''].join(delimiter),
    FAKE_AGY_LOG: log,
    GEMINI_API_KEY: 'inherited-key',
    AGY_ADC_AUTH: 'true',
    CLAUDECODE: '1',
    ANTHROPIC_API_KEY: 'inherited',
    ...vars,
  };
  for (const key of Object.keys(base)) if (/^path$/i.test(key) && key !== 'PATH') delete base[key];
  const configDir = temp('puddle-agy-acct-');
  const calls = (): Logged[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Logged)
      : [];
  return { base, configDir, calls };
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error as Error,
  );

describe('Antigravity sign-in check (K23)', () => {
  it('is signed in on exit 0, asked with the account’s own home and nothing inherited', async () => {
    const agy = fakeAgy({ FAKE_AGY_EXIT: '0' });
    expect(await antigravitySignedIn(agy.configDir, { base: agy.base })).toBe(true);
    const status = agy.calls().find((call) => call.args[0] === 'login')!;
    expect(status.args).toEqual(['login', '--status']);
    const home = antigravityHome(agy.configDir);
    expect(status.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME']).toBe(home);
    expect(status.env).toMatchObject({
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      GEMINI_API_KEY: null,
      AGY_ADC_AUTH: null,
      CLAUDECODE: null,
      ANTHROPIC_API_KEY: null,
    });
  });

  it('is signed out on exit 1', async () => {
    const agy = fakeAgy({ FAKE_AGY_EXIT: '1' });
    expect(await antigravitySignedIn(agy.configDir, { base: agy.base })).toBe(false);
  });

  it('does not know on any other exit, a timeout or a missing agy, and repeats no output', async () => {
    for (const code of ['2', '3', '127']) {
      const agy = fakeAgy({ FAKE_AGY_EXIT: code });
      const error = await failure(antigravitySignedIn(agy.configDir, { base: agy.base }));
      expect(error?.message, code).toBe('Antigravity did not say whether it is signed in');
      expect(error?.message).not.toContain('OUTPUT-MARKER');
    }
    const hung = fakeAgy({ FAKE_AGY_HANG: '1' });
    const started = Date.now();
    const timedOut = await failure(
      antigravitySignedIn(hung.configDir, { base: hung.base, timeoutMs: 500 }),
    );
    expect(timedOut?.message).toBe('Antigravity did not say whether it is signed in');
    expect(Date.now() - started).toBeLessThan(15_000);
    // K23 review: a missing agy names no version, so the check says that instead.
    const nowhere = temp('puddle-agy-empty-');
    const missing = await failure(
      antigravitySignedIn(temp('puddle-agy-acct-'), {
        base: { ...process.env, PATH: nowhere, Path: undefined },
      }),
    );
    expect(missing).toBeInstanceOf(AgentLaunchError);
    expect(missing?.message).toMatch(/^Could not read agy's version/);
  });

  /**
   * K23 review, finding 3: an old agy and one whose version cannot be read
   * used to read alike, as a sign-in that did not answer. Each now says what
   * it is, through a launch error the guard before a launch shows as it is.
   */
  it('does not trust the status of an agy older than 1.5.28, or of one it cannot read', async () => {
    for (const [version, expected] of [
      ['1.5.27', /^Antigravity CLI 1\.5\.27 is installed, and 1\.5\.28 or newer is needed/],
      ['not a version', /^Could not read agy's version, so its sign-in was not asked/],
    ] as const) {
      const agy = fakeAgy({ FAKE_AGY_EXIT: '0', FAKE_AGY_VERSION: version });
      const error = await failure(antigravitySignedIn(agy.configDir, { base: agy.base }));
      expect(error, version).toBeInstanceOf(AgentLaunchError);
      expect(error?.message, version).toMatch(expected);
      expect(
        agy.calls().some((call) => call.args[0] === 'login'),
        version,
      ).toBe(false);
    }
    const current = fakeAgy({ FAKE_AGY_EXIT: '0', FAKE_AGY_VERSION: '1.5.28' });
    expect(await antigravitySignedIn(current.configDir, { base: current.base })).toBe(true);
  });

  it('is the adapter’s own check, and never offers a way to sign out', () => {
    expect(antigravity.checkLoggedIn).toBeTypeOf('function');
    expect(antigravity.loginCheck).toBeUndefined(); // an exit code, not file presence
    expect(antigravity.loginEvidence).toBeUndefined(); // nothing on disk to compare
    expect(antigravity.loginScreen).toBeUndefined(); // no screen text seen yet
    // K23 review: it reads the OS credential store, so no unattended POSIX check asks it.
    expect(antigravity.loginCheckKeyring).toBe(true);
    expect(JSON.stringify(antigravity.loginArgs())).not.toContain('logout');
  });
});

describe('Antigravity login terminal (K23)', () => {
  let fx: Fixture;
  let app: Hono;
  const spawned: { file: string; args: string[]; opts: Record<string, unknown> }[] = [];

  beforeAll(() => {
    fx = fixture();
    const ptys = {
      has: () => false,
      spawn: (
        _stream: string,
        _term: string,
        file: string,
        args: string[],
        opts: Record<string, unknown>,
      ) => void spawned.push({ file, args, opts }),
      killAll: () => undefined,
      forget: () => undefined,
    };
    app = new Hono();
    app.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
        : c.json({ error: { code: 'internal', message: String(err) } }, 500),
    );
    app.route(
      '/api/accounts',
      accountRoutes({
        ...fx.stores,
        ...fx,
        ptys: ptys as unknown as Fixture['ptys'],
        catalogue: {
          reconcileWatchers: () => {},
          refreshProject: () => {},
        } as unknown as ConversationCatalogue,
        // Node stands in for agy so the route finds an executable; nothing runs.
        adapters: new AdapterRegistry([{ ...antigravity, binary: 'node' }]),
      }),
    );
  });
  afterAll(() => fx.onboarding.dispose());

  const send = (method: string, path: string, body?: unknown) =>
    app.request(`/api/accounts${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  // First, while no Antigravity account exists: the import itself is what is refused.
  it('refuses to copy an existing folder in as an Antigravity account', async () => {
    const source = temp('puddle-agy-import-');
    const response = await send('POST', '', {
      profile_id: fx.ids.profile,
      agent_type: 'antigravity',
      label: 'imported',
      import_dir: source,
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'import_unsupported',
    );
    expect(existsSync(fx.paths.accountConfigDir(fx.ids.profile, 'antigravity', 'imported'))).toBe(
      false,
    );
  });

  it('runs agy login --no-browser in an empty Puddle folder inside the account', async () => {
    const made = await send('POST', '', {
      profile_id: fx.ids.profile,
      agent_type: 'antigravity',
      label: 'mine',
    });
    expect(made.status, await made.clone().text()).toBe(201);
    const account: Account = accountSchema.parse(await made.json());
    expect(existsSync(antigravityHome(account.config_dir))).toBe(true);
    const login = await send('POST', `/${account.id}/login`);
    expect(login.status).toBe(200);
    expect(await login.json()).toMatchObject({ hint: ANTIGRAVITY_LOGIN_HINT });
    const folder = join(realpathSync(account.config_dir), 'puddle-login');
    expect(spawned).toEqual([
      {
        file: 'node',
        args: ['login', '--no-browser'],
        opts: expect.objectContaining({
          cwd: folder,
          env: antigravity.env(account),
          unsetEnv: ANTIGRAVITY_UNSET_ENV,
          record: false,
          persistScreen: false,
        }),
      },
    ]);
    expect(readdirSync(folder)).toEqual([]);
    // The hint says whose sign-in this is, and what signing out elsewhere does.
    expect(ANTIGRAVITY_LOGIN_HINT).toMatch(/shared with the Antigravity app/);
    expect(ANTIGRAVITY_LOGIN_HINT).toMatch(/signs Puddle out too/);
  });

  it('refuses a second Antigravity account, in this profile or another', async () => {
    const other = fx.stores.profiles.create({ name: 'K23 login', branch_prefix: 'k23-login' });
    for (const profile of [fx.ids.profile, other.id]) {
      const second = await send('POST', '', {
        profile_id: profile,
        agent_type: 'antigravity',
        label: 'second',
      });
      expect(second.status).toBe(409);
      expect(await second.json()).toEqual({
        error: {
          code: 'single_account',
          message:
            'Antigravity keeps one sign-in for this computer user, shared with the Antigravity app. Puddle can use only that one.',
        },
      });
    }
  });
});

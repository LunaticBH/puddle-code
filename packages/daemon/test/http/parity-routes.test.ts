import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectorsCheckResponseSchema,
  profileParitySchema,
  sharedConfigCategorySchema,
  type Account,
} from '@puddle/shared';
import { clearBinaryCache } from '../../src/agents/binary.js';
import { LoginAnswers } from '../../src/agents/accounts/login-answers.js';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import { reconcileClaudeHistorySkill } from '../../src/agents/claude-code/history-skill.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError } from '../../src/http/errors.js';
import { parityRoutes } from '../../src/http/routes/parity.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../src/paths.js';
import { fakeAdapter } from '../helpers/daemon-fixtures.js';

/**
 * The profile parity routes (SPEC §6, fork protocol 54). The real Claude adapter
 * runs against a fake `claude` on a PATH that holds nothing else, so the real
 * binary can never run. The shim uses shell builtins only, records whether an
 * API key reached it, and answers from a script in each account's directory.
 *
 * One database serves the whole file: the `/usage` cache is keyed by account id
 * in module memory, so every test needs ids no earlier test used.
 */

const SHIM = `#!/bin/sh
printf '%s|%s\\n' "\${ANTHROPIC_API_KEY:+key}" "$*" >> "$CLAUDE_CONFIG_DIR/fake-calls"
. "$CLAUDE_CONFIG_DIR/fake-claude.sh"
`;

/** A server line with a secret in its arguments, which must never reach a reply. */
const MCP_LIST = [
  'Checking MCP server health...',
  '',
  'local-db: /usr/bin/db-server --token SECRETMARKER - ✓ Connected',
  'claude.ai Gmail: https://gmail.example/mcp - ✓ Connected',
];

let home: string;
let bin: string;
let paths: PuddlePaths;
let db: Db;
let accounts: AccountStore;
let profiles: ProfileStore;
let app: Hono;
/** The login answer cache's clock, moved by hand: no test waits for time to pass. */
let loginClock = 1_000_000;
const loginAnswers = new LoginAnswers({ now: () => loginClock });

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'puddle-parity-'));
  bin = join(home, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  writeFileSync(join(bin, 'claude'), SHIM, { mode: 0o700 });
  paths = resolvePaths(join(home, 'puddle'));
  ensureHome(paths);
  db = openDatabase(paths.dbFile);
  accounts = new AccountStore(db);
  profiles = new ProfileStore(db);
  const adapters = new AdapterRegistry([claudeCode, fakeAdapter()]);
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route(
    '/api/profiles',
    parityRoutes({
      accounts,
      adapters,
      profiles,
      paths,
      loginAnswers,
      sharedConfig: new ProfileSharedConfig({
        accounts,
        adapters,
        profiles,
        paths,
        mutex: new KeyedMutex(),
      }),
    }),
  );
});

afterAll(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  clearBinaryCache();
  vi.stubEnv('PATH', bin);
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test-key');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearBinaryCache();
});

interface FakeAccount {
  loggedIn?: boolean;
  /** Replaces the `auth status` answer with these shell commands. */
  auth?: string;
  /** Lines `claude -p /usage` prints. */
  usage?: string[];
  /** Lines `claude mcp list` prints. */
  mcp?: string[];
  /** `cleanupPeriodDays` already in the account's settings.json. */
  retention?: number;
  /** A status line snapshot with one five-hour window this percentage used. */
  snapshotUsed?: number;
  /** `claude -p /usage` leaves a `usage-started` file before it answers. */
  usageMarker?: boolean;
}

const shellText = (lines: string[]) =>
  lines.map((line) => line.replace(/'/g, `'"'"'`).replace(/%/g, '%%')).join('\\n');

function profile(): string {
  return profiles.create({ name: `p-${randomUUID().slice(0, 8)}`, branch_prefix: '' }).id;
}

function account(profileId: string, label: string, fake: FakeAccount = {}): Account {
  const dir = paths.accountConfigDir(profileId, 'claude-code', label);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(dir, 'fake-claude.sh'),
    [
      'case "$1" in',
      `  auth) ${fake.auth ?? `printf '{"loggedIn": ${fake.loggedIn ?? true}}\\n'`} ;;`,
      `  -p) ${fake.usageMarker ? ': > "$CLAUDE_CONFIG_DIR/usage-started"; ' : ''}printf '${shellText(fake.usage ?? [])}\\n' ;;`,
      `  mcp) printf '${shellText(fake.mcp ?? [])}\\n' ;;`,
      'esac',
      '',
    ].join('\n'),
  );
  if (fake.retention !== undefined) {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ cleanupPeriodDays: fake.retention }),
    );
  }
  if (fake.snapshotUsed !== undefined) {
    const now = Date.now();
    writeFileSync(
      join(dir, 'puddle-status.json'),
      JSON.stringify({
        captured_at: new Date(now - 60_000).toISOString(),
        context_used_percentage: null,
        total_cost_usd: null,
        model: null,
        rate_limits: {
          five_hour: {
            used_percentage: fake.snapshotUsed,
            resets_at: Math.floor((now + 3_600_000) / 1000),
          },
        },
      }),
    );
  }
  return accounts.create({
    profile_id: profileId,
    agent_type: 'claude-code',
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

function calls(target: Account): { env: string; args: string }[] {
  const file = join(target.config_dir, 'fake-calls');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [env, args] = line.split('|');
      return { env: env!, args: args! };
    });
}

/** Parses a 200 reply and checks it holds no secret or file content. */
async function parity(profileId: string, agent = 'claude-code') {
  const response = await app.request(`/api/profiles/${profileId}/parity?agent=${agent}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(text).not.toContain('MARKER');
  return profileParitySchema.parse(JSON.parse(text));
}

async function connectors(profileId: string) {
  const response = await app.request(
    `/api/profiles/${profileId}/parity/connectors?agent=claude-code`,
    { method: 'POST' },
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(text).not.toContain('MARKER');
  return connectorsCheckResponseSchema.parse(JSON.parse(text));
}

describe('GET /api/profiles/:id/parity', () => {
  it('checks each login live without the API key in the daemon environment', async () => {
    const p = profile();
    const inside = account(p, 'inside');
    const out = account(p, 'out', { loggedIn: false });

    const reply = await parity(p);

    expect(reply.accounts.map((a) => [a.account_id, a.login_check, a.logged_in])).toEqual([
      [inside.id, 'checked', true],
      [out.id, 'checked', false],
    ]);
    const all = [...calls(inside), ...calls(out)];
    expect(all.some((call) => call.args === 'auth status')).toBe(true);
    expect(all.every((call) => call.env === '')).toBe(true);
    // A positive answer corrects the stored flag. A negative one leaves it.
    expect(accounts.get(inside.id).logged_in).toBe(true);
    expect(accounts.get(out.id).logged_in).toBe(false);
    // A logged-out account is never asked for its usage.
    expect(calls(out).some((call) => call.args.startsWith('-p'))).toBe(false);
  });

  it('reports usage from both sources and the capacity target selection would read', async () => {
    const p = profile();
    const before = Date.now();
    const busy = account(p, 'busy', {
      usage: ['Current session: 30% used · resets 4am', 'Current week (all models): 10% used'],
      snapshotUsed: 45,
    });
    // Windows already kept, as the profile popover's read leaves them.
    await claudeCode.subscriptionUsage!(busy);

    const [entry] = (await parity(p)).accounts;

    // Fresh live windows: no second usage read, the kept windows still count.
    expect(calls(busy).filter((call) => call.args.startsWith('-p'))).toHaveLength(1);

    expect(entry!.account_id).toBe(busy.id);
    expect(entry!.usage.windows).toEqual([
      { key: 'session', label: 'session', used_percentage: 30, resets: '4am' },
      { key: 'week-all-models', label: 'week (all models)', used_percentage: 10, resets: null },
    ]);
    expect(Date.parse(entry!.usage.captured_at!)).toBeGreaterThanOrEqual(before);
    expect(entry!.usage.live_report?.windows).toEqual([
      expect.objectContaining({ key: 'five_hour', used_percentage: 45 }),
    ]);
    expect(entry!.usage.remaining_percentage).toBe(55);
    expect(entry!.usage.source).toBe('both');
  });

  it('applies the retention floor first and reports the effective value', async () => {
    const p = profile();
    const low = account(p, 'low', { retention: 30 });
    const high = account(p, 'high', { retention: 9000 });

    const reply = await parity(p);

    expect(reply.accounts.map((a) => a.retention_days)).toEqual([3650, 9000]);
    const settings = JSON.parse(readFileSync(join(low.config_dir, 'settings.json'), 'utf8')) as {
      cleanupPeriodDays: number;
    };
    expect(settings.cleanupPeriodDays).toBe(3650);
    expect(calls(high).length).toBeGreaterThan(0);
  });

  it('starts nothing for an account whose retention floor cannot be confirmed', async () => {
    const p = profile();
    const linked = account(p, 'linked');
    const elsewhere = join(home, `settings-${randomUUID()}.json`);
    writeFileSync(elsewhere, '{}');
    symlinkSync(elsewhere, join(linked.config_dir, 'settings.json'));
    const fine = account(p, 'fine');

    const reply = await parity(p);

    expect(reply.accounts[0]).toEqual(
      expect.objectContaining({
        login_check: 'retention_unconfirmed',
        logged_in: null,
        retention_days: null,
      }),
    );
    expect(calls(linked)).toEqual([]);
    expect(reply.accounts[1]!.login_check).toBe('checked');
    expect(calls(fine).length).toBeGreaterThan(0);
  });

  it('starts nothing while the agent is not installed', async () => {
    const p = profile();
    const lonely = account(p, 'lonely');
    const empty = join(home, `empty-${randomUUID()}`);
    mkdirSync(empty);
    vi.stubEnv('PATH', empty);
    clearBinaryCache();

    const [entry] = (await parity(p)).accounts;

    expect(entry!.login_check).toBe('not_installed');
    expect(entry!.usage.remaining_percentage).toBeNull();
    expect(calls(lonely)).toEqual([]);
  });

  it('lists every shared config category, states only, while shared config is on', async () => {
    const p = profile();
    profiles.patchSettings(p, { sharedAgentConfig: true });
    const sharedDir = paths.profileSharedDir(p, 'claude-code');
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(join(sharedDir, 'CLAUDE.md'), '# shared rules MARKER-shared\n');
    const synced = account(p, 'synced');
    writeFileSync(join(synced.config_dir, 'CLAUDE.md'), '# shared rules MARKER-shared\n');
    const edited = account(p, 'edited');
    writeFileSync(join(edited.config_dir, 'CLAUDE.md'), '# own rules MARKER-local\n');
    // Server configs carry secrets: only names and digests may reach the reply.
    const server = { command: 'docs-server', env: { TOKEN: 'MARKER-shared-server' } };
    writeFileSync(join(sharedDir, 'mcp.json'), JSON.stringify({ mcpServers: { docs: server } }));
    const own = { command: 'own-server', args: ['--token', 'MARKER-own-server'] };
    const claudeJson = JSON.stringify({ userID: 'MARKER-user', mcpServers: { own } });
    writeFileSync(join(edited.config_dir, '.claude.json'), claudeJson);

    const reply = await parity(p);

    for (const entry of reply.accounts) {
      expect(entry.config.shared_config).toBe(true);
      expect(entry.config.error).toBeNull();
      expect(Object.keys(entry.config.categories).sort()).toEqual(
        [...sharedConfigCategorySchema.options].sort(),
      );
      expect(entry.config.categories.mcp_servers.checked).toBe(true);
      expect(entry.config.categories.memory.checked).toBe(false);
      expect(entry.config.categories.agents.checked).toBe(true);
    }
    const claudeMd = (index: number) => reply.accounts[index]!.config.categories.claude_md;
    expect(claudeMd(0).items).toEqual([
      expect.objectContaining({ name: 'CLAUDE.md', state: 'in_sync' }),
    ]);
    expect(claudeMd(1).items).toEqual([
      expect.objectContaining({ name: 'CLAUDE.md', state: 'local_change' }),
    ]);
    expect(claudeMd(1).items[0]!.account_sha256).toMatch(/^[0-9a-f]{64}$/);
    const servers = (index: number) =>
      reply.accounts[index]!.config.categories.mcp_servers.items.map((i) => [i.name, i.state]);
    expect(servers(0)).toEqual([['docs', 'missing']]);
    expect(servers(1)).toEqual([
      ['docs', 'missing'],
      ['own', 'extra'],
    ]);
    // A GET compares only: the account copy that differs is left as it was.
    expect(readFileSync(join(edited.config_dir, 'CLAUDE.md'), 'utf8')).toContain('MARKER-local');
    expect(readFileSync(join(edited.config_dir, '.claude.json'), 'utf8')).toBe(claudeJson);
  });

  it("names no skills/puddle-history while Puddle's history skill copy is installed (M14a)", async () => {
    const p = profile();
    profiles.patchSettings(p, { sharedAgentConfig: true });
    mkdirSync(join(paths.profileSharedDir(p, 'claude-code'), 'skills'), { recursive: true });
    const work = account(p, 'skilled');
    expect((await reconcileClaudeHistorySkill(work.config_dir, true)).state).toBe('installed');

    const [entry] = (await parity(p)).accounts;

    expect(entry!.config.categories.skills.checked).toBe(true);
    const names = Object.values(entry!.config.categories).flatMap((c) =>
      c.items.map((i) => i.name),
    );
    expect(names.filter((name) => name.toLowerCase().includes('puddle-history'))).toEqual([]);
  });

  it('marks no category checked while shared config is off', async () => {
    const p = profile();
    account(p, 'plain');

    const [entry] = (await parity(p)).accounts;

    expect(entry!.config.shared_config).toBe(false);
    expect(Object.values(entry!.config.categories).every((c) => !c.checked)).toBe(true);
  });

  it('leaves connectors unchecked and runs no listing until requested', async () => {
    const p = profile();
    const quiet = account(p, 'quiet', { mcp: MCP_LIST });

    const reply = await parity(p);

    expect(reply.connectors_url).toBe('https://claude.ai/customize/connectors');
    expect(reply.accounts[0]!.connectors).toEqual({
      state: 'not_checked',
      names: [],
      missing: [],
    });
    expect(calls(quiet).some((call) => call.args.startsWith('mcp'))).toBe(false);
  });

  it('fails closed for an account whose check throws and still answers for the others', async () => {
    const p = profile();
    const broken = account(p, 'broken', { usage: ['Current session: 10% used'] });
    const fine = account(p, 'fine', { usage: ['Current session: 20% used'] });
    const real = claudeCode.subscriptionUsage!.bind(claudeCode);
    vi.spyOn(claudeCode, 'subscriptionUsage').mockImplementation(async (target) => {
      if (target.id === broken.id) throw new Error('output MARKER-leak');
      return real(target);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const reply = await parity(p);

    expect(reply.accounts.map((a) => [a.account_id, a.usage.remaining_percentage])).toEqual([
      [broken.id, null],
      [fine.id, 80],
    ]);
    expect(reply.accounts[0]!.logged_in).toBe(true);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('MARKER');
  });

  it('reports a login check that fails as failed, not as logged out', async () => {
    const p = profile();
    const crashed = account(p, 'crashed', { auth: `echo MARKER-err >&2; exit 3` });
    const garbled = account(p, 'garbled', { auth: `printf 'MARKER-out\\n'` });
    const fine = account(p, 'fine', { usage: ['Current session: 20% used'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const reply = await parity(p);

    expect(reply.accounts.map((a) => [a.account_id, a.login_check, a.logged_in])).toEqual([
      [crashed.id, 'failed', null],
      [garbled.id, 'failed', null],
      [fine.id, 'checked', true],
    ]);
    expect(reply.accounts[2]!.usage.remaining_percentage).toBe(80);
    expect(calls(crashed).some((call) => call.args.startsWith('-p'))).toBe(false);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('MARKER');
  });

  it('starts one auth status per account for two reads within a minute', async () => {
    const p = profile();
    const first = account(p, 'first');
    const second = account(p, 'second');
    const auth = (target: Account) =>
      calls(target).filter((call) => call.args === 'auth status').length;

    await parity(p);
    loginClock += 59_000;
    const again = await parity(p);

    expect(again.accounts.map((a) => [a.login_check, a.logged_in])).toEqual([
      ['checked', true],
      ['checked', true],
    ]);
    expect([auth(first), auth(second)]).toEqual([1, 1]);
    // Past the minute, each account is asked again.
    loginClock += 1_000;
    await parity(p);
    expect([auth(first), auth(second)]).toEqual([2, 2]);
  });

  // The kept L3 budget check: a second read within the minute starts no process and
  // answers within 200 ms, though each `auth status` here takes two seconds.
  it('answers a second read within the minute at once, with a slow login check', async () => {
    const p = profile();
    const slow = [
      account(p, 'slow-a', {
        auth: `/bin/sleep 2; printf '{"loggedIn": true}\\n'`,
        usage: ['Current session: 20% used'],
      }),
      account(p, 'slow-b', {
        auth: `/bin/sleep 2; printf '{"loggedIn": true}\\n'`,
        usage: ['Current session: 30% used'],
      }),
    ];
    const timed = async () => {
      const started = performance.now();
      const reply = await parity(p);
      return { reply, ms: Math.round(performance.now() - started) };
    };

    const first = await timed();
    loginClock += 30_000;
    const second = await timed();

    console.log(`L3 parity reads, two accounts: first ${first.ms} ms, second ${second.ms} ms`);
    expect(second.reply.accounts.map((a) => a.usage.remaining_percentage)).toEqual([80, 70]);
    expect(second.ms).toBeLessThan(200);
    for (const target of slow) {
      expect(calls(target).filter((call) => call.args === 'auth status')).toHaveLength(1);
      expect(calls(target).filter((call) => call.args.startsWith('-p'))).toHaveLength(1);
    }
  }, 20_000);

  it('asks again after a negative answer', async () => {
    const p = profile();
    const out = account(p, 'out', { loggedIn: false });

    await parity(p);
    const again = await parity(p);

    expect(again.accounts[0]!.logged_in).toBe(false);
    expect(calls(out).filter((call) => call.args === 'auth status')).toHaveLength(2);
  });

  it('asks again once the account is cleared, as a login terminal exit does', async () => {
    const p = profile();
    const target = account(p, 'target');
    await parity(p);
    loginAnswers.clear(target.id);
    await parity(p);
    expect(calls(target).filter((call) => call.args === 'auth status')).toHaveLength(2);
  });

  it('shares the cached answer with the connectors check', async () => {
    const p = profile();
    const target = account(p, 'target', { mcp: MCP_LIST });
    await parity(p);
    await connectors(p);
    expect(calls(target).filter((call) => call.args === 'auth status')).toHaveLength(1);
    expect(calls(target).filter((call) => call.args === 'mcp list')).toHaveLength(1);
  });

  it('reads usage while the login check runs for an account stored as logged in', async () => {
    const p = profile();
    // The login answer waits (up to 2 s) for the usage read to have started.
    // In series it would never start first, so no overlap is recorded.
    const target = account(p, 'overlap', {
      auth: [
        'i=0',
        'while [ ! -e "$CLAUDE_CONFIG_DIR/usage-started" ] && [ $i -lt 20 ]; do /bin/sleep 0.1; i=$((i+1)); done',
        `if [ -e "$CLAUDE_CONFIG_DIR/usage-started" ]; then echo overlapped > "$CLAUDE_CONFIG_DIR/overlap"; fi`,
        `printf '{"loggedIn": true}\\n'`,
      ].join('; '),
      usage: ['Current session: 20% used'],
      usageMarker: true,
    });
    accounts.setLoggedIn(target.id, true);

    const [entry] = (await parity(p)).accounts;

    expect(existsSync(join(target.config_dir, 'overlap'))).toBe(true);
    expect(entry!.usage.remaining_percentage).toBe(80);
  });

  it('starts no usage read when fresh live windows exist and none is kept', async () => {
    const p = profile();
    const live = account(p, 'live', { usage: ['Current session: 30% used'], snapshotUsed: 45 });

    const [entry] = (await parity(p)).accounts;

    expect(calls(live).some((call) => call.args.startsWith('-p'))).toBe(false);
    expect(entry!.usage.windows).toBeNull();
    expect(entry!.usage.remaining_percentage).toBe(55);
    expect(entry!.usage.source).toBe('live_report');
  });

  it('refuses a missing or unknown agent and an unknown profile', async () => {
    const p = profile();
    expect((await app.request(`/api/profiles/${p}/parity`)).status).toBe(400);
    expect((await app.request(`/api/profiles/${p}/parity?agent=nope`)).status).toBe(404);
    expect((await app.request(`/api/profiles/0000000000/parity?agent=claude-code`)).status).toBe(
      404,
    );
  });

  it('answers an agent without accounts or parity hooks with what it has', async () => {
    const p = profile();
    account(p, 'claude');
    const reply = await parity(p, 'fake');
    expect(reply).toEqual({ agent_type: 'fake', connectors_url: null, accounts: [] });
  });
});

describe('POST /api/profiles/:id/parity/connectors', () => {
  it('lists connector names per logged-in account and what each lacks', async () => {
    const p = profile();
    const full = account(p, 'full', { mcp: MCP_LIST });
    const bare = account(p, 'bare', { mcp: ['No MCP servers configured.'] });
    const out = account(p, 'out', { loggedIn: false, mcp: MCP_LIST });

    const reply = await connectors(p);

    expect(reply.connectors_url).toBe('https://claude.ai/customize/connectors');
    expect(reply.accounts).toEqual([
      {
        account_id: full.id,
        connectors: { state: 'checked', names: ['claude.ai Gmail'], missing: [] },
      },
      {
        account_id: bare.id,
        connectors: { state: 'not_listed', names: [], missing: ['claude.ai Gmail'] },
      },
      { account_id: out.id, connectors: { state: 'logged_out', names: [], missing: [] } },
    ]);
    expect(calls(out).some((call) => call.args.startsWith('mcp'))).toBe(false);
    expect([...calls(full), ...calls(bare)].every((call) => call.env === '')).toBe(true);
  });

  it('answers failed, not logged out, when the login check fails', async () => {
    const p = profile();
    const crashed = account(p, 'crashed', { auth: 'exit 3', mcp: MCP_LIST });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const reply = await connectors(p);

    expect(reply.accounts).toEqual([
      { account_id: crashed.id, connectors: { state: 'failed', names: [], missing: [] } },
    ]);
    expect(calls(crashed).some((call) => call.args.startsWith('mcp'))).toBe(false);
  });
});

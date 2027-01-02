import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedConfigApplyResponseSchema, type Account } from '@puddle/shared';
import { JsonFileError } from '../../src/agents/accounts/json-file.js';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import { LEDGER_FILE } from '../../src/agents/accounts/shared-files.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError } from '../../src/http/errors.js';
import { profileRoutes } from '../../src/http/routes/profiles.js';
import { fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * The shared config routes (SPEC §6, fork protocol 49): apply after the owner
 * edits the shared folder, adopt ("Make this the shared version") and reset
 * ("Use shared"). Every reply names items and states, never file content.
 */

const SHARED_TEXT = '# shared rules, marker 7d1f\n';
const LOCAL_TEXT = '# edited in the account, marker 93ab\n';

let fx: Fixture;
let app: Hono;
/** The accounts the manager's activity check calls idle. */
let idle: Set<number>;

beforeEach(() => {
  fx = fixture();
  idle = new Set();
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  const adapters = new AdapterRegistry([claudeCode, fakeAdapter()]);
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
        isAccountIdle: (id) => idle.has(id),
      }),
    }),
  );
});

function account(label: string, agentType = 'claude-code', profileId = fx.ids.profile): Account {
  const dir = fx.paths.accountConfigDir(profileId, agentType, label);
  mkdirSync(dir, { recursive: true });
  return fx.stores.accounts.create({
    profile_id: profileId,
    agent_type: agentType,
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

function turnOn(profileId = fx.ids.profile): void {
  fx.stores.profiles.patchSettings(profileId, { sharedAgentConfig: true });
}

const sharedDir = (profileId = fx.ids.profile) =>
  fx.paths.profileSharedDir(profileId, 'claude-code');
const sharedClaudeMd = (profileId = fx.ids.profile) => join(sharedDir(profileId), 'CLAUDE.md');
const accountClaudeMd = (a: Account) => join(a.config_dir, 'CLAUDE.md');
const read = (path: string) => readFileSync(path, 'utf8');

/** Writes the owner's shared CLAUDE.md into an existing folder, so no seed runs. */
function writeShared(text: string, profileId = fx.ids.profile): void {
  mkdirSync(sharedDir(profileId), { recursive: true });
  writeFileSync(sharedClaudeMd(profileId), text);
}

function post(path: string, body?: unknown, profileId = fx.ids.profile) {
  return app.request(`/api/profiles/${profileId}/shared-config/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Parses a 200 reply and checks it holds no file content. */
async function report(response: Response) {
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(text).not.toContain('marker');
  return sharedConfigApplyResponseSchema.parse(JSON.parse(text));
}

async function errorCode(response: Response): Promise<string> {
  const text = await response.text();
  expect(text).not.toContain('marker');
  return (JSON.parse(text) as { error: { code: string } }).error.code;
}

const item = (state: string, changed: boolean) =>
  expect.objectContaining({ category: 'claude_md', name: 'CLAUDE.md', state, changed }) as unknown;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('POST /api/profiles/:id/shared-config/apply', () => {
  it('copies the shared folder into every account of the profile and reports each', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const work = account('work');
    const home = account('home');
    const fake = account('fake', 'fake');
    const other = fx.stores.profiles.create({ name: 'other', branch_prefix: '' });
    turnOn(other.id);
    const foreign = account('foreign', 'claude-code', other.id);

    const body = await report(await post('apply'));

    expect(read(accountClaudeMd(work))).toBe(SHARED_TEXT);
    expect(read(accountClaudeMd(home))).toBe(SHARED_TEXT);
    expect(existsSync(accountClaudeMd(fake))).toBe(false);
    expect(existsSync(accountClaudeMd(foreign))).toBe(false);
    expect(body.accounts).toEqual([
      {
        account_id: work.id,
        agent_type: 'claude-code',
        items: [item('in_sync', true)],
        error: null,
      },
      {
        account_id: home.id,
        agent_type: 'claude-code',
        items: [item('in_sync', true)],
        error: null,
      },
    ]);
  });

  it('leaves a local change alone, reports it, and reports a failed account by itself', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const edited = account('edited');
    writeFileSync(accountClaudeMd(edited), LOCAL_TEXT);
    const broken = account('broken');
    writeFileSync(join(broken.config_dir, LEDGER_FILE), '{ marker');
    const fresh = account('fresh');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const body = await report(await post('apply'));
      expect(body.accounts.map((a) => a.account_id)).toEqual([edited.id, broken.id, fresh.id]);
      expect(body.accounts[0]!.items).toEqual([item('local_change', false)]);
      expect(body.accounts[1]!.items).toEqual([]);
      expect(body.accounts[1]!.error).toEqual(expect.any(String));
      expect(body.accounts[2]!.items).toEqual([item('in_sync', true)]);
    } finally {
      warn.mockRestore();
    }
    expect(read(accountClaudeMd(edited))).toBe(LOCAL_TEXT);
    expect(existsSync(accountClaudeMd(broken))).toBe(false);
    expect(read(accountClaudeMd(fresh))).toBe(SHARED_TEXT);
  });

  it('refuses with 409 while shared config is off and writes nothing', async () => {
    const work = account('work');
    const response = await post('apply');
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('shared_config_off');
    expect(existsSync(sharedDir())).toBe(false);
    expect(existsSync(accountClaudeMd(work))).toBe(false);
  });

  it('answers 404 for a profile that does not exist', async () => {
    const response = await post('apply', undefined, 'ffffffffff');
    expect(response.status).toBe(404);
  });
});

describe('POST /api/profiles/:id/shared-config/adopt', () => {
  it("makes one account's copy the shared version and propagates it", async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const source = account('source');
    const follower = account('follower');
    const keeper = account('keeper');
    await report(await post('apply'));
    writeFileSync(accountClaudeMd(source), LOCAL_TEXT);
    writeFileSync(accountClaudeMd(keeper), '# keeper marker\n');

    const body = await report(
      await post('adopt', { account_id: source.id, category: 'claude_md', name: 'CLAUDE.md' }),
    );

    expect(read(sharedClaudeMd())).toBe(LOCAL_TEXT);
    expect(read(accountClaudeMd(source))).toBe(LOCAL_TEXT);
    expect(read(accountClaudeMd(follower))).toBe(LOCAL_TEXT);
    expect(read(accountClaudeMd(keeper))).toBe('# keeper marker\n');
    expect(body.accounts).toEqual([
      {
        account_id: source.id,
        agent_type: 'claude-code',
        items: [item('in_sync', false)],
        error: null,
      },
      {
        account_id: follower.id,
        agent_type: 'claude-code',
        items: [item('in_sync', true)],
        error: null,
      },
      {
        account_id: keeper.id,
        agent_type: 'claude-code',
        items: [item('local_change', false)],
        error: null,
      },
    ]);
  });

  it('creates the shared file when the shared folder has none', async () => {
    turnOn();
    mkdirSync(sharedDir(), { recursive: true });
    const source = account('source');
    writeFileSync(accountClaudeMd(source), LOCAL_TEXT);
    const body = await report(
      await post('adopt', { account_id: source.id, category: 'claude_md', name: 'CLAUDE.md' }),
    );
    expect(read(sharedClaudeMd())).toBe(LOCAL_TEXT);
    expect(body.accounts[0]!.items).toEqual([item('in_sync', false)]);
  });

  it('refuses with 409 when the account has no copy', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const empty = account('empty');
    const response = await post('adopt', {
      account_id: empty.id,
      category: 'claude_md',
      name: 'CLAUDE.md',
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('shared_item_absent');
    expect(read(sharedClaudeMd())).toBe(SHARED_TEXT);
  });

  it('refuses with 409 when the account copy is a symlink, and follows nothing', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const linked = account('linked');
    const outside = join(fx.paths.home, 'outside.md');
    writeFileSync(outside, '# outside marker\n');
    symlinkSync(outside, accountClaudeMd(linked));
    const response = await post('adopt', {
      account_id: linked.id,
      category: 'claude_md',
      name: 'CLAUDE.md',
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('shared_item_conflict');
    expect(read(sharedClaudeMd())).toBe(SHARED_TEXT);
    expect(lstatSync(accountClaudeMd(linked)).isSymbolicLink()).toBe(true);
    expect(readlinkSync(accountClaudeMd(linked))).toBe(outside);
  });
});

describe('POST /api/profiles/:id/shared-config/reset', () => {
  it('overwrites one account copy with the shared version and records it', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const edited = account('edited');
    const other = account('other');
    writeFileSync(accountClaudeMd(other), '# other marker\n');
    writeFileSync(accountClaudeMd(edited), LOCAL_TEXT);

    const body = await report(
      await post('reset', { account_id: edited.id, category: 'claude_md', name: 'CLAUDE.md' }),
    );

    expect(read(accountClaudeMd(edited))).toBe(SHARED_TEXT);
    expect(read(accountClaudeMd(other))).toBe('# other marker\n');
    expect(body.accounts).toEqual([
      {
        account_id: edited.id,
        agent_type: 'claude-code',
        items: [item('in_sync', true)],
        error: null,
      },
    ]);
    // The ledger now records the shared version, so a later apply keeps it in sync.
    const again = await report(await post('apply'));
    expect(again.accounts.find((a) => a.account_id === edited.id)!.items).toEqual([
      item('in_sync', false),
    ]);
  });

  it('refuses with 409 when the shared folder has no such file', async () => {
    turnOn();
    mkdirSync(sharedDir(), { recursive: true });
    const edited = account('edited');
    writeFileSync(accountClaudeMd(edited), LOCAL_TEXT);
    const response = await post('reset', {
      account_id: edited.id,
      category: 'claude_md',
      name: 'CLAUDE.md',
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('shared_item_absent');
    expect(read(accountClaudeMd(edited))).toBe(LOCAL_TEXT);
  });
});

describe('expected digests', () => {
  it('a report carries the digests of both sides, never their content', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const edited = account('edited');
    writeFileSync(accountClaudeMd(edited), LOCAL_TEXT);
    const body = await report(await post('apply'));
    expect(body.accounts[0]!.items).toEqual([
      {
        category: 'claude_md',
        name: 'CLAUDE.md',
        state: 'local_change',
        changed: false,
        account_sha256: sha256(LOCAL_TEXT),
        shared_sha256: sha256(SHARED_TEXT),
      },
    ]);
  });

  it('reset refuses with 409 when the account copy changed after the owner reviewed it', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const edited = account('edited');
    writeFileSync(accountClaudeMd(edited), LOCAL_TEXT);
    const reviewed = (await report(await post('apply'))).accounts[0]!.items[0]!;
    writeFileSync(accountClaudeMd(edited), '# newer memory marker\n');
    const response = await post('reset', {
      account_id: edited.id,
      category: 'claude_md',
      name: 'CLAUDE.md',
      expected_account_sha256: reviewed.account_sha256,
      expected_shared_sha256: reviewed.shared_sha256,
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('shared_item_changed');
    expect(read(accountClaudeMd(edited))).toBe('# newer memory marker\n');
  });

  it('adopt refuses with 409 when the shared file changed after the owner reviewed it', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const source = account('source');
    writeFileSync(accountClaudeMd(source), LOCAL_TEXT);
    const reviewed = (await report(await post('apply'))).accounts[0]!.items[0]!;
    writeShared('# owner edit marker\n');
    const response = await post('adopt', {
      account_id: source.id,
      category: 'claude_md',
      name: 'CLAUDE.md',
      expected_account_sha256: reviewed.account_sha256,
      expected_shared_sha256: reviewed.shared_sha256,
    });
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe('shared_item_changed');
    expect(read(sharedClaudeMd())).toBe('# owner edit marker\n');
  });

  it('acts when the reviewed digests still match', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const edited = account('edited');
    writeFileSync(accountClaudeMd(edited), LOCAL_TEXT);
    const reviewed = (await report(await post('apply'))).accounts[0]!.items[0]!;
    const body = await report(
      await post('reset', {
        account_id: edited.id,
        category: 'claude_md',
        name: 'CLAUDE.md',
        expected_account_sha256: reviewed.account_sha256,
        expected_shared_sha256: reviewed.shared_sha256,
      }),
    );
    expect(read(accountClaudeMd(edited))).toBe(SHARED_TEXT);
    expect(body.accounts[0]!.items).toEqual([item('in_sync', true)]);
  });
});

describe('adopt and reset refusals', () => {
  for (const action of ['adopt', 'reset'] as const) {
    it(`${action}: refuses unknown categories, foreign or unknown accounts and unmanaged names`, async () => {
      turnOn();
      writeShared(SHARED_TEXT);
      const work = account('work');
      writeFileSync(accountClaudeMd(work), LOCAL_TEXT);
      const fake = account('fake', 'fake');
      const other = fx.stores.profiles.create({ name: 'other', branch_prefix: '' });
      turnOn(other.id);
      const foreign = account('foreign', 'claude-code', other.id);
      writeFileSync(accountClaudeMd(foreign), LOCAL_TEXT);

      const cases: Array<[unknown, number, string]> = [
        [
          { account_id: work.id, category: 'credentials', name: 'CLAUDE.md' },
          400,
          'invalid_request',
        ],
        [{ account_id: work.id, category: 'claude_md' }, 400, 'invalid_request'],
        [{ account_id: foreign.id, category: 'claude_md', name: 'CLAUDE.md' }, 404, 'not_found'],
        [{ account_id: 9999, category: 'claude_md', name: 'CLAUDE.md' }, 404, 'not_found'],
        [{ account_id: fake.id, category: 'claude_md', name: 'CLAUDE.md' }, 404, 'not_found'],
        [{ account_id: work.id, category: 'claude_md', name: '../CLAUDE.md' }, 404, 'not_found'],
        [{ account_id: work.id, category: 'settings', name: 'CLAUDE.md' }, 404, 'not_found'],
        [
          { account_id: work.id, category: 'claude_md', name: '.credentials.json' },
          404,
          'not_found',
        ],
      ];
      for (const [body, status, code] of cases) {
        const response = await post(action, body);
        expect(response.status, JSON.stringify(body)).toBe(status);
        expect(await errorCode(response)).toBe(code);
      }
      expect(read(sharedClaudeMd())).toBe(SHARED_TEXT);
      expect(read(accountClaudeMd(work))).toBe(LOCAL_TEXT);
      expect(read(accountClaudeMd(foreign))).toBe(LOCAL_TEXT);
      expect(existsSync(sharedClaudeMd(other.id))).toBe(false);
    });

    it(`${action}: refuses with 409 while shared config is off`, async () => {
      const work = account('work');
      writeFileSync(accountClaudeMd(work), LOCAL_TEXT);
      const response = await post(action, {
        account_id: work.id,
        category: 'claude_md',
        name: 'CLAUDE.md',
      });
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe('shared_config_off');
      expect(existsSync(sharedDir())).toBe(false);
      expect(read(accountClaudeMd(work))).toBe(LOCAL_TEXT);
    });

    it(`${action}: refuses with 409 corrupt_ledger on a corrupt ledger and writes nothing`, async () => {
      turnOn();
      writeShared(SHARED_TEXT);
      const work = account('work');
      writeFileSync(accountClaudeMd(work), LOCAL_TEXT);
      writeFileSync(join(work.config_dir, LEDGER_FILE), '{ marker');
      const response = await post(action, {
        account_id: work.id,
        category: 'claude_md',
        name: 'CLAUDE.md',
      });
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe('corrupt_ledger');
      expect(read(sharedClaudeMd())).toBe(SHARED_TEXT);
      expect(read(accountClaudeMd(work))).toBe(LOCAL_TEXT);
    });

    it(`${action}: a contended ledger is 409 ledger_contended, not corrupt_ledger`, async () => {
      turnOn();
      const work = account('work');
      const contended = () => Promise.reject(new JsonFileError('contended', 'ledger'));
      const stubbed = new Hono();
      stubbed.onError((err, c) =>
        err instanceof ApiError
          ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
          : c.json({ error: { code: 'internal', message: String(err) } }, 500),
      );
      stubbed.route(
        '/api/profiles',
        profileRoutes({
          ...fx.stores,
          ...fx,
          adapters: new AdapterRegistry([claudeCode]),
          sharedConfig: {
            enable: () => Promise.resolve(),
            checkProfile: () => Promise.resolve(),
            isEnabled: () => true,
            applyProfile: () => Promise.resolve([]),
            adoptItem: contended,
            resetItem: contended,
          },
        }),
      );
      const response = await stubbed.request(
        `/api/profiles/${fx.ids.profile}/shared-config/${action}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ account_id: work.id, category: 'claude_md', name: 'CLAUDE.md' }),
        },
      );
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe('ledger_contended');
    });
  }
});

describe('POST /api/profiles/:id/shared-config/apply with a settings overlay', () => {
  const overlay = () => join(sharedDir(), 'settings.json');
  const settingsOf = (a: Account) =>
    JSON.parse(read(join(a.config_dir, 'settings.json'))) as Record<string, unknown>;

  it('merges the overlay keys into every account and reports keys, never values', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    writeFileSync(overlay(), JSON.stringify({ model: 'opus marker', env: { A: 'marker' } }));
    const work = account('work');
    const home = account('home');

    const body = await report(await post('apply'));

    for (const a of [work, home]) {
      expect(settingsOf(a)).toEqual({ model: 'opus marker', env: { A: 'marker' } });
    }
    expect(body.accounts[0]!.items.filter((i) => i.category === 'settings')).toEqual([
      expect.objectContaining({ name: 'env', state: 'in_sync', changed: true }),
      expect.objectContaining({ name: 'model', state: 'in_sync', changed: true }),
    ]);
  });

  it.each(['hooks', 'statusLine', 'cleanupPeriodDays'])(
    'refuses an overlay carrying %s with 400 naming the key and writes nothing',
    async (key) => {
      turnOn();
      writeShared(SHARED_TEXT);
      writeFileSync(overlay(), JSON.stringify({ model: 'opus', [key]: 0 }));
      const work = account('work');

      const response = await post('apply');

      expect(response.status).toBe(400);
      const text = await response.text();
      const error = (JSON.parse(text) as { error: { code: string; message: string } }).error;
      expect(error.code).toBe('invalid_shared_config');
      expect(error.message).toContain(key);
      expect(existsSync(join(work.config_dir, 'settings.json'))).toBe(false);
      expect(existsSync(accountClaudeMd(work))).toBe(false);
      expect(existsSync(join(work.config_dir, LEDGER_FILE))).toBe(false);
    },
  );

  it('refuses an overlay that is not valid JSON with 400 without quoting it', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    writeFileSync(overlay(), '{"model": "marker"');
    account('work');

    const response = await post('apply');

    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('invalid_shared_config');
  });
});

describe('shared MCP servers through the routes', () => {
  const mcpFile = () => join(sharedDir(), 'mcp.json');
  const serversOf = (a: Account) =>
    (JSON.parse(read(join(a.config_dir, '.claude.json'))) as { mcpServers?: unknown }).mcpServers;
  const docs = { type: 'stdio', command: 'docs-server', env: { TOKEN: 'marker-docs' } };

  function withClaudeJson(label: string, servers?: Record<string, unknown>): Account {
    const a = account(label);
    const details = { userID: `marker-${label}`, hasCompletedOnboarding: true };
    const value = servers === undefined ? details : { ...details, mcpServers: servers };
    writeFileSync(join(a.config_dir, '.claude.json'), JSON.stringify(value));
    return a;
  }

  it('apply writes servers into idle accounts only and reports names, never configs', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    writeFileSync(mcpFile(), JSON.stringify({ mcpServers: { docs } }));
    const busy = withClaudeJson('busy');
    const free = withClaudeJson('free');
    idle.add(free.id);

    const body = await report(await post('apply'));

    expect(serversOf(busy)).toBeUndefined();
    expect(serversOf(free)).toEqual({ docs });
    const states = body.accounts.map((a) =>
      a.items.filter((i) => i.category === 'mcp_servers').map((i) => [i.name, i.state]),
    );
    expect(states).toEqual([[['docs', 'missing']], [['docs', 'in_sync']]]);
  });

  it('refuses a shared server with neither command nor url with 400', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    writeFileSync(mcpFile(), JSON.stringify({ mcpServers: { docs: { env: { A: 'marker' } } } }));
    const free = withClaudeJson('free');
    idle.add(free.id);

    const response = await post('apply');

    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('invalid_shared_config');
    expect(serversOf(free)).toBeUndefined();
  });

  it('adopt adds one account server to mcp.json, and reset is not offered', async () => {
    turnOn();
    writeShared(SHARED_TEXT);
    const work = withClaudeJson('work', { docs });

    const body = await report(
      await post('adopt', { account_id: work.id, category: 'mcp_servers', name: 'docs' }),
    );

    expect(JSON.parse(read(mcpFile()))).toEqual({ mcpServers: { docs } });
    expect(body.accounts[0]!.items).toContainEqual(
      expect.objectContaining({ category: 'mcp_servers', name: 'docs', state: 'in_sync' }),
    );
    const target = { account_id: work.id, category: 'mcp_servers', name: 'docs' };
    const reset = await post('reset', target);
    expect(reset.status).toBe(404);
    expect(await errorCode(reset)).toBeTypeOf('string');
  });
});

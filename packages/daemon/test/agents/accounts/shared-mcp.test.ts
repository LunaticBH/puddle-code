import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileSharedConfig } from '../../../src/agents/accounts/shared-config.js';
import { LEDGER_FILE, SharedItemRefusal } from '../../../src/agents/accounts/shared-files.js';
import { withAccountProbe } from '../../../src/agents/accounts/probes.js';
import {
  SharedConfigInvalid,
  adoptKeyEntry,
  syncKeyOverlay,
} from '../../../src/agents/accounts/shared-keys.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { claudeMcpOverlay } from '../../../src/agents/claude-code/shared-mcp.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../../src/git/mutex.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';

/**
 * User-scope MCP server sync (SPEC §5, "Shared profile config"): the servers
 * in `shared/claude-code/mcp.json` are merged into the top-level `mcpServers`
 * key of each account's `.claude.json`, under the ledger, only while no live
 * session uses the account. Server configs can carry secrets, so they never
 * appear in a report, a refusal or a log line, and no `claude` process runs.
 */

const SECRET = 'secret-token-61f0';

let paths: PuddlePaths;
let profiles: ProfileStore;
let accounts: AccountStore;
let profileId: string;
let manager: ProfileSharedConfig;
/** The accounts the manager's idle check calls idle. */
let idle: Set<number>;
let logs: string[];

beforeEach(() => {
  paths = resolvePaths(mkdtempSync(join(tmpdir(), 'puddle-shared-mcp-')));
  ensureHome(paths);
  const db = openDatabase(paths.dbFile);
  profiles = new ProfileStore(db);
  accounts = new AccountStore(db);
  profileId = profiles.create({ name: 'main', branch_prefix: '' }).id;
  profiles.patchSettings(profileId, { sharedAgentConfig: true });
  idle = new Set();
  manager = new ProfileSharedConfig({
    accounts,
    adapters: new AdapterRegistry([claudeCode]),
    profiles,
    paths,
    mutex: new KeyedMutex(),
    isAccountIdle: (id) => idle.has(id),
  });
  mkdirSync(sharedDir(), { recursive: true });
  logs = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  // Every test checks that no server config reached the log.
  expect(logs.join('\n')).not.toContain(SECRET);
});

/** A Claude account with a `.claude.json` holding account details and its own keys. */
function account(label: string, claudeJson: Record<string, unknown> = details(label)): Account {
  const dir = paths.accountConfigDir(profileId, 'claude-code', label);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.claude.json'), JSON.stringify(claudeJson, null, 2));
  return accounts.create({
    profile_id: profileId,
    agent_type: 'claude-code',
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

function details(label: string): Record<string, unknown> {
  return {
    hasCompletedOnboarding: true,
    userID: `user-${label}`,
    oauthAccount: { emailAddress: `${label}@example.invalid`, organizationUuid: 'org-1' },
    projects: { '/repo': { allowedTools: [], history: [{ display: 'hi' }] } },
    numStartups: 7,
  };
}

const sharedDir = () => paths.profileSharedDir(profileId, 'claude-code');
const mcpFile = () => join(sharedDir(), 'mcp.json');
const claudeJsonFile = (a: Account) => join(a.config_dir, '.claude.json');

const server = (name: string) => ({
  type: 'stdio',
  command: `/usr/local/bin/${name}`,
  args: ['--port', '1'],
  env: { API_TOKEN: SECRET },
});

function writeShared(value: unknown): void {
  writeFileSync(mcpFile(), JSON.stringify(value, null, 2));
}

function claudeJson(a: Account): Record<string, unknown> {
  return JSON.parse(readFileSync(claudeJsonFile(a), 'utf8')) as Record<string, unknown>;
}

function ledger(a: Account): Record<string, unknown> {
  return JSON.parse(readFileSync(join(a.config_dir, LEDGER_FILE), 'utf8')) as Record<
    string,
    unknown
  >;
}

/** sha256 of the value's JSON with object keys sorted, as the ledger records it. */
function digest(value: unknown): string {
  const canonical = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (v !== null && typeof v === 'object') {
      const record = v as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`).join(',')}}`;
    }
    return JSON.stringify(v);
  };
  return createHash('sha256').update(canonical(value)).digest('hex');
}

async function mcpItems(a: Account) {
  const report = await manager.applyAccount(a);
  expect(JSON.stringify(report)).not.toContain(SECRET);
  return (report?.items ?? []).filter((item) => item.category === 'mcp_servers');
}

const item = (name: string, state: string, changed: boolean) =>
  expect.objectContaining({ category: 'mcp_servers', name, state, changed }) as unknown;

describe('MCP server sync', () => {
  it('changes only mcpServers in an idle account and keeps every other key deep-equal', async () => {
    const work = account('work');
    const before = claudeJson(work);
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);

    expect(await mcpItems(work)).toEqual([item('github', 'in_sync', true)]);

    const after = claudeJson(work);
    expect(after.mcpServers).toEqual({ github: server('github') });
    const { mcpServers: _servers, ...rest } = after;
    expect(rest).toEqual(before);
    expect(Object.keys(after)).toEqual([...Object.keys(before), 'mcpServers']);
    expect(ledger(work).mcpServers).toEqual({
      github: { sha256: digest(server('github')), written: true },
    });
  });

  it('leaves servers the account added itself alone and reports them as extra', async () => {
    const own = { type: 'stdio', command: 'own-server', env: { KEY: SECRET } };
    const work = account('work', { ...details('work'), mcpServers: { own } });
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);

    expect(await mcpItems(work)).toEqual([
      item('github', 'in_sync', true),
      item('own', 'extra', false),
    ]);
    expect(claudeJson(work).mcpServers).toEqual({ own, github: server('github') });
  });

  it('writes nothing while the account has a live session and applies once it is idle', async () => {
    const work = account('work');
    const before = readFileSync(claudeJsonFile(work), 'utf8');
    writeShared({ mcpServers: { github: server('github') } });

    expect(await mcpItems(work)).toEqual([item('github', 'missing', false)]);
    expect(readFileSync(claudeJsonFile(work), 'utf8')).toBe(before);
    if (existsSync(join(work.config_dir, LEDGER_FILE))) {
      expect(ledger(work).mcpServers).toBeUndefined();
    }

    // The pre-launch step passes its own answer for the launching account.
    const report = await manager.applyAccount(work, { accountIdle: true });
    expect(report?.items.filter((i) => i.category === 'mcp_servers')).toEqual([
      item('github', 'in_sync', true),
    ]);
    expect(claudeJson(work).mcpServers).toEqual({ github: server('github') });
  });

  it('applies the profile to idle accounts only', async () => {
    const work = account('work');
    const home = account('home');
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(home.id);

    const reports = await manager.applyProfile(profileId);

    expect(claudeJson(work).mcpServers).toBeUndefined();
    expect(claudeJson(home).mcpServers).toEqual({ github: server('github') });
    const states = reports.map((r) => r.items.find((i) => i.category === 'mcp_servers')?.state);
    expect(states).toEqual(['missing', 'in_sync']);
  });

  it('removes a server Puddle wrote once the shared file drops it, and keeps a changed one', async () => {
    const work = account('work');
    writeShared({ mcpServers: { github: server('github'), docs: server('docs') } });
    idle.add(work.id);
    await mcpItems(work);
    const edited = { ...server('docs'), args: ['--edited'] };
    const current = claudeJson(work);
    writeFileSync(
      claudeJsonFile(work),
      JSON.stringify({ ...current, mcpServers: { github: server('github'), docs: edited } }),
    );
    writeShared({ mcpServers: {} });

    expect(await mcpItems(work)).toEqual([
      item('docs', 'extra', false),
      item('github', 'in_sync', true),
    ]);
    expect(claudeJson(work).mcpServers).toEqual({ docs: edited });
    expect(ledger(work).mcpServers).toEqual({
      docs: { sha256: digest(server('docs')), written: true },
    });
  });

  it('leaves a server changed in the account alone as a local change', async () => {
    const work = account('work');
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);
    await mcpItems(work);
    const edited = { ...server('github'), args: ['--edited'] };
    writeFileSync(
      claudeJsonFile(work),
      JSON.stringify({ ...claudeJson(work), mcpServers: { github: edited } }),
    );
    writeShared({ mcpServers: { github: { ...server('github'), args: ['--newer'] } } });

    expect(await mcpItems(work)).toEqual([item('github', 'local_change', false)]);
    expect(claudeJson(work).mcpServers).toEqual({ github: edited });
  });

  it('aborts on a corrupt .claude.json without changing it', async () => {
    const work = account('work');
    writeFileSync(claudeJsonFile(work), `{ "oauthAccount": "${SECRET}", `);
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);

    const items = await mcpItems(work);

    expect(items).toEqual([item('.claude.json', 'conflict', false)]);
    expect(readFileSync(claudeJsonFile(work), 'utf8')).toBe(`{ "oauthAccount": "${SECRET}", `);
  });

  it('never follows a symlinked .claude.json', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'puddle-foreign-'));
    const foreign = join(outside, '.claude.json');
    writeFileSync(foreign, '{"userID":"foreign"}');
    const work = account('work');
    const file = claudeJsonFile(work);
    // Replace the account file with a link out of the profiles tree.
    rmFile(file);
    symlinkSync(foreign, file);
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);

    expect(await mcpItems(work)).toEqual([item('.claude.json', 'conflict', false)]);
    expect(readFileSync(foreign, 'utf8')).toBe('{"userID":"foreign"}');
  });

  it('never creates a .claude.json the account does not have', async () => {
    const work = account('work');
    rmFile(claudeJsonFile(work));
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);

    expect(await mcpItems(work)).toEqual([item('github', 'missing', false)]);
    expect(existsSync(claudeJsonFile(work))).toBe(false);
  });

  it('makes the absence check part of the merge itself, so no write creates .claude.json', () => {
    // The adapter used to check existence apart from the write: a file removed in
    // between would come back holding only mcpServers. The overlay refuses that itself.
    const work = account('work');
    rmFile(claudeJsonFile(work));
    writeShared({ mcpServers: { github: server('github') } });

    const items = syncKeyOverlay(
      work.config_dir,
      claudeMcpOverlay(sharedDir(), work.config_dir),
      true,
    );

    expect(items).toEqual([item('github', 'missing', false)]);
    expect(existsSync(claudeJsonFile(work))).toBe(false);
    if (existsSync(join(work.config_dir, LEDGER_FILE))) {
      expect(ledger(work).mcpServers).toBeUndefined();
    }
  });

  it('reports an oversized .claude.json as one conflict without reading it', async () => {
    const work = account('work', { ...details('work'), history: 'x'.repeat(4096) });
    const before = readFileSync(claudeJsonFile(work), 'utf8');
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);
    const overlay = { ...claudeMcpOverlay(sharedDir(), work.config_dir), maxTargetBytes: 1024 };

    expect(syncKeyOverlay(work.config_dir, overlay, true)).toEqual([
      item('.claude.json', 'conflict', false),
    ]);
    expect(syncKeyOverlay(work.config_dir, overlay, false)).toEqual([
      item('.claude.json', 'conflict', false),
    ]);
    expect(() => adoptKeyEntry(work.config_dir, overlay, 'github')).toThrow(SharedItemRefusal);
    expect(readFileSync(claudeJsonFile(work), 'utf8')).toBe(before);
    // Claude's own file is bounded at 16 MiB.
    expect(claudeMcpOverlay(sharedDir(), work.config_dir).maxTargetBytes).toBe(16 * 1024 * 1024);
  });

  it('writes nothing while Puddle runs a claude probe in the account', async () => {
    const work = account('work');
    const before = readFileSync(claudeJsonFile(work), 'utf8');
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);
    let release!: () => void;
    const probe = withAccountProbe(
      work.config_dir,
      () => new Promise<void>((resolve) => (release = resolve)),
    );

    expect(await mcpItems(work)).toEqual([item('github', 'missing', false)]);
    // Not even the pre-launch step's own idle answer overrides a running probe.
    const launch = await manager.applyAccount(work, { accountIdle: true });
    expect(launch?.items.filter((i) => i.category === 'mcp_servers')).toEqual([
      item('github', 'missing', false),
    ]);
    expect(readFileSync(claudeJsonFile(work), 'utf8')).toBe(before);

    release();
    await probe;
    expect(await mcpItems(work)).toEqual([item('github', 'in_sync', true)]);
  });

  it('reports a non-object mcpServers in the account as one conflict and leaves it', async () => {
    const work = account('work', { ...details('work'), mcpServers: 'broken' });
    writeShared({ mcpServers: { github: server('github') } });
    idle.add(work.id);

    expect(await mcpItems(work)).toEqual([item('.claude.json', 'conflict', false)]);
    expect(claudeJson(work).mcpServers).toBe('broken');
  });

  it('refuses a shared file Claude could not use, before anything is written', async () => {
    const work = account('work');
    idle.add(work.id);
    for (const shared of [
      { mcpServers: { broken: 'not an object' } },
      { mcpServers: { nothing: { env: { KEY: SECRET } } } },
      { mcpServers: [] },
      ['not', 'an', 'object'],
    ]) {
      writeShared(shared);
      const error = await manager.checkProfile(profileId).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SharedConfigInvalid);
      expect((error as Error).message).not.toContain(SECRET);
      const items = await mcpItems(work);
      expect(items).toEqual([expect.objectContaining({ state: 'conflict', changed: false })]);
      expect(claudeJson(work).mcpServers).toBeUndefined();
    }
  });

  it('accepts a shared file with no servers and other top-level keys', async () => {
    const work = account('work');
    idle.add(work.id);
    writeShared({ note: 'kept by the owner' });
    await expect(manager.checkProfile(profileId)).resolves.toBeUndefined();
    expect(await mcpItems(work)).toEqual([]);
  });

  it('compares without writing', async () => {
    const work = account('work');
    idle.add(work.id);
    const before = readFileSync(claudeJsonFile(work), 'utf8');
    writeShared({ mcpServers: { github: server('github') } });

    const report = await manager.inspectAccount(work);

    expect(report?.items.filter((i) => i.category === 'mcp_servers')).toEqual([
      expect.objectContaining({
        name: 'github',
        state: 'missing',
        account_sha256: null,
        shared_sha256: digest(server('github')),
      }),
    ]);
    expect(readFileSync(claudeJsonFile(work), 'utf8')).toBe(before);
  });
});

describe('Add to shared', () => {
  it('copies one account server into mcp.json and applies it to the other idle accounts', async () => {
    const own = { type: 'stdio', command: 'own-server', args: ['-v'], env: { KEY: SECRET } };
    const work = account('work', { ...details('work'), mcpServers: { own, other: server('x') } });
    const home = account('home');
    writeShared({ note: 'kept', mcpServers: { github: server('github') } });
    idle.add(home.id);

    const reports = await manager.adoptItem(work, 'mcp_servers', 'own', {
      account: digest(own),
      shared: null,
    });

    expect(JSON.stringify(reports)).not.toContain(SECRET);
    expect(JSON.parse(readFileSync(mcpFile(), 'utf8'))).toEqual({
      note: 'kept',
      mcpServers: { github: server('github'), own },
    });
    // Only the one server was copied, and the account still has its own.
    expect(claudeJson(work).mcpServers).toEqual({ own, other: server('x') });
    expect(claudeJson(home).mcpServers).toEqual({ github: server('github'), own });
    // The account's own server is recorded as found, so Puddle never removes it there.
    expect((ledger(work).mcpServers as Record<string, unknown>).own).toEqual({
      sha256: digest(own),
      written: false,
    });
  });

  it('creates mcp.json when the shared folder has none', async () => {
    const own = { type: 'http', url: 'https://mcp.example.invalid/' };
    const work = account('work', { ...details('work'), mcpServers: { own } });
    await manager.adoptItem(work, 'mcp_servers', 'own');
    expect(JSON.parse(readFileSync(mcpFile(), 'utf8'))).toEqual({ mcpServers: { own } });
  });

  it('refuses a server that changed after the owner reviewed it, writing nothing', async () => {
    const own = { type: 'stdio', command: 'own-server', env: { KEY: SECRET } };
    const work = account('work', { ...details('work'), mcpServers: { own } });
    writeShared({ mcpServers: {} });

    const attempt = manager.adoptItem(work, 'mcp_servers', 'own', {
      account: digest({ ...own, command: 'older' }),
    });

    await expect(attempt).rejects.toBeInstanceOf(SharedItemRefusal);
    await expect(attempt).rejects.toMatchObject({ reason: 'changed' });
    expect(JSON.parse(readFileSync(mcpFile(), 'utf8'))).toEqual({ mcpServers: {} });
  });

  it('refuses when the shared server changed after the owner reviewed it', async () => {
    const own = { type: 'stdio', command: 'own-server' };
    const work = account('work', { ...details('work'), mcpServers: { own } });
    writeShared({ mcpServers: { own: server('newer') } });

    await expect(
      manager.adoptItem(work, 'mcp_servers', 'own', { shared: null }),
    ).rejects.toMatchObject({ reason: 'changed' });
    expect(JSON.parse(readFileSync(mcpFile(), 'utf8'))).toEqual({
      mcpServers: { own: server('newer') },
    });
  });

  it('refuses a name the account does not have, and a server Claude could not use', async () => {
    const work = account('work', { ...details('work'), mcpServers: { bad: { env: {} } } });
    await expect(manager.adoptItem(work, 'mcp_servers', 'absent')).rejects.toMatchObject({
      reason: 'absent',
    });
    await expect(manager.adoptItem(work, 'mcp_servers', 'bad')).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(existsSync(mcpFile())).toBe(false);
  });

  it('offers no Use shared for a server, since that would write a busy account', async () => {
    const work = account('work');
    writeShared({ mcpServers: { github: server('github') } });
    expect(await manager.resetItem(work, 'mcp_servers', 'github')).toBeNull();
    expect(claudeJson(work).mcpServers).toBeUndefined();
  });
});

describe('no claude process', () => {
  it('apply, compare and adopt never start the agent', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'puddle-fake-claude-'));
    const marker = join(bin, 'ran');
    const shim = join(bin, 'claude');
    writeFileSync(shim, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(shim, 0o755);
    vi.stubEnv('PATH', bin);
    try {
      const work = account('work', { ...details('work'), mcpServers: { own: server('own') } });
      idle.add(work.id);
      writeShared({ mcpServers: { github: server('github') } });
      await manager.applyProfile(profileId);
      await manager.inspectAccount(work);
      await manager.adoptItem(work, 'mcp_servers', 'own');
      await manager.checkProfile(profileId);
      expect(existsSync(marker)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

/** A plain unlink: the test only removes files it wrote. */
function rmFile(file: string): void {
  unlinkSync(file);
}

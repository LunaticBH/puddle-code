import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProfileSharedConfig } from '../../../src/agents/accounts/shared-config.js';
import { LEDGER_FILE } from '../../../src/agents/accounts/shared-files.js';
import {
  SharedConfigInvalid,
  checkKeyOverlay,
  syncKeyOverlay,
  type KeyOverlay,
} from '../../../src/agents/accounts/shared-keys.js';
import { installClaudeTurnHooks } from '../../../src/agents/claude-code/control.js';
import { installStatusHooks } from '../../../src/agents/claude-code/hooks.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { installStatusLine } from '../../../src/agents/claude-code/statusline.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../../src/git/mutex.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';

/**
 * The shared settings overlay (SPEC §5, "Shared profile config"):
 * `shared/claude-code/settings.json` is merged into each account's
 * `settings.json` by top-level key, under the ledger, without ever touching
 * Puddle's own hooks and status line.
 */

const MARKER = 'marker-5c2e';

let paths: PuddlePaths;
let profiles: ProfileStore;
let accounts: AccountStore;
let profileId: string;
let manager: ProfileSharedConfig;

beforeEach(() => {
  paths = resolvePaths(mkdtempSync(join(tmpdir(), 'puddle-shared-settings-')));
  ensureHome(paths);
  const db = openDatabase(paths.dbFile);
  profiles = new ProfileStore(db);
  accounts = new AccountStore(db);
  profileId = profiles.create({ name: 'main', branch_prefix: '' }).id;
  profiles.patchSettings(profileId, { sharedAgentConfig: true });
  manager = new ProfileSharedConfig({
    accounts,
    adapters: new AdapterRegistry([claudeCode, fakeAdapter()]),
    profiles,
    paths,
    mutex: new KeyedMutex(),
  });
  mkdirSync(sharedDir(), { recursive: true });
});

function account(label: string): Account {
  const dir = paths.accountConfigDir(profileId, 'claude-code', label);
  mkdirSync(dir, { recursive: true });
  return accounts.create({
    profile_id: profileId,
    agent_type: 'claude-code',
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

const sharedDir = () => paths.profileSharedDir(profileId, 'claude-code');
const overlayFile = () => join(sharedDir(), 'settings.json');
const settingsFile = (a: Account) => join(a.config_dir, 'settings.json');

function writeOverlay(value: unknown): void {
  writeFileSync(overlayFile(), JSON.stringify(value, null, 2));
}

function writeSettings(a: Account, value: unknown): void {
  writeFileSync(settingsFile(a), JSON.stringify(value, null, 2));
}

function settings(a: Account): Record<string, unknown> {
  return JSON.parse(readFileSync(settingsFile(a), 'utf8')) as Record<string, unknown>;
}

function ledger(a: Account): Record<string, unknown> {
  return JSON.parse(readFileSync(join(a.config_dir, LEDGER_FILE), 'utf8')) as Record<
    string,
    unknown
  >;
}

async function settingsItems(a: Account) {
  const report = await manager.applyAccount(a);
  return (report?.items ?? []).filter((item) => item.category === 'settings');
}

const item = (name: string, state: string, changed: boolean) =>
  expect.objectContaining({ category: 'settings', name, state, changed }) as unknown;

/** sha256 of the value's JSON with object keys sorted, as the ledger records it. */
const keyDigest = (json: string) => createHash('sha256').update(json).digest('hex');

describe('settings overlay merge', () => {
  it('merges each overlay key into every account and keeps the account’s other keys', async () => {
    const work = account('work');
    const home = account('home');
    writeSettings(work, { theme: 'dark' });
    writeOverlay({ model: 'opus', permissions: { allow: ['Bash(ls:*)'] } });

    const reports = await manager.applyProfile(profileId);

    for (const a of [work, home]) {
      expect(settings(a)).toMatchObject({
        model: 'opus',
        permissions: { allow: ['Bash(ls:*)'] },
      });
    }
    expect(settings(work).theme).toBe('dark');
    expect(reports[0]?.items.filter((i) => i.category === 'settings')).toEqual([
      item('model', 'in_sync', true),
      item('permissions', 'in_sync', true),
    ]);
    expect(ledger(work).settings).toEqual({
      model: { sha256: keyDigest('"opus"'), written: true },
      permissions: { sha256: keyDigest('{"allow":["Bash(ls:*)"]}'), written: true },
    });
  });

  it('keeps Puddle’s status line and hooks exactly as they were', async () => {
    const work = account('work');
    installStatusLine(work.config_dir);
    installStatusHooks(work.config_dir);
    const before = settings(work);
    writeOverlay({ model: 'opus' });

    await manager.applyAccount(work);

    const after = settings(work);
    expect(after.statusLine).toEqual(before.statusLine);
    expect(after.hooks).toEqual(before.hooks);
    expect(after.model).toBe('opus');
  });

  it('keeps the overlay keys when the owner installs its turn hooks afterwards', async () => {
    const work = account('work');
    installStatusHooks(work.config_dir);
    writeOverlay({ model: 'opus', env: { FOO: '1' } });
    await manager.applyAccount(work);

    installClaudeTurnHooks(work.config_dir);

    const after = settings(work);
    expect(after.model).toBe('opus');
    expect(after.env).toEqual({ FOO: '1' });
    const hooks = after.hooks as Record<string, unknown>;
    expect(JSON.stringify(hooks.Stop)).toContain('puddle-turn.mjs');
    expect(JSON.stringify(hooks)).toContain('puddle-signal');
    expect(await settingsItems(work)).toEqual([
      item('env', 'in_sync', false),
      item('model', 'in_sync', false),
    ]);
  });

  it('carries an owner edit of the overlay to accounts whose value still matches the ledger', async () => {
    const work = account('work');
    writeOverlay({ model: 'opus' });
    await manager.applyAccount(work);

    writeOverlay({ model: 'sonnet' });

    expect(await settingsItems(work)).toEqual([item('model', 'in_sync', true)]);
    expect(settings(work).model).toBe('sonnet');
  });

  it('leaves a value changed in the account alone and reports it as a local change', async () => {
    const work = account('work');
    const home = account('home');
    writeOverlay({ model: 'opus' });
    await manager.applyProfile(profileId);
    writeSettings(work, { ...settings(work), model: 'haiku' });

    writeOverlay({ model: 'sonnet' });
    const reports = await manager.applyProfile(profileId);

    expect(settings(work).model).toBe('haiku');
    expect(settings(home).model).toBe('sonnet');
    expect(reports[0]?.items.filter((i) => i.category === 'settings')).toEqual([
      item('model', 'local_change', false),
    ]);
  });

  it('never replaces a value the account had before the overlay named its key', async () => {
    const work = account('work');
    writeSettings(work, { model: 'haiku' });
    writeOverlay({ model: 'opus' });

    expect(await settingsItems(work)).toEqual([item('model', 'local_change', false)]);
    expect(settings(work).model).toBe('haiku');
  });

  it('records an equal value without rewriting it, and ignores key order and spacing', async () => {
    const work = account('work');
    writeFileSync(settingsFile(work), '{"permissions":{"deny":[],"allow":["Read"]}}');
    writeOverlay({ permissions: { allow: ['Read'], deny: [] } });

    expect(await settingsItems(work)).toEqual([item('permissions', 'in_sync', false)]);
    expect(readFileSync(settingsFile(work), 'utf8')).toBe(
      '{"permissions":{"deny":[],"allow":["Read"]}}',
    );
    expect(ledger(work).settings).toEqual({
      permissions: { sha256: keyDigest('{"allow":["Read"],"deny":[]}'), written: false },
    });
  });

  it('describes the change in the report without ever carrying a value', async () => {
    const work = account('work');
    writeSettings(work, { model: `local ${MARKER}` });
    writeOverlay({ model: `shared ${MARKER}`, env: { TOKEN_NAME: MARKER } });

    const reports = await manager.applyProfile(profileId);

    expect(JSON.stringify(reports)).not.toContain(MARKER);
  });

  it('compares without writing anything', async () => {
    const work = account('work');
    writeOverlay({ model: 'opus' });

    const report = await manager.inspectAccount(work);

    expect(report?.items.filter((i) => i.category === 'settings')).toEqual([
      item('model', 'missing', false),
    ]);
    expect(existsSync(settingsFile(work))).toBe(false);
    expect(existsSync(join(work.config_dir, LEDGER_FILE))).toBe(false);
  });
});

describe('removing an overlay key', () => {
  it('removes only values Puddle wrote that still match the ledger', async () => {
    const wrote = account('wrote');
    const edited = account('edited');
    const own = account('own');
    writeSettings(own, { model: 'opus' }); // equal before Puddle managed it
    writeOverlay({ model: 'opus', theme: 'dark' });
    await manager.applyProfile(profileId);
    writeSettings(edited, { ...settings(edited), model: 'haiku' });

    writeOverlay({ theme: 'dark' });
    const reports = await manager.applyProfile(profileId);

    expect(settings(wrote).model).toBeUndefined();
    expect(settings(edited).model).toBe('haiku');
    expect(settings(own).model).toBe('opus');
    const states = reports.map((r) =>
      r.items.filter((i) => i.category === 'settings' && i.name === 'model'),
    );
    expect(states).toEqual([
      [item('model', 'in_sync', true)],
      [item('model', 'extra', false)],
      [item('model', 'extra', false)],
    ]);
    expect(ledger(wrote).settings).toEqual({
      theme: { sha256: keyDigest('"dark"'), written: true },
    });
  });

  it('drops a ledger entry whose key is gone from both sides', async () => {
    const work = account('work');
    writeOverlay({ model: 'opus' });
    await manager.applyAccount(work);
    writeSettings(work, {});

    writeOverlay({});

    expect(await settingsItems(work)).toEqual([]);
    expect(ledger(work).settings).toEqual({});
  });
});

describe('overlay refusals', () => {
  it.each([
    ['hooks', '{"hooks": {"Stop": []}}'],
    ['statusLine', '{"statusLine": {"type": "command", "command": "true"}}'],
    ['cleanupPeriodDays', '{"cleanupPeriodDays": 0}'],
    ['cleanupPeriodDays', '{"cleanupPeriodDays": 5000}'],
    ['autoMemoryDirectory', '{"autoMemoryDirectory": "/srv/memory"}'],
    ['__proto__', '{"__proto__": {"polluted": true}}'],
  ])('refuses an overlay carrying %s and writes nothing', async (key, extra) => {
    const work = account('work');
    installStatusHooks(work.config_dir);
    const before = readFileSync(settingsFile(work), 'utf8');
    writeFileSync(overlayFile(), `{"model": "opus", ${extra.slice(1)}`);

    await expect(manager.checkProfile(profileId)).rejects.toThrow(SharedConfigInvalid);
    await expect(manager.checkProfile(profileId)).rejects.toThrow(key);
    const items = await settingsItems(work);

    expect(items).toEqual([item(key, 'conflict', false)]);
    expect(readFileSync(settingsFile(work), 'utf8')).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('refuses an overlay that is not a JSON object without quoting it', async () => {
    const work = account('work');
    writeFileSync(overlayFile(), `{"model": "${MARKER}"`);

    const error = await manager.checkProfile(profileId).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SharedConfigInvalid);
    expect(String((error as Error).message)).not.toContain(MARKER);
    expect(await settingsItems(work)).toEqual([item('settings.json', 'conflict', false)]);
    expect(existsSync(settingsFile(work))).toBe(false);
  });

  it('reports a symlinked overlay as a conflict and never reads through it', async () => {
    const work = account('work');
    const outside = join(paths.home, 'outside.json');
    writeFileSync(outside, JSON.stringify({ model: 'opus' }));
    symlinkSync(outside, overlayFile());

    expect(await settingsItems(work)).toEqual([item('settings.json', 'conflict', false)]);
    expect(existsSync(settingsFile(work))).toBe(false);
  });

  it('reports a corrupt account settings.json as a conflict and still copies CLAUDE.md', async () => {
    const work = account('work');
    writeFileSync(join(sharedDir(), 'CLAUDE.md'), '# shared\n');
    writeFileSync(settingsFile(work), '{ not json');
    writeOverlay({ model: 'opus' });

    const report = await manager.applyAccount(work);

    expect(report?.items).toEqual(
      expect.arrayContaining([
        item('settings.json', 'conflict', false),
        expect.objectContaining({ category: 'claude_md', state: 'in_sync', changed: true }),
      ]),
    );
    expect(readFileSync(settingsFile(work), 'utf8')).toBe('{ not json');
  });

  it('reports an unreadable account settings.json as a conflict and still copies CLAUDE.md', async () => {
    const work = account('work');
    writeFileSync(join(sharedDir(), 'CLAUDE.md'), '# shared\n');
    mkdirSync(settingsFile(work)); // EISDIR on read
    writeOverlay({ model: 'opus' });

    const report = await manager.applyAccount(work);

    expect(report?.items).toEqual(
      expect.arrayContaining([
        item('settings.json', 'conflict', false),
        expect.objectContaining({ category: 'claude_md', state: 'in_sync', changed: true }),
      ]),
    );
  });

  it.each([
    ['a malformed entry', { model: { sha256: 1 } }],
    ['a field that is not an object', ['model']],
  ])(
    'aborts the account before writing anything when the ledger settings field has %s',
    async (_, field) => {
      const work = account('work');
      writeFileSync(join(sharedDir(), 'CLAUDE.md'), '# shared\n');
      mkdirSync(join(sharedDir(), 'agents'), { recursive: true });
      writeFileSync(join(sharedDir(), 'agents', 'reviewer.md'), '# reviewer\n');
      writeOverlay({ model: 'opus' });
      const ledgerFile = join(work.config_dir, LEDGER_FILE);
      const before = JSON.stringify({ version: 1, files: {}, written: [], settings: field });
      writeFileSync(ledgerFile, before);

      await expect(manager.applyAccount(work)).rejects.toThrow(LEDGER_FILE);
      await expect(manager.inspectAccount(work)).rejects.toThrow(LEDGER_FILE);

      expect(existsSync(join(work.config_dir, 'CLAUDE.md'))).toBe(false);
      expect(existsSync(join(work.config_dir, 'agents', 'reviewer.md'))).toBe(false);
      expect(existsSync(settingsFile(work))).toBe(false);
      expect(readFileSync(ledgerFile, 'utf8')).toBe(before);
    },
  );

  it('reports a symlinked account settings.json as a conflict and never writes through it', async () => {
    const work = account('work');
    const outside = join(paths.home, 'dotfiles-settings.json');
    writeFileSync(outside, '{}');
    symlinkSync(outside, settingsFile(work));
    writeOverlay({ model: 'opus' });

    expect(await settingsItems(work)).toEqual([item('settings.json', 'conflict', false)]);
    expect(readFileSync(outside, 'utf8')).toBe('{}');
  });

  it('accepts an absent overlay', async () => {
    account('work');
    await expect(manager.checkProfile(profileId)).resolves.toBeUndefined();
  });
});

describe('key overlay core', () => {
  let root: string;
  let overlay: KeyOverlay;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'puddle-key-overlay-'));
    mkdirSync(join(root, 'account'));
    overlay = {
      category: 'settings',
      ledgerField: 'settings',
      source: join(root, 'overlay.json'),
      target: join(root, 'account', 'settings.json'),
      reserved: {},
      problem: (key, value) => (key === 'limit' && value !== 1 ? 'must be 1' : undefined),
    };
  });

  it('refuses a value that breaks a known rule, naming the key, and writes nothing', () => {
    writeFileSync(overlay.source, JSON.stringify({ limit: 2, other: true }));

    expect(() => checkKeyOverlay(overlay)).toThrow(/limit: must be 1/);
    const items = syncKeyOverlay(join(root, 'account'), overlay, true);

    expect(items).toEqual([item('limit', 'conflict', false)]);
    expect(existsSync(overlay.target)).toBe(false);
  });

  it('passes a key without a rule through', () => {
    writeFileSync(overlay.source, JSON.stringify({ limit: 1, other: true }));

    expect(() => checkKeyOverlay(overlay)).not.toThrow();
    expect(syncKeyOverlay(join(root, 'account'), overlay, true)).toEqual([
      item('limit', 'in_sync', true),
      item('other', 'in_sync', true),
    ]);
    expect(JSON.parse(readFileSync(overlay.target, 'utf8'))).toEqual({ limit: 1, other: true });
  });
});

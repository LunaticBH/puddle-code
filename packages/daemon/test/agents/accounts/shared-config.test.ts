import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileSharedConfig } from '../../../src/agents/accounts/shared-config.js';
import { LEDGER_FILE } from '../../../src/agents/accounts/shared-files.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { CLAUDE_STANDING_RULES } from '../../../src/agents/claude-code/shared/standing-rules.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../../src/git/mutex.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';

/**
 * Shared profile config (SPEC §5): one CLAUDE.md for every Claude account of a
 * profile, kept in the profile's own shared folder and copied into each
 * account under a ledger, so a copy someone edited in one account is never
 * overwritten by upkeep.
 */

const SEED_SHA256 = 'eda7371c52401f86415af4b03cc9b66147f8f96e09ce22d04283a9014468a1af';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

let paths: PuddlePaths;
let profiles: ProfileStore;
let accounts: AccountStore;
let profileId: string;
let manager: ProfileSharedConfig;

beforeEach(() => {
  paths = resolvePaths(mkdtempSync(join(tmpdir(), 'puddle-shared-config-')));
  ensureHome(paths);
  const db = openDatabase(paths.dbFile);
  profiles = new ProfileStore(db);
  accounts = new AccountStore(db);
  profileId = profiles.create({ name: 'main', branch_prefix: '' }).id;
  manager = new ProfileSharedConfig({
    accounts,
    adapters: new AdapterRegistry([claudeCode, fakeAdapter()]),
    profiles,
    paths,
    mutex: new KeyedMutex(),
  });
});

function account(label: string, agentType = 'claude-code', profile = profileId): Account {
  const dir = paths.accountConfigDir(profile, agentType, label);
  mkdirSync(dir, { recursive: true });
  return accounts.create({
    profile_id: profile,
    agent_type: agentType,
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

function turnOn(profile = profileId): void {
  profiles.patchSettings(profile, { sharedAgentConfig: true });
}

const sharedDir = (profile = profileId) => paths.profileSharedDir(profile, 'claude-code');
const sharedClaudeMd = (profile = profileId) => join(sharedDir(profile), 'CLAUDE.md');
const accountClaudeMd = (a: Account) => join(a.config_dir, 'CLAUDE.md');

function ledger(a: Account): { files: Record<string, string> } {
  return JSON.parse(readFileSync(join(a.config_dir, LEDGER_FILE), 'utf8')) as {
    files: Record<string, string>;
  };
}

/** Every file under `dir`, recursively, as paths relative to it. */
function listFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

describe('standing rules seed', () => {
  it('is the pinned text, byte for byte', () => {
    expect(Buffer.byteLength(CLAUDE_STANDING_RULES, 'utf8')).toBe(4505);
    expect(sha256(CLAUDE_STANDING_RULES)).toBe(SEED_SHA256);
    expect(CLAUDE_STANDING_RULES.includes('\r')).toBe(false);
  });
});

describe('profile shared folder', () => {
  it('sits under the profile tree, one folder per agent', () => {
    expect(paths.profileSharedDir('abc', 'claude-code')).toBe(
      join(paths.profilesDir, 'abc', 'shared', 'claude-code'),
    );
  });

  it('is seeded with the standing rules when shared config is turned on', async () => {
    turnOn();
    await manager.enable(profileId);
    expect(readFileSync(sharedClaudeMd(), 'utf8')).toBe(CLAUDE_STANDING_RULES);
  });

  it('is seeded only once: turning it on again never replaces the owner text', async () => {
    turnOn();
    await manager.enable(profileId);
    writeFileSync(sharedClaudeMd(), '# my own rules\n');
    await manager.enable(profileId);
    expect(readFileSync(sharedClaudeMd(), 'utf8')).toBe('# my own rules\n');
  });

  it('never writes the seed through a planted link', async () => {
    turnOn();
    const outside = mkdtempSync(join(tmpdir(), 'puddle-shared-outside-'));
    const target = join(outside, 'CLAUDE.md');
    writeFileSync(target, 'outside');
    mkdirSync(sharedDir(), { recursive: true });
    symlinkSync(target, sharedClaudeMd());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await manager.enable(profileId);
    } finally {
      warn.mockRestore();
    }
    expect(readFileSync(target, 'utf8')).toBe('outside');
    expect(lstatSync(sharedClaudeMd()).isSymbolicLink()).toBe(true);
  });

  it('is seeded when an apply has to create it, even without the turn-on transition', async () => {
    // Settings sync can store the setting as on (on an older daemon, say)
    // without enable() ever running here. The first apply must still seed.
    const work = account('work');
    turnOn();
    await manager.applyAccount(work);
    expect(readFileSync(sharedClaudeMd(), 'utf8')).toBe(CLAUDE_STANDING_RULES);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe(CLAUDE_STANDING_RULES);
  });

  it('is not seeded again by an apply once the folder exists', async () => {
    const work = account('work');
    turnOn();
    await manager.enable(profileId);
    unlinkSync(sharedClaudeMd());
    await manager.applyAccount(work);
    expect(existsSync(sharedClaudeMd())).toBe(false);
  });

  it('is not created for an agent without the shared config hook', async () => {
    turnOn();
    account('plain', 'fake');
    await manager.enable(profileId);
    expect(existsSync(paths.profileSharedDir(profileId, 'fake'))).toBe(false);
  });
});

describe('CLAUDE.md copies', () => {
  it('copies the shared CLAUDE.md into every Claude account of the profile and records it', async () => {
    const work = account('work');
    const home = account('home');
    const other = profiles.create({ name: 'other', branch_prefix: '' }).id;
    const foreign = account('foreign', 'claude-code', other);
    turnOn();
    await manager.enable(profileId);
    for (const a of [work, home]) {
      expect(readFileSync(accountClaudeMd(a), 'utf8')).toBe(CLAUDE_STANDING_RULES);
      expect(ledger(a).files['CLAUDE.md']).toBe(SEED_SHA256);
    }
    expect(existsSync(accountClaudeMd(foreign))).toBe(false);
  });

  it('writes nothing while shared config is off', async () => {
    const work = account('work');
    mkdirSync(sharedDir(), { recursive: true });
    writeFileSync(sharedClaudeMd(), 'shared');
    expect(await manager.applyAccount(work)).toBeNull();
    expect(existsSync(accountClaudeMd(work))).toBe(false);
    expect(existsSync(join(work.config_dir, LEDGER_FILE))).toBe(false);
  });

  it('skips an account of an agent without the hook', async () => {
    const plain = account('plain', 'fake');
    turnOn();
    await manager.enable(profileId);
    expect(await manager.applyAccount(plain)).toBeNull();
    expect(listFiles(plain.config_dir)).toEqual([]);
  });

  it('repairs a deleted copy on the next apply', async () => {
    const work = account('work');
    turnOn();
    await manager.enable(profileId);
    unlinkSync(accountClaudeMd(work));
    const report = await manager.applyAccount(work);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe(CLAUDE_STANDING_RULES);
    expect(report?.items).toEqual([
      {
        category: 'claude_md',
        name: 'CLAUDE.md',
        state: 'in_sync',
        changed: true,
        account_sha256: SEED_SHA256,
        shared_sha256: SEED_SHA256,
      },
    ]);
  });

  it('carries an owner edit of the shared file to copies that still match the ledger', async () => {
    const work = account('work');
    turnOn();
    await manager.enable(profileId);
    writeFileSync(sharedClaudeMd(), '# revised\n');
    await manager.applyAccount(work);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe('# revised\n');
    expect(ledger(work).files['CLAUDE.md']).toBe(sha256('# revised\n'));
  });

  it('leaves a copy edited in the account alone and reports it as a local change', async () => {
    const work = account('work');
    turnOn();
    await manager.enable(profileId);
    writeFileSync(accountClaudeMd(work), '# edited by Claude in this account\n');
    writeFileSync(sharedClaudeMd(), '# revised\n');
    const report = await manager.applyAccount(work);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe(
      '# edited by Claude in this account\n',
    );
    expect(report?.items).toEqual([
      {
        category: 'claude_md',
        name: 'CLAUDE.md',
        state: 'local_change',
        changed: false,
        account_sha256: sha256('# edited by Claude in this account\n'),
        shared_sha256: sha256('# revised\n'),
      },
    ]);
    expect(ledger(work).files['CLAUDE.md']).toBe(SEED_SHA256);
    expect(await manager.inspectAccount(work)).toEqual(report);
  });

  it('never replaces a CLAUDE.md the account had before Puddle managed it', async () => {
    const work = account('work');
    writeFileSync(accountClaudeMd(work), '# imported\n');
    turnOn();
    await manager.enable(profileId);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe('# imported\n');
    expect((await manager.inspectAccount(work))?.items[0]?.state).toBe('local_change');
  });

  it('records an account copy that already matches without rewriting it', async () => {
    const work = account('work');
    writeFileSync(accountClaudeMd(work), CLAUDE_STANDING_RULES);
    const before = lstatSync(accountClaudeMd(work)).ino;
    turnOn();
    await manager.enable(profileId);
    expect(lstatSync(accountClaudeMd(work)).ino).toBe(before);
    expect(ledger(work).files['CLAUDE.md']).toBe(SEED_SHA256);
  });

  it('keeps the account copies when the shared file is removed and reports them', async () => {
    const work = account('work');
    turnOn();
    await manager.enable(profileId);
    unlinkSync(sharedClaudeMd());
    const report = await manager.applyAccount(work);
    expect(readFileSync(accountClaudeMd(work), 'utf8')).toBe(CLAUDE_STANDING_RULES);
    expect(report?.items).toEqual([
      {
        category: 'claude_md',
        name: 'CLAUDE.md',
        state: 'extra',
        changed: false,
        account_sha256: SEED_SHA256,
        shared_sha256: null,
      },
    ]);
  });

  it('reports a planted link in the account as a conflict and never follows it', async () => {
    const work = account('work');
    const outside = mkdtempSync(join(tmpdir(), 'puddle-user-claude-'));
    const target = join(outside, 'CLAUDE.md');
    writeFileSync(target, '# the user global rules\n');
    symlinkSync(target, accountClaudeMd(work));
    turnOn();
    await manager.enable(profileId);
    expect(readFileSync(target, 'utf8')).toBe('# the user global rules\n');
    expect(lstatSync(accountClaudeMd(work)).isSymbolicLink()).toBe(true);
    expect((await manager.inspectAccount(work))?.items).toEqual([
      // A link is not compared, so the account digest is left out.
      {
        category: 'claude_md',
        name: 'CLAUDE.md',
        state: 'conflict',
        changed: false,
        shared_sha256: SEED_SHA256,
      },
    ]);
  });

  it('inspects without writing anything', async () => {
    const work = account('work');
    turnOn();
    mkdirSync(sharedDir(), { recursive: true });
    writeFileSync(sharedClaudeMd(), 'shared');
    expect((await manager.inspectAccount(work))?.items).toEqual([
      {
        category: 'claude_md',
        name: 'CLAUDE.md',
        state: 'missing',
        changed: false,
        account_sha256: null,
        shared_sha256: sha256('shared'),
      },
    ]);
    expect(listFiles(work.config_dir)).toEqual([]);
  });

  it('aborts for an account whose ledger is corrupt and writes nothing there', async () => {
    const work = account('work');
    writeFileSync(join(work.config_dir, LEDGER_FILE), '{not json');
    turnOn();
    mkdirSync(sharedDir(), { recursive: true });
    writeFileSync(sharedClaudeMd(), 'shared');
    await expect(manager.applyAccount(work)).rejects.toThrow(/not a valid JSON object/);
    expect(existsSync(accountClaudeMd(work))).toBe(false);
    expect(readFileSync(join(work.config_dir, LEDGER_FILE), 'utf8')).toBe('{not json');
  });

  it('never writes outside the profiles tree', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'puddle-foreign-config-'));
    const stray = accounts.create({
      profile_id: profileId,
      agent_type: 'claude-code',
      label: 'stray',
      config_dir: outside,
      skip_permissions_default: false,
    });
    const owned = account('owned');
    turnOn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await manager.enable(profileId);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`account ${stray.id}`));
    } finally {
      warn.mockRestore();
    }
    expect(listFiles(outside)).toEqual([]);
    expect(readFileSync(accountClaudeMd(owned), 'utf8')).toBe(CLAUDE_STANDING_RULES);
    await expect(manager.applyAccount(stray)).rejects.toThrow(/outside the Puddle profiles/);
    expect(listFiles(outside)).toEqual([]);
  });

  it('refuses a shared folder that is a symlink out of the profile tree', async () => {
    const work = account('work');
    const outside = mkdtempSync(join(tmpdir(), 'puddle-shared-link-'));
    writeFileSync(join(outside, 'CLAUDE.md'), 'outside');
    mkdirSync(join(paths.profilesDir, profileId, 'shared'), { recursive: true });
    symlinkSync(outside, sharedDir());
    turnOn();
    await expect(manager.applyAccount(work)).rejects.toThrow(/symlink/);
    expect(existsSync(accountClaudeMd(work))).toBe(false);
    expect(listFiles(outside)).toEqual(['CLAUDE.md']);
  });
});

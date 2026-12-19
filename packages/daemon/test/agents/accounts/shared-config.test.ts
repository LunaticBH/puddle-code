import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileSharedConfig } from '../../../src/agents/accounts/shared-config.js';
import { LEDGER_FILE } from '../../../src/agents/accounts/shared-files.js';
import { reconcileClaudeHistorySkill } from '../../../src/agents/claude-code/history-skill.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { claudeProjectKey } from '../../../src/agents/claude-code/launch-settings.js';
import { CLAUDE_STANDING_RULES } from '../../../src/agents/claude-code/shared/standing-rules.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase } from '../../../src/db/db.js';
import { removeDirWithin } from '../../../src/http/fs-cleanup.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../../src/git/mutex.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';
import { initRepo } from '../../helpers/git-fixtures.js';
import { treeSnapshot } from '../../helpers/history-skill-io.js';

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

describe('shared config hook names', () => {
  it('has no hook named inspect, which formatters call on any object they print', () => {
    // Vitest prints an adapter in `it.each` titles and failed assertions. A
    // method named `inspect` would then run with the formatter's arguments.
    expect(claudeCode.sharedConfig).toBeDefined();
    expect(Object.keys(claudeCode.sharedConfig ?? {})).not.toContain('inspect');
    expect(typeof claudeCode.sharedConfig?.compare).toBe('function');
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

describe('agents and output-styles copies', () => {
  const sharedFile = (sub: string, file: string) => join(sharedDir(), sub, file);
  const accountFile = (a: Account, sub: string, file: string) => join(a.config_dir, sub, file);

  /** Turns shared config on and writes the given shared files (`agents/x.md` → text). */
  async function share(files: Record<string, string>): Promise<void> {
    turnOn();
    await manager.enable(profileId);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(sharedDir(), name), text);
    }
  }

  /** The report items of one category, without the CLAUDE.md item. */
  async function itemsOf(a: Account, write = true) {
    const report = write ? await manager.applyAccount(a) : await manager.inspectAccount(a);
    return (report?.items ?? []).filter((item) => item.category !== 'claude_md');
  }

  it('creates the empty agents and output-styles folders when shared config is turned on', async () => {
    await share({});
    expect(lstatSync(join(sharedDir(), 'agents')).isDirectory()).toBe(true);
    expect(lstatSync(join(sharedDir(), 'output-styles')).isDirectory()).toBe(true);
  });

  it('copies each shared agent and output style into every account and records them', async () => {
    const work = account('work');
    const home = account('home');
    await share({ 'agents/reviewer.md': '# reviewer\n', 'output-styles/terse.md': '# terse\n' });
    await manager.applyProfile(profileId);
    for (const a of [work, home]) {
      expect(readFileSync(accountFile(a, 'agents', 'reviewer.md'), 'utf8')).toBe('# reviewer\n');
      expect(readFileSync(accountFile(a, 'output-styles', 'terse.md'), 'utf8')).toBe('# terse\n');
      expect(ledger(a).files['agents/reviewer.md']).toBe(sha256('# reviewer\n'));
      expect(ledger(a).files['output-styles/terse.md']).toBe(sha256('# terse\n'));
    }
    expect(await itemsOf(work, false)).toEqual([
      {
        category: 'agents',
        name: 'agents/reviewer.md',
        state: 'in_sync',
        changed: false,
        account_sha256: sha256('# reviewer\n'),
        shared_sha256: sha256('# reviewer\n'),
      },
      {
        category: 'output_styles',
        name: 'output-styles/terse.md',
        state: 'in_sync',
        changed: false,
        account_sha256: sha256('# terse\n'),
        shared_sha256: sha256('# terse\n'),
      },
    ]);
  });

  it('carries an owner edit of a shared agent to copies that still match the ledger', async () => {
    const work = account('work');
    await share({ 'agents/reviewer.md': '# reviewer\n' });
    await manager.applyAccount(work);
    writeFileSync(sharedFile('agents', 'reviewer.md'), '# reviewer, revised\n');
    expect(await itemsOf(work)).toEqual([
      {
        category: 'agents',
        name: 'agents/reviewer.md',
        state: 'in_sync',
        changed: true,
        account_sha256: sha256('# reviewer, revised\n'),
        shared_sha256: sha256('# reviewer, revised\n'),
      },
    ]);
    expect(readFileSync(accountFile(work, 'agents', 'reviewer.md'), 'utf8')).toBe(
      '# reviewer, revised\n',
    );
  });

  it('removes a copy the ledger owns when its shared file is removed', async () => {
    const work = account('work');
    await share({ 'agents/reviewer.md': '# reviewer\n', 'output-styles/terse.md': '# terse\n' });
    await manager.applyAccount(work);
    unlinkSync(sharedFile('agents', 'reviewer.md'));
    unlinkSync(sharedFile('output-styles', 'terse.md'));
    // Inspection reports the pending removal and writes nothing.
    expect((await itemsOf(work, false)).map((item) => item.state)).toEqual(['extra', 'extra']);
    expect(existsSync(accountFile(work, 'agents', 'reviewer.md'))).toBe(true);
    expect(await itemsOf(work)).toEqual([
      {
        category: 'agents',
        name: 'agents/reviewer.md',
        state: 'in_sync',
        changed: true,
        account_sha256: null,
        shared_sha256: null,
      },
      {
        category: 'output_styles',
        name: 'output-styles/terse.md',
        state: 'in_sync',
        changed: true,
        account_sha256: null,
        shared_sha256: null,
      },
    ]);
    expect(existsSync(accountFile(work, 'agents', 'reviewer.md'))).toBe(false);
    expect(existsSync(accountFile(work, 'output-styles', 'terse.md'))).toBe(false);
    expect(ledger(work).files['agents/reviewer.md']).toBeUndefined();
    expect(ledger(work).files['output-styles/terse.md']).toBeUndefined();
    expect(ledger(work).files['CLAUDE.md']).toBe(SEED_SHA256);
    expect(await itemsOf(work)).toEqual([]);
  });

  it('keeps a copy edited in the account when its shared file is removed', async () => {
    const work = account('work');
    await share({ 'agents/reviewer.md': '# reviewer\n' });
    await manager.applyAccount(work);
    writeFileSync(accountFile(work, 'agents', 'reviewer.md'), '# my reviewer\n');
    unlinkSync(sharedFile('agents', 'reviewer.md'));
    expect(await itemsOf(work)).toEqual([
      {
        category: 'agents',
        name: 'agents/reviewer.md',
        state: 'extra',
        changed: false,
        account_sha256: sha256('# my reviewer\n'),
        shared_sha256: null,
      },
    ]);
    expect(readFileSync(accountFile(work, 'agents', 'reviewer.md'), 'utf8')).toBe(
      '# my reviewer\n',
    );
  });

  it('leaves a copy edited in the account alone and reports it as a local change', async () => {
    const work = account('work');
    await share({ 'output-styles/terse.md': '# terse\n' });
    await manager.applyAccount(work);
    writeFileSync(accountFile(work, 'output-styles', 'terse.md'), '# terser\n');
    writeFileSync(sharedFile('output-styles', 'terse.md'), '# terse, revised\n');
    expect(await itemsOf(work)).toEqual([
      {
        category: 'output_styles',
        name: 'output-styles/terse.md',
        state: 'local_change',
        changed: false,
        account_sha256: sha256('# terser\n'),
        shared_sha256: sha256('# terse, revised\n'),
      },
    ]);
    expect(readFileSync(accountFile(work, 'output-styles', 'terse.md'), 'utf8')).toBe('# terser\n');
    expect(ledger(work).files['output-styles/terse.md']).toBe(sha256('# terse\n'));
  });

  it("leaves the account's own files alone and reports them as extra", async () => {
    const work = account('work');
    mkdirSync(join(work.config_dir, 'agents'));
    writeFileSync(accountFile(work, 'agents', 'mine.md'), '# mine\n');
    writeFileSync(accountFile(work, 'agents', 'reviewer.md'), '# my own reviewer\n');
    writeFileSync(accountFile(work, 'agents', 'notes.txt'), 'not an agent');
    await share({ 'agents/reviewer.md': '# reviewer\n' });
    expect(await itemsOf(work)).toEqual([
      {
        category: 'agents',
        name: 'agents/mine.md',
        state: 'extra',
        changed: false,
        account_sha256: sha256('# mine\n'),
        shared_sha256: null,
      },
      {
        category: 'agents',
        name: 'agents/reviewer.md',
        state: 'local_change',
        changed: false,
        account_sha256: sha256('# my own reviewer\n'),
        shared_sha256: sha256('# reviewer\n'),
      },
    ]);
    expect(readFileSync(accountFile(work, 'agents', 'mine.md'), 'utf8')).toBe('# mine\n');
    expect(readFileSync(accountFile(work, 'agents', 'reviewer.md'), 'utf8')).toBe(
      '# my own reviewer\n',
    );
    expect(readFileSync(accountFile(work, 'agents', 'notes.txt'), 'utf8')).toBe('not an agent');
    expect(ledger(work).files['agents/mine.md']).toBeUndefined();
  });

  it('ignores hidden files and files that are not Markdown in the shared folder', async () => {
    const work = account('work');
    await share({ 'agents/.draft.md': 'hidden', 'agents/readme.txt': 'text' });
    expect(await itemsOf(work)).toEqual([]);
    expect(existsSync(join(work.config_dir, 'agents'))).toBe(false);
  });

  it('reports a symlinked agents folder in the account as a conflict and never writes through it', async () => {
    const work = account('work');
    const outside = mkdtempSync(join(tmpdir(), 'puddle-user-agents-'));
    writeFileSync(join(outside, 'theirs.md'), '# theirs\n');
    symlinkSync(outside, join(work.config_dir, 'agents'));
    await share({ 'agents/reviewer.md': '# reviewer\n' });
    expect(await itemsOf(work)).toEqual([
      { category: 'agents', name: 'agents/', state: 'conflict', changed: false },
    ]);
    expect(listFiles(outside)).toEqual(['theirs.md']);
  });

  it('reports a symlinked shared agents folder as a conflict and never reads through it', async () => {
    const work = account('work');
    await share({});
    const outside = mkdtempSync(join(tmpdir(), 'puddle-shared-agents-'));
    writeFileSync(join(outside, 'planted.md'), '# planted\n');
    rmdirSync(join(sharedDir(), 'agents'));
    symlinkSync(outside, join(sharedDir(), 'agents'));
    expect(await itemsOf(work)).toEqual([
      { category: 'agents', name: 'agents/', state: 'conflict', changed: false },
    ]);
    expect(existsSync(join(work.config_dir, 'agents'))).toBe(false);
  });

  it('applies to a shared folder made before the agents folders existed', async () => {
    const work = account('work');
    await share({});
    rmdirSync(join(sharedDir(), 'agents'));
    rmdirSync(join(sharedDir(), 'output-styles'));
    rmdirSync(join(sharedDir(), 'skills'));
    expect(await itemsOf(work)).toEqual([]);
    // The owner gets the empty folders to fill, without turning the setting off and on.
    for (const folder of ['agents', 'output-styles', 'skills']) {
      expect(lstatSync(join(sharedDir(), folder)).isDirectory()).toBe(true);
    }
  });

  it('leaves a symlinked shared folder for the report rather than failing the apply', async () => {
    const work = account('work');
    await share({});
    rmdirSync(join(sharedDir(), 'skills'));
    const outside = mkdtempSync(join(tmpdir(), 'puddle-shared-outside-'));
    symlinkSync(outside, join(sharedDir(), 'skills'));
    const report = await manager.applyAccount(work);
    expect(report?.items).toContainEqual({
      category: 'skills',
      name: 'skills/',
      state: 'conflict',
      changed: false,
    });
  });

  it("makes an account's own agent the shared version and carries it to other accounts", async () => {
    const work = account('work');
    const home = account('home');
    await share({});
    rmdirSync(join(sharedDir(), 'agents'));
    mkdirSync(join(work.config_dir, 'agents'));
    writeFileSync(accountFile(work, 'agents', 'mine.md'), '# mine\n');
    await manager.adoptItem(work, 'agents', 'agents/mine.md', {
      account: sha256('# mine\n'),
      shared: null,
    });
    expect(readFileSync(sharedFile('agents', 'mine.md'), 'utf8')).toBe('# mine\n');
    expect(readFileSync(accountFile(home, 'agents', 'mine.md'), 'utf8')).toBe('# mine\n');
    expect(ledger(work).files['agents/mine.md']).toBe(sha256('# mine\n'));
  });

  it('resets a local change of an output style to the shared version', async () => {
    const work = account('work');
    await share({ 'output-styles/terse.md': '# terse\n' });
    await manager.applyAccount(work);
    writeFileSync(accountFile(work, 'output-styles', 'terse.md'), '# terser\n');
    await manager.resetItem(work, 'output_styles', 'output-styles/terse.md');
    expect(readFileSync(accountFile(work, 'output-styles', 'terse.md'), 'utf8')).toBe('# terse\n');
  });

  it('never resolves an item name outside its folder', async () => {
    const work = account('work');
    await share({ 'agents/reviewer.md': '# reviewer\n' });
    expect(await manager.resetItem(work, 'agents', 'agents/../CLAUDE.md')).toBeNull();
    expect(await manager.resetItem(work, 'agents', 'CLAUDE.md')).toBeNull();
    expect(await manager.resetItem(work, 'output_styles', 'agents/reviewer.md')).toBeNull();
  });
});

describe('skill links', () => {
  const sharedSkill = (name: string) => join(sharedDir(), 'skills', name);
  const accountSkill = (a: Account, name: string) => join(a.config_dir, 'skills', name);
  const isLink = (path: string) => lstatSync(path).isSymbolicLink();

  /** Turns shared config on and writes one shared skill per name, with a SKILL.md. */
  async function shareSkills(...names: string[]): Promise<void> {
    turnOn();
    await manager.enable(profileId);
    for (const name of names) {
      mkdirSync(sharedSkill(name), { recursive: true });
      writeFileSync(join(sharedSkill(name), 'SKILL.md'), `# ${name}\n`);
    }
  }

  async function skillItems(a: Account, write = true) {
    const report = write ? await manager.applyAccount(a) : await manager.inspectAccount(a);
    return (report?.items ?? []).filter((item) => item.category === 'skills');
  }

  function links(a: Account): Record<string, string> | undefined {
    return (
      JSON.parse(readFileSync(join(a.config_dir, LEDGER_FILE), 'utf8')) as {
        links?: Record<string, string>;
      }
    ).links;
  }

  const item = (name: string, state: string, changed = false) => ({
    category: 'skills',
    name,
    state,
    changed,
  });

  it('creates the empty skills folder when shared config is turned on', async () => {
    await shareSkills();
    expect(lstatSync(join(sharedDir(), 'skills')).isDirectory()).toBe(true);
  });

  it('links each shared skill into every account and records the link', async () => {
    const work = account('work');
    const home = account('home');
    await shareSkills('review');
    await manager.applyProfile(profileId);
    for (const a of [work, home]) {
      expect(isLink(accountSkill(a, 'review'))).toBe(true);
      expect(readlinkSync(accountSkill(a, 'review'))).toBe(sharedSkill('review'));
      expect(readFileSync(join(accountSkill(a, 'review'), 'SKILL.md'), 'utf8')).toBe('# review\n');
      expect(links(a)).toEqual({ 'skills/review': sharedSkill('review') });
    }
    // The skills folder itself is a real directory, never a link.
    expect(lstatSync(join(work.config_dir, 'skills')).isDirectory()).toBe(true);
    expect(await skillItems(work, false)).toEqual([item('skills/review', 'in_sync')]);
    expect(await skillItems(work)).toEqual([item('skills/review', 'in_sync')]);
  });

  it('reports a newly linked skill as changed', async () => {
    const work = account('work');
    await shareSkills();
    await manager.applyAccount(work);
    mkdirSync(sharedSkill('review'));
    expect(await skillItems(work, false)).toEqual([item('skills/review', 'missing')]);
    expect(existsSync(accountSkill(work, 'review'))).toBe(false);
    expect(await skillItems(work)).toEqual([item('skills/review', 'in_sync', true)]);
  });

  it('never touches skills/synced or skills/.trash, and never links a shared skill named synced', async () => {
    const work = account('work');
    mkdirSync(join(work.config_dir, 'skills', 'synced', 'theirs'), { recursive: true });
    writeFileSync(join(work.config_dir, 'skills', 'synced', 'theirs', 'SKILL.md'), '# theirs\n');
    mkdirSync(join(work.config_dir, 'skills', '.trash', 'old'), { recursive: true });
    writeFileSync(join(work.config_dir, 'skills', '.trash', 'old', 'SKILL.md'), '# old\n');
    await shareSkills('synced', '.hidden');
    expect(await skillItems(work)).toEqual([]);
    expect(lstatSync(join(work.config_dir, 'skills', 'synced')).isDirectory()).toBe(true);
    expect(listFiles(join(work.config_dir, 'skills'))).toEqual([
      '.trash/old/SKILL.md',
      'synced/theirs/SKILL.md',
    ]);
    expect(links(work) ?? {}).toEqual({});
  });

  it('leaves a same-named real directory alone and reports it as a conflict', async () => {
    const work = account('work');
    mkdirSync(accountSkill(work, 'review'), { recursive: true });
    writeFileSync(join(accountSkill(work, 'review'), 'SKILL.md'), '# my review\n');
    await shareSkills('review');
    expect(await skillItems(work)).toEqual([item('skills/review', 'conflict')]);
    expect(isLink(accountSkill(work, 'review'))).toBe(false);
    expect(readFileSync(join(accountSkill(work, 'review'), 'SKILL.md'), 'utf8')).toBe(
      '# my review\n',
    );
    expect(links(work) ?? {}).toEqual({});
  });

  it("reports the account's own skills as extra and leaves them alone", async () => {
    const work = account('work');
    mkdirSync(accountSkill(work, 'mine'), { recursive: true });
    writeFileSync(join(accountSkill(work, 'mine'), 'SKILL.md'), '# mine\n');
    writeFileSync(join(work.config_dir, 'skills', 'notes.txt'), 'not a skill');
    await shareSkills();
    expect(await skillItems(work)).toEqual([item('skills/mine', 'extra')]);
    expect(listFiles(join(work.config_dir, 'skills'))).toEqual(['mine/SKILL.md', 'notes.txt']);
  });

  it('ignores files in the shared skills folder', async () => {
    const work = account('work');
    await shareSkills();
    writeFileSync(join(sharedDir(), 'skills', 'README.md'), 'notes');
    expect(await skillItems(work)).toEqual([]);
    expect(existsSync(join(work.config_dir, 'skills'))).toBe(false);
  });

  it('removes only its own link when a shared skill is removed', async () => {
    const work = account('work');
    await shareSkills('review', 'keep');
    await manager.applyAccount(work);
    // The owner moves the skill out of the shared folder: its files must stay.
    const moved = mkdtempSync(join(tmpdir(), 'puddle-moved-skill-'));
    renameSync(sharedSkill('review'), join(moved, 'review'));
    expect(await skillItems(work, false)).toEqual([
      item('skills/keep', 'in_sync'),
      item('skills/review', 'extra'),
    ]);
    expect(isLink(accountSkill(work, 'review'))).toBe(true);
    expect(await skillItems(work)).toEqual([
      item('skills/keep', 'in_sync'),
      item('skills/review', 'in_sync', true),
    ]);
    expect(existsSync(accountSkill(work, 'review'))).toBe(false);
    expect(isLink(accountSkill(work, 'keep'))).toBe(true);
    expect(listFiles(moved)).toEqual(['review/SKILL.md']);
    expect(links(work)).toEqual({ 'skills/keep': sharedSkill('keep') });
    expect(await skillItems(work)).toEqual([item('skills/keep', 'in_sync')]);
  });

  it('never removes a link Puddle did not record, or one pointed elsewhere since', async () => {
    const work = account('work');
    const outside = mkdtempSync(join(tmpdir(), 'puddle-own-skill-'));
    writeFileSync(join(outside, 'SKILL.md'), '# outside\n');
    await shareSkills('review');
    await manager.applyAccount(work);
    // The account points its link at its own folder, and adds a dangling one.
    unlinkSync(accountSkill(work, 'review'));
    symlinkSync(outside, accountSkill(work, 'review'));
    symlinkSync(join(outside, 'gone'), accountSkill(work, 'dangling'));
    rmSync(sharedSkill('review'), { recursive: true });
    expect(await skillItems(work)).toEqual([
      item('skills/dangling', 'extra'),
      item('skills/review', 'extra'),
    ]);
    expect(readlinkSync(accountSkill(work, 'review'))).toBe(outside);
    expect(isLink(accountSkill(work, 'dangling'))).toBe(true);
    expect(listFiles(outside)).toEqual(['SKILL.md']);
  });

  it('reports a foreign link with a shared skill name as a conflict and keeps it', async () => {
    const work = account('work');
    const outside = mkdtempSync(join(tmpdir(), 'puddle-own-skill-'));
    mkdirSync(join(work.config_dir, 'skills'));
    symlinkSync(outside, accountSkill(work, 'review'));
    await shareSkills('review');
    expect(await skillItems(work)).toEqual([item('skills/review', 'conflict')]);
    expect(readlinkSync(accountSkill(work, 'review'))).toBe(outside);
  });

  it('accepts an existing link to the shared skill without recreating or recording it', async () => {
    const work = account('work');
    await shareSkills('review');
    mkdirSync(join(work.config_dir, 'skills'));
    symlinkSync(sharedSkill('review'), accountSkill(work, 'review'));
    const before = lstatSync(accountSkill(work, 'review')).ino;
    expect(await skillItems(work)).toEqual([item('skills/review', 'in_sync')]);
    expect(lstatSync(accountSkill(work, 'review')).ino).toBe(before);
    expect(links(work) ?? {}).toEqual({});
    // Puddle did not make it, so it stays when the shared skill goes.
    rmSync(sharedSkill('review'), { recursive: true });
    expect(await skillItems(work)).toEqual([item('skills/review', 'extra')]);
    expect(isLink(accountSkill(work, 'review'))).toBe(true);
  });

  it('moves its own link to the current shared folder', async () => {
    const work = account('work');
    await shareSkills('review');
    // A link Puddle made before the Puddle home moved, still recorded.
    const old = mkdtempSync(join(tmpdir(), 'puddle-old-home-'));
    mkdirSync(join(old, 'review'));
    writeFileSync(join(old, 'review', 'SKILL.md'), '# old\n');
    mkdirSync(join(work.config_dir, 'skills'));
    symlinkSync(join(old, 'review'), accountSkill(work, 'review'));
    writeFileSync(
      join(work.config_dir, LEDGER_FILE),
      JSON.stringify({ version: 1, files: {}, links: { 'skills/review': join(old, 'review') } }),
    );
    expect(await skillItems(work, false)).toEqual([item('skills/review', 'missing')]);
    expect(await skillItems(work)).toEqual([item('skills/review', 'in_sync', true)]);
    expect(readlinkSync(accountSkill(work, 'review'))).toBe(sharedSkill('review'));
    expect(links(work)).toEqual({ 'skills/review': sharedSkill('review') });
    expect(listFiles(old)).toEqual(['review/SKILL.md']);
  });

  it('reports a link inside the shared skills folder as a conflict and never links it', async () => {
    const work = account('work');
    const outside = mkdtempSync(join(tmpdir(), 'puddle-planted-skill-'));
    await shareSkills();
    symlinkSync(outside, sharedSkill('planted'));
    expect(await skillItems(work)).toEqual([item('skills/planted', 'conflict')]);
    expect(existsSync(accountSkill(work, 'planted'))).toBe(false);
  });

  it('reports a symlinked skills folder on either side as a conflict and never writes through it', async () => {
    const work = account('work');
    const outside = mkdtempSync(join(tmpdir(), 'puddle-user-skills-'));
    symlinkSync(outside, join(work.config_dir, 'skills'));
    await shareSkills('review');
    expect(await skillItems(work)).toEqual([item('skills/', 'conflict')]);
    expect(readdirSync(outside)).toEqual([]);

    const home = account('home');
    const planted = mkdtempSync(join(tmpdir(), 'puddle-shared-skills-'));
    mkdirSync(join(planted, 'planted'));
    rmSync(join(sharedDir(), 'skills'), { recursive: true });
    symlinkSync(planted, join(sharedDir(), 'skills'));
    expect(await skillItems(home)).toEqual([item('skills/', 'conflict')]);
    expect(existsSync(join(home.config_dir, 'skills'))).toBe(false);
  });

  it('inspects without creating the account skills folder', async () => {
    const work = account('work');
    await shareSkills('review');
    expect(await skillItems(work, false)).toEqual([item('skills/review', 'missing')]);
    expect(existsSync(join(work.config_dir, 'skills'))).toBe(false);
  });

  it('keeps the shared skill and its files when the account is deleted', async () => {
    const work = account('work');
    const home = account('home');
    await shareSkills('review');
    writeFileSync(join(sharedSkill('review'), 'helper.sh'), 'echo hi\n');
    await manager.applyProfile(profileId);
    removeDirWithin(paths.profilesDir, work.config_dir);
    expect(existsSync(work.config_dir)).toBe(false);
    expect(listFiles(sharedSkill('review'))).toEqual(['SKILL.md', 'helper.sh']);
    expect(readFileSync(join(accountSkill(home, 'review'), 'helper.sh'), 'utf8')).toBe('echo hi\n');
  });

  it('offers no adopt or reset for a skill', async () => {
    const work = account('work');
    await shareSkills('review');
    await manager.applyAccount(work);
    expect(await manager.resetItem(work, 'skills', 'skills/review')).toBeNull();
    expect(await manager.adoptItem(work, 'skills', 'skills/review')).toBeNull();
  });
});

describe('per-launch memory settings', () => {
  const SESSION = '2d8f6a1e-2f4c-4d1a-9c55-6a1c0e9b2d3f';
  const launchFile = (a: Account) => join(a.config_dir, 'puddle-launch', `${SESSION}.json`);

  it('writes the launch file and the shared memory folder while the setting is on', async () => {
    const work = account('work');
    turnOn();
    const repo = realpathSync(initRepo());
    const key = claudeProjectKey(repo)!;
    const store = join(paths.profileSessionsDir(profileId, 'claude-code'), key, 'memory');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'MEMORY.md'), '- shared fact\n');
    await manager.prepareLaunch(work, SESSION, repo, 3650);
    const memory = join(sharedDir(), 'memory', key);
    expect(JSON.parse(readFileSync(launchFile(work), 'utf8'))).toEqual({
      autoMemoryDirectory: memory,
      cleanupPeriodDays: 3650,
    });
    expect(readFileSync(join(memory, 'MEMORY.md'), 'utf8')).toBe('- shared fact\n');
    // The account's launch arguments now carry the file.
    expect(
      claudeCode.launchArgs({
        worktreePath: repo,
        sessionId: SESSION,
        skipPermissions: false,
        configDir: work.config_dir,
      }),
    ).toEqual(['--session-id', SESSION, '--settings', launchFile(work)]);
  });

  it('writes nothing and removes an earlier file while the setting is off', async () => {
    const work = account('work');
    const repo = realpathSync(initRepo());
    turnOn();
    await manager.prepareLaunch(work, SESSION, repo, 3650);
    profiles.patchSettings(profileId, { sharedAgentConfig: false });
    await manager.prepareLaunch(work, SESSION, repo, 3650);
    expect(existsSync(launchFile(work))).toBe(false);
    const home = account('home');
    await manager.prepareLaunch(home, SESSION, repo, 3650);
    expect(existsSync(join(home.config_dir, 'puddle-launch'))).toBe(false);
    expect(
      claudeCode.launchArgs({
        worktreePath: repo,
        sessionId: SESSION,
        skipPermissions: false,
        configDir: work.config_dir,
      }),
    ).toEqual(['--session-id', SESSION]);
  });

  it('refuses an account outside the profiles tree before the adapter runs', async () => {
    turnOn();
    const outside = mkdtempSync(join(tmpdir(), 'puddle-foreign-launch-'));
    const foreign = { ...account('work'), config_dir: outside };
    await expect(
      manager.prepareLaunch(foreign, SESSION, realpathSync(initRepo()), 3650),
    ).rejects.toThrow(/outside the Puddle profiles directory/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('does nothing for an agent without the hook', async () => {
    turnOn();
    const other = account('other', 'fake');
    await manager.prepareLaunch(other, SESSION, realpathSync(initRepo()), 3650);
    expect(existsSync(join(other.config_dir, 'puddle-launch'))).toBe(false);
    expect(await manager.collectLaunchSettings(other, () => false)).toBe(0);
  });

  it('collects stale launch files even while the setting is off, and never outside the tree', async () => {
    const work = account('work');
    turnOn();
    await manager.prepareLaunch(work, SESSION, realpathSync(initRepo()), 3650);
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(launchFile(work), old, old);
    profiles.patchSettings(profileId, { sharedAgentConfig: false });
    expect(await manager.collectLaunchSettings(work, () => true)).toBe(0);
    expect(existsSync(launchFile(work))).toBe(true);
    expect(await manager.collectLaunchSettings(work, () => false)).toBe(1);
    expect(existsSync(launchFile(work))).toBe(false);
    const outside = mkdtempSync(join(tmpdir(), 'puddle-foreign-collect-'));
    await expect(
      manager.collectLaunchSettings({ ...work, config_dir: outside }, () => false),
    ).rejects.toThrow(/outside the Puddle profiles directory/);
  });
});

describe("Puddle's history skill copy (M14a)", () => {
  it('stays byte-identical, with its ledger, while shared config is turned on, applied, off and on', async () => {
    const work = account('work');
    expect((await reconcileClaudeHistorySkill(work.config_dir, true)).state).toBe('installed');
    const copyDir = join(work.config_dir, 'skills', 'puddle-history');
    const skillLedger = join(work.config_dir, 'puddle-skills.json');
    const snap = () => ({ copy: treeSnapshot(copyDir), ledger: readFileSync(skillLedger, 'utf8') });
    const before = snap();
    turnOn();
    await manager.enable(profileId);
    mkdirSync(join(sharedDir(), 'skills', 'review'), { recursive: true });
    await manager.applyAccount(work);
    profiles.patchSettings(profileId, { sharedAgentConfig: false });
    await manager.applyAccount(work);
    turnOn();
    await manager.enable(profileId);
    const report = await manager.applyAccount(work);
    expect(snap()).toEqual(before);
    expect(lstatSync(copyDir).isSymbolicLink()).toBe(false);
    expect((report?.items ?? []).map((item) => item.name)).not.toContain('skills/puddle-history');
  });
});

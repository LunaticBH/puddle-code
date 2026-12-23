/**
 * The `puddle-peers` skill in Claude Code accounts (peer agents X18, roadmap
 * 3.13 and 3.14, SPEC §5 "Peer skill"). The history skill's installer now
 * takes a skill descriptor, so one ledger, one staging folder and one set of
 * owner-skill and edited-copy rules serve both skills. These tests show the
 * skill's files (frontmatter, static guide body, launcher, digests), its
 * install and removal through the real Claude adapter on real folders, the
 * core installer's switch and refusal, and the two route triggers. Every
 * child has `windowsHide: true` and a kill timer. No real Claude runs.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PEER_COMMAND_FORMS,
  PEER_GUIDE_STATIC_LINE,
  fillPeerGuide,
  type Account,
} from '@puddle/shared';
import {
  AccountSkillInstaller,
  HISTORY_ACCOUNT_SKILL,
  PEER_ACCOUNT_SKILL,
} from '../../../src/agents/accounts/history-skill-installer.js';
import { ProfileSharedConfig } from '../../../src/agents/accounts/shared-config.js';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { reconcileClaudeHistorySkill } from '../../../src/agents/claude-code/history-skill.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { reconcileClaudePeerSkill } from '../../../src/agents/claude-code/peer-skill.js';
import { CLAUDE_SKILLS_FOLDER } from '../../../src/agents/claude-code/shared-config.js';
import {
  PEER_SKILL_DIGEST,
  PEER_SKILL_FILES,
  PEER_SKILL_LAUNCHER,
  PEER_SKILL_NAME,
} from '../../../src/agents/claude-code/skills/puddle-peers-assets.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase, type Db } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../../src/git/mutex.js';
import { ApiError, apiErrorBody } from '../../../src/http/errors.js';
import { accountRoutes } from '../../../src/http/routes/accounts.js';
import { profileRoutes } from '../../../src/http/routes/profiles.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';
import { ConversationCatalogue } from '../../../src/sessions/conversation-catalogue.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';
import { treeSnapshot } from '../../helpers/history-skill-io.js';
import { linkDirectory } from '../../helpers/links.js';
import {
  PEER_SKILL_MODULE,
  PEER_SKILL_SOURCE_DIR,
  peerSkillFiles,
  peerSkillMarkdown,
  peerSkillModule,
} from '../../../../../scripts/lib/peer-skill.mjs';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

/** Pinned on purpose: any edit to a file fails here until the pin is moved. */
const SKILL_MD_SHA256 = 'f496bab03ab58ad0dc14dbfd368367ca41f0d949bbc73077e98dd5de4f2401d5';
const LAUNCHER_SHA256 = '0581880d2c776bbfd3664f2627dcaf7116098756f2dd5eda3b0fd8b624eede67';
const SET_DIGEST = '5485a079eb996c073104672a62a9a09d68057d9b6cf6b4fc94910f5e08d1e865';

/** The read verbs of roadmap 3.13, the only ones Claude may run without asking. */
const READ_VERBS = [
  'whoami',
  'guide',
  'list',
  'chats',
  'status',
  'asks',
  'wait',
  'reply',
  'observe',
] as const;

const LAUNCHER_FORM = '"${CLAUDE_SKILL_DIR}/bin/puddle-peer"';

/** The command block of the installed copy, written here independently of the generator. */
const COMMAND_BLOCK = [
  'In the Bash tool, type this form:',
  '',
  `  ${LAUNCHER_FORM}`,
  '',
  'If the Bash tool says that form was not found or cannot run, type this',
  'form in the Bash tool instead, and keep using it in this session:',
  '',
  `  ${PEER_COMMAND_FORMS.posix}`,
  '',
  'In the PowerShell tool, always type this form:',
  '',
  `  ${PEER_COMMAND_FORMS.powershell}`,
].join('\n');

function file(name: string): string {
  const found = PEER_SKILL_FILES.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`no ${name} in the module`);
  return found.text;
}

/** SKILL.md split into its frontmatter lines and its body. */
function parts(): { front: string[]; body: string } {
  const text = file('SKILL.md');
  expect(text.startsWith('---\n')).toBe(true);
  const end = text.indexOf('\n---\n', 4);
  expect(end).toBeGreaterThan(0);
  return {
    front: text.slice(4, end).split('\n'),
    body: text.slice(end + '\n---\n'.length),
  };
}

function allowedTools(front: string[]): string[] {
  const start = front.indexOf('allowed-tools:');
  expect(start).toBeGreaterThan(0);
  const rules: string[] = [];
  for (const line of front.slice(start + 1)) {
    const match = /^ {2}- '(.*)'$/.exec(line);
    if (!match) break;
    rules.push(match[1]!);
  }
  return rules;
}

describe('the skill files', () => {
  it('names the skill and its launcher', () => {
    expect(PEER_SKILL_NAME).toBe('puddle-peers');
    expect(PEER_SKILL_LAUNCHER).toBe('bin/puddle-peer');
    expect(PEER_SKILL_FILES.map((entry) => [entry.name, entry.executable])).toEqual([
      ['SKILL.md', false],
      ['bin/puddle-peer', true],
    ]);
  });

  it('pins every file and the set by digest', () => {
    for (const entry of PEER_SKILL_FILES) {
      expect(entry.sha256).toBe(sha256(Buffer.from(entry.text, 'utf8')));
      expect(entry.bytes).toBe(Buffer.byteLength(entry.text, 'utf8'));
    }
    expect(sha256(file('SKILL.md'))).toBe(SKILL_MD_SHA256);
    expect(sha256(file('bin/puddle-peer'))).toBe(LAUNCHER_SHA256);
    const set = createHash('sha256');
    for (const entry of PEER_SKILL_FILES) set.update(`${entry.name}\0${entry.sha256}\n`);
    expect(set.digest('hex')).toBe(SET_DIGEST);
    expect(PEER_SKILL_DIGEST).toBe(SET_DIGEST);
  });

  it('keeps every file ASCII with LF line ends and one final LF', () => {
    for (const entry of PEER_SKILL_FILES) {
      expect(/^[\n\x20-\x7e]*$/.test(entry.text), entry.name).toBe(true);
      expect(entry.text.endsWith('\n')).toBe(true);
      expect(entry.text.endsWith('\n\n')).toBe(false);
    }
  });

  it('pre-approves exactly the read verbs, in the launcher, POSIX and PowerShell forms', () => {
    const { front } = parts();
    expect(front[0]).toBe('name: puddle-peers');
    expect(front[1]).toMatch(/^description: "[^"]+"$/);
    const forms: [string, string][] = [
      ['Bash', LAUNCHER_FORM],
      ['Bash', PEER_COMMAND_FORMS.posix],
      ['PowerShell', PEER_COMMAND_FORMS.powershell],
    ];
    const expected = forms.flatMap(([tool, form]) =>
      READ_VERBS.flatMap((verb) => [`${tool}(${form} ${verb})`, `${tool}(${form} ${verb} *)`]),
    );
    expect(allowedTools(front)).toEqual(expected);
    // Nothing that starts, asks, changes or stops a chat is pre-approved.
    for (const verb of [
      'start',
      'consult',
      'ask',
      'interrupt',
      'steer',
      'set',
      'stop',
      'relay',
      'move',
      'report',
    ])
      expect(front.join('\n')).not.toMatch(new RegExp(`\\b${verb}\\b[ )]`));
  });

  it('holds the static guide, with the launcher form in its command block', () => {
    const { body } = parts();
    expect(body).toBe(
      `\n${fillPeerGuide({ command: COMMAND_BLOCK, peers: PEER_GUIDE_STATIC_LINE, limits: PEER_GUIDE_STATIC_LINE })}`,
    );
    expect(body).toContain(`  ${LAUNCHER_FORM}\n`);
    expect(body.split(PEER_GUIDE_STATIC_LINE).length - 1).toBe(2);
    expect(body).not.toContain('{live:');
    expect(body).not.toContain('{{');
  });

  it('runs the pinned helper from PUDDLE_AGENT_HELPER_DIR, never a script in the skill folder', () => {
    const text = file('bin/puddle-peer');
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    expect(text).toContain('exec "$node" "$helper" "$@"\n');
    expect(text).toContain('helper=$dir/puddle-peer.mjs\n');
    expect(text).not.toContain('$0');
    expect(text).not.toContain('../');
    expect(text).not.toContain('CLAUDE_SKILL_DIR');
  });

  it('is what the generator writes, and each text is its source file byte for byte', async () => {
    expect(await peerSkillModule(repo)).toBe(readFileSync(join(repo, PEER_SKILL_MODULE), 'utf8'));
    const source = readFileSync(join(repo, PEER_SKILL_SOURCE_DIR, 'SKILL.md'), 'utf8');
    expect(await peerSkillMarkdown()).toBe(source);
    const files = await peerSkillFiles(repo);
    for (const entry of PEER_SKILL_FILES) {
      const bytes = readFileSync(join(repo, PEER_SKILL_SOURCE_DIR, ...entry.name.split('/')));
      expect(bytes.equals(Buffer.from(entry.text, 'utf8'))).toBe(true);
      expect(files.find((found: { name: string }) => found.name === entry.name)?.sha256).toBe(
        entry.sha256,
      );
    }
  });

  it("keeps the launcher's line ends pinned in .gitattributes", () => {
    const lines = readFileSync(join(repo, '.gitattributes'), 'utf8').split('\n');
    const line = `${PEER_SKILL_SOURCE_DIR}/bin/puddle-peer text eol=lf`;
    expect(lines).toContain(line);
    expect(lines.indexOf(line)).toBeGreaterThan(lines.indexOf('* text=auto eol=lf'));
  });

  it('is a name shared config never links or touches', () => {
    expect(CLAUDE_SKILLS_FOLDER.reserved).toContain(PEER_SKILL_NAME);
  });
});

const windows = process.platform === 'win32';
const SH = windows ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh';
// Windows without Git for Windows has no sh: Claude's Bash tool needs it too.
const shSkip = existsSync(SH) ? '' : ` (skipped: ${SH} is absent)`;
const FAKE_HELPER = (who: string) =>
  `process.stdout.write(JSON.stringify([${JSON.stringify(who)}, ...process.argv.slice(2)]) + "\\n");\n`;

describe('the launcher', () => {
  let root: string;
  let launcher: string;
  let helpers: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'puddle-peer-launcher-'));
    const skill = join(root, 'skills', 'puddle-peers');
    launcher = join(skill, 'bin', 'puddle-peer');
    mkdirSync(join(skill, 'bin'), { recursive: true, mode: 0o700 });
    writeFileSync(launcher, file('bin/puddle-peer'), { mode: 0o700 });
    // Decoys where a launcher that ran from its own folder would look.
    writeFileSync(join(skill, 'puddle-peer.mjs'), FAKE_HELPER('skill'));
    writeFileSync(join(skill, 'bin', 'puddle-peer.mjs'), FAKE_HELPER('bin'));
    helpers = join(root, 'runtimes', 'r1', 'helpers');
    mkdirSync(helpers, { recursive: true, mode: 0o700 });
    writeFileSync(join(helpers, 'puddle-peer.mjs'), FAKE_HELPER('helpers'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function run(env: Record<string, string | undefined>, words: string[]) {
    const full: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (value !== undefined) full[key] = value;
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete full[key];
      else full[key] = value;
    }
    const line = [
      `"${launcher.replaceAll('\\', '/')}"`,
      ...words.map((word) => `'${word.replaceAll("'", "'\\''")}'`),
    ].join(' ');
    const child = spawn(SH, ['-c', line], { env: full, cwd: root, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    const kill = setTimeout(() => child.kill(), 20_000);
    return new Promise<{ stdout: string; stderr: string; code: number | null }>((done, fail) => {
      child.on('error', (error) => {
        clearTimeout(kill);
        fail(error);
      });
      child.on('close', (code) => {
        clearTimeout(kill);
        done({ stdout, stderr, code });
      });
    });
  }

  it.skipIf(shSkip !== '')(
    `runs the helper in PUDDLE_AGENT_HELPER_DIR with every argument unchanged${shSkip}`,
    async () => {
      const words = ['wait', 'a_1', "it's", '$HOME', '`id`', 'a;b', ''];
      const result = await run(
        { PUDDLE_AGENT_HELPER_NODE: process.execPath, PUDDLE_AGENT_HELPER_DIR: helpers },
        words,
      );
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(['helpers', ...words]);
    },
    30_000,
  );

  for (const [name, env] of [
    ['no helper folder', { PUDDLE_AGENT_HELPER_DIR: undefined }],
    ['an empty helper folder', { PUDDLE_AGENT_HELPER_DIR: '' }],
    ['a relative helper folder', { PUDDLE_AGENT_HELPER_DIR: 'runtimes/r1/helpers' }],
    ['a folder with no helper', { PUDDLE_AGENT_HELPER_DIR: '@root' }],
    ['no Node', { PUDDLE_AGENT_HELPER_NODE: undefined }],
    ['a relative Node', { PUDDLE_AGENT_HELPER_NODE: 'node' }],
  ] as const) {
    it.skipIf(shSkip !== '')(
      `refuses ${name} with not_set_up and exit 8, running nothing${shSkip}`,
      async () => {
        const changes: Record<string, string | undefined> = {
          PUDDLE_AGENT_HELPER_NODE: process.execPath,
          PUDDLE_AGENT_HELPER_DIR: helpers,
          ...env,
        };
        if (changes.PUDDLE_AGENT_HELPER_DIR === '@root') changes.PUDDLE_AGENT_HELPER_DIR = root;
        const result = await run(changes, ['whoami']);
        expect(result.code).toBe(8);
        expect(result.stdout).toBe('');
        expect(result.stderr).toMatch(/^error not_set_up: [\x20-\x7e]+\n$/);
      },
      30_000,
    );
  }
});

describe('the Claude copy', () => {
  let config: string;

  beforeEach(() => {
    config = mkdtempSync(join(tmpdir(), 'puddle-peer-skill-copy-'));
  });

  afterEach(() => {
    rmSync(config, { recursive: true, force: true });
  });

  const copy = () => join(config, 'skills', 'puddle-peers');
  const ledger = () =>
    JSON.parse(readFileSync(join(config, 'puddle-skills.json'), 'utf8')) as {
      skills: Record<string, { files: Record<string, string> }>;
    };

  it('installs the shipped files and records them in the shared ledger', async () => {
    const outcome = await reconcileClaudePeerSkill(config, true);
    expect(outcome).toEqual({ state: 'installed', shared: 'off', logDetail: null });
    for (const entry of PEER_SKILL_FILES)
      expect(readFileSync(join(copy(), ...entry.name.split('/')), 'utf8')).toBe(entry.text);
    expect(ledger().skills['puddle-peers']?.files).toEqual(
      Object.fromEntries(PEER_SKILL_FILES.map((entry) => [entry.name, entry.sha256])),
    );
    expect(existsSync(join(config, 'puddle-skills-staging'))).toBe(false);
  });

  it("keeps the history skill's entry and copy, and the history skill keeps the peer's", async () => {
    await reconcileClaudeHistorySkill(config, true);
    await reconcileClaudePeerSkill(config, true);
    expect(Object.keys(ledger().skills).sort()).toEqual(['puddle-history', 'puddle-peers']);
    await reconcileClaudeHistorySkill(config, false);
    expect(Object.keys(ledger().skills)).toEqual(['puddle-peers']);
    expect(existsSync(join(config, 'skills', 'puddle-history'))).toBe(false);
    expect(existsSync(copy())).toBe(true);
    await reconcileClaudePeerSkill(config, false);
    expect(ledger().skills).toEqual({});
  });

  it('removes only a copy that still matches the ledger', async () => {
    await reconcileClaudePeerSkill(config, true);
    expect((await reconcileClaudePeerSkill(config, false)).state).toBe('off');
    expect(existsSync(copy())).toBe(false);
    expect(existsSync(join(config, 'skills'))).toBe(true);
  });

  it('leaves an edited copy alone in both directions', async () => {
    await reconcileClaudePeerSkill(config, true);
    writeFileSync(join(copy(), 'SKILL.md'), 'my own notes\n');
    // The run before a launch hashes nothing while the ledger records the
    // shipped copy: the edit stays and the copy counts as installed.
    let before = treeSnapshot(config);
    expect((await reconcileClaudePeerSkill(config, true)).state).toBe('installed');
    expect(treeSnapshot(config)).toEqual(before);
    // A removal hashes the copy first.
    expect((await reconcileClaudePeerSkill(config, false)).state).toBe('edited');
    expect(treeSnapshot(config)).toEqual(before);
    // An update from an older release hashes it too.
    const path = join(config, 'puddle-skills.json');
    const recorded = ledger();
    recorded.skills['puddle-peers']!.files['SKILL.md'] = sha256('an older SKILL.md\n');
    writeFileSync(path, JSON.stringify(recorded));
    before = treeSnapshot(config);
    expect((await reconcileClaudePeerSkill(config, true)).state).toBe('edited');
    expect(treeSnapshot(config)).toEqual(before);
    expect(readFileSync(join(copy(), 'SKILL.md'), 'utf8')).toBe('my own notes\n');
  });

  it("leaves the owner's own skill of that name alone", async () => {
    mkdirSync(copy(), { recursive: true });
    writeFileSync(join(copy(), 'SKILL.md'), 'the owner wrote this\n');
    const before = treeSnapshot(config);
    expect((await reconcileClaudePeerSkill(config, true)).state).toBe('owner_skill');
    expect((await reconcileClaudePeerSkill(config, false)).state).toBe('owner_skill');
    expect(treeSnapshot(config)).toEqual(before);
  });
});

describe('the core installer', () => {
  let root: string;
  let paths: PuddlePaths;
  let db: Db;
  let accounts: AccountStore;
  let profiles: ProfileStore;
  let profileId: string;
  let lines: string[];
  let installer: AccountSkillInstaller;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'puddle-peer-skill-installer-'));
    paths = resolvePaths(join(root, 'puddle'));
    ensureHome(paths);
    db = openDatabase(paths.dbFile);
    accounts = new AccountStore(db);
    profiles = new ProfileStore(db);
    profileId = profiles.create({ name: 'main', branch_prefix: '' }).id;
    profiles.patchSettings(profileId, { historySkill: false });
    lines = [];
    installer = new AccountSkillInstaller({
      accounts,
      adapters: new AdapterRegistry([claudeCode, fakeAdapter()]),
      profiles,
      paths,
      sharedConfig: { isEnabled: () => false },
      mutex: new KeyedMutex(),
      log: (line) => lines.push(line),
      skills: [HISTORY_ACCOUNT_SKILL, PEER_ACCOUNT_SKILL],
    });
  });

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  function claude(label: string, owned = true): Account {
    const dir = owned
      ? paths.accountConfigDir(profileId, 'claude-code', label)
      : join(root, 'outside', label);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return accounts.create({
      profile_id: profileId,
      agent_type: 'claude-code',
      label,
      config_dir: dir,
      skip_permissions_default: false,
    });
  }

  const peerCopy = (account: Account) => join(account.config_dir, 'skills', 'puddle-peers');

  it('installs when peerControl turns on and the account may call, and removes when it turns off', async () => {
    const work = claude('work');
    await installer.account(work);
    expect(existsSync(peerCopy(work))).toBe(false);
    profiles.patchSettings(profileId, { peerControl: true });
    await installer.profileChanged(profileId);
    expect(readFileSync(join(peerCopy(work), 'SKILL.md'), 'utf8')).toBe(file('SKILL.md'));
    profiles.patchSettings(profileId, { peerControl: false });
    await installer.profileChanged(profileId);
    expect(existsSync(peerCopy(work))).toBe(false);
    expect(lines).toEqual([]);
  });

  it('installs for full and call_only, and not for start_only or off', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const states: Record<string, boolean> = {};
    for (const access of ['full', 'call_only', 'start_only', 'off'] as const) {
      const account = claude(access);
      accounts.setPeerSettings(account.id, { peer_access: access });
      await installer.account(accounts.get(account.id));
      states[access] = existsSync(peerCopy(account));
    }
    expect(states).toEqual({ full: true, call_only: true, start_only: false, off: false });
  });

  it('reads the account inside the lock, so a lowered peer_access removes the copy', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const work = claude('work');
    await installer.account(work);
    expect(existsSync(peerCopy(work))).toBe(true);
    accounts.setPeerSettings(work.id, { peer_access: 'start_only' });
    // The caller's row is stale: the run reads the stored one.
    await installer.account(work);
    expect(existsSync(peerCopy(work))).toBe(false);
  });

  it('refuses a config_dir outside the profiles tree, writes nothing and logs one line per skill', async () => {
    profiles.patchSettings(profileId, { peerControl: true, historySkill: true });
    const outside = claude('outside', false);
    await installer.account(outside);
    expect(readdirSync(outside.config_dir)).toEqual([]);
    expect(lines).toEqual([
      expect.stringMatching(
        new RegExp(`^account ${outside.id}: history skill not updated: refusing `),
      ),
      expect.stringMatching(
        new RegExp(`^account ${outside.id}: peer skill not updated: refusing `),
      ),
    ]);
  });

  it('refuses a skill target outside the account folder before the hook', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const reconcile = vi.fn();
    const stray: AgentAdapter = {
      ...fakeAdapter(),
      id: 'stray',
      peerGuidanceTarget: () => ({ kind: 'skill', root: join(root, 'elsewhere'), reconcile }),
    };
    const own = new AccountSkillInstaller({
      accounts,
      adapters: new AdapterRegistry([stray]),
      profiles,
      paths,
      sharedConfig: { isEnabled: () => false },
      mutex: new KeyedMutex(),
      log: (line) => lines.push(line),
      skills: [PEER_ACCOUNT_SKILL],
    });
    const dir = paths.accountConfigDir(profileId, 'stray', 'one');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const account = accounts.create({
      profile_id: profileId,
      agent_type: 'stray',
      label: 'one',
      config_dir: dir,
      skip_permissions_default: false,
    });
    await own.account(account);
    expect(reconcile).not.toHaveBeenCalled();
    expect(lines).toEqual([
      expect.stringMatching(new RegExp(`^account ${account.id}: peer skill not updated: `)),
    ]);
  });

  it('installs nothing and logs nothing for an instructions, argv or null target (X18 review)', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const targets = [
      { kind: 'instructions', file: join(root, 'AGENTS.md') } as const,
      { kind: 'argv' } as const,
      null,
    ];
    for (const [index, target] of targets.entries()) {
      const other: AgentAdapter = {
        ...fakeAdapter(),
        id: `other-${index}`,
        peerGuidanceTarget: () => target,
      };
      const own = new AccountSkillInstaller({
        accounts,
        adapters: new AdapterRegistry([other]),
        profiles,
        paths,
        sharedConfig: { isEnabled: () => false },
        mutex: new KeyedMutex(),
        log: (line) => lines.push(line),
        skills: [PEER_ACCOUNT_SKILL],
      });
      const dir = paths.accountConfigDir(profileId, other.id, 'one');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const account = accounts.create({
        profile_id: profileId,
        agent_type: other.id,
        label: 'one',
        config_dir: dir,
        skip_permissions_default: false,
      });
      await own.account(account);
      expect(readdirSync(dir), String(target?.kind)).toEqual([]);
    }
    expect(lines).toEqual([]);
  });

  it('logs a settled peer skill that cannot be installed once per state change (X18 review)', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const work = claude('work');
    // An older build's shared-config link at the reserved name.
    const elsewhere = join(root, 'shared-puddle-peers');
    mkdirSync(elsewhere, { recursive: true });
    mkdirSync(join(work.config_dir, 'skills'), { recursive: true });
    linkDirectory(elsewhere, peerCopy(work));
    await installer.account(work);
    await installer.account(work, { beforeLaunch: true });
    expect(lines).toEqual([`account ${work.id}: peer skill not installed: link_refused`]);
    expect(readdirSync(elsewhere)).toEqual([]);
    // The owner removes the link: the skill installs and nothing more is logged.
    rmSync(peerCopy(work), { force: true });
    await installer.account(work);
    expect(existsSync(join(peerCopy(work), 'SKILL.md'))).toBe(true);
    expect(lines).toHaveLength(1);
    // The same state again after a change is logged again.
    rmSync(peerCopy(work), { recursive: true, force: true });
    rmSync(join(work.config_dir, 'puddle-skills.json'), { force: true });
    linkDirectory(elsewhere, peerCopy(work));
    await installer.account(work);
    expect(lines).toEqual([
      `account ${work.id}: peer skill not installed: link_refused`,
      `account ${work.id}: peer skill not installed: link_refused`,
    ]);
  });

  it('logs nothing for a settled peer skill while peerControl is off (X18 review)', async () => {
    const work = claude('work');
    mkdirSync(join(peerCopy(work)), { recursive: true });
    writeFileSync(join(peerCopy(work), 'SKILL.md'), 'mine\n');
    await installer.account(work);
    expect(lines).toEqual([]);
    profiles.patchSettings(profileId, { peerControl: true });
    await installer.profileChanged(profileId);
    await installer.profileChanged(profileId);
    expect(lines).toEqual([`account ${work.id}: peer skill not installed: owner_skill`]);
    expect(readFileSync(join(peerCopy(work), 'SKILL.md'), 'utf8')).toBe('mine\n');
  });

  it('shares one ledger and one lock with the history skill', async () => {
    profiles.patchSettings(profileId, { peerControl: true, historySkill: true });
    const work = claude('work');
    await installer.account(work, { beforeLaunch: true });
    const ledger = JSON.parse(
      readFileSync(join(work.config_dir, 'puddle-skills.json'), 'utf8'),
    ) as { skills: Record<string, unknown> };
    expect(Object.keys(ledger.skills).sort()).toEqual(['puddle-history', 'puddle-peers']);
    expect(existsSync(join(work.config_dir, 'puddle-skills-staging'))).toBe(false);
  });
});

describe('the route triggers', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  function setup() {
    const f = fixture({ adapter: fakeAdapter() });
    const catalogue = new ConversationCatalogue({
      ...f.stores,
      adapters: f.adapters,
      worktrees: f.worktrees,
    });
    cleanups.push(async () => {
      await catalogue.dispose();
      f.service.beginShutdown();
      f.onboarding.dispose();
    });
    const skills = {
      account: vi.fn(async (_account: Account) => {}),
      settled: vi.fn(async (_id: number) => {}),
      profileChanged: vi.fn(async (_id: string) => {}),
    };
    const app = new Hono();
    app.onError((err, c) =>
      err instanceof ApiError
        ? c.json(apiErrorBody(err), err.status as 400)
        : c.json({ error: { code: 'internal', message: String(err) } }, 500),
    );
    app.route(
      '/api/accounts',
      accountRoutes({ ...f.stores, ...f, catalogue, historySkill: skills }),
    );
    app.route(
      '/api/profiles',
      profileRoutes({
        ...f.stores,
        ...f,
        sharedConfig: new ProfileSharedConfig({
          ...f.stores,
          adapters: f.adapters,
          paths: f.paths,
          mutex: new KeyedMutex(),
        }),
        historySkill: skills,
      }),
    );
    const patch = (path: string, body: unknown) =>
      app.request(path, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    return { f, skills, patch };
  }

  it('runs the profile after a changed peerControl, and not after an unchanged one', async () => {
    const { f, skills, patch } = setup();
    const path = `/api/profiles/${f.ids.profile}/settings`;
    expect((await patch(path, { peerControl: true })).status).toBe(200);
    expect(skills.profileChanged.mock.calls).toEqual([[f.ids.profile]]);
    expect((await patch(path, { peerControl: true })).status).toBe(200);
    expect(skills.profileChanged).toHaveBeenCalledTimes(1);
    expect((await patch(path, { peerControl: false })).status).toBe(200);
    expect(skills.profileChanged).toHaveBeenCalledTimes(2);
  });

  it('runs the account after its peer_access changes, with the stored row', async () => {
    const { f, skills, patch } = setup();
    const path = `/api/accounts/${f.ids.account}`;
    expect((await patch(path, { peer_note: 'reviews' })).status).toBe(200);
    expect(skills.account).not.toHaveBeenCalled();
    expect((await patch(path, { peer_access: 'start_only' })).status).toBe(200);
    expect(skills.account).toHaveBeenCalledTimes(1);
    expect(skills.account.mock.calls[0]![0].peer_access).toBe('start_only');
  });
});

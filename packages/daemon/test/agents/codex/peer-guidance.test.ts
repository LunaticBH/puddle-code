/**
 * The peer guidance of a Codex caller (peer agents X19, roadmap 3.13, SPEC §5
 * "Peer skill"). The recorded facts confirm `-c developer_instructions` for no
 * Puddle launch path with its resume (XF7), so every Codex account gets the
 * pointer in `<config_dir>/AGENTS.md`, created only when absent and ledgered,
 * and no launch argument changes. These tests show the pointer's size and
 * shell form, the writer on real folders, the core installer and the
 * pre-launch step that create and resume both run, and the argument guards.
 * No real Codex runs. The one child, Windows PowerShell 5.1 running the
 * pointer's own line against a stand-in helper, has `windowsHide: true` and a
 * kill timer.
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
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PEER_COMMAND_FORMS, type Account } from '@puddle/shared';
import {
  AccountSkillInstaller,
  HISTORY_ACCOUNT_SKILL,
  PEER_ACCOUNT_SKILL,
} from '../../../src/agents/accounts/history-skill-installer.js';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { codex } from '../../../src/agents/codex/index.js';
import { codexRemoteArgs } from '../../../src/agents/codex/lifecycle.js';
import {
  CODEX_PEER_INSTRUCTIONS_FILE,
  CODEX_PEER_LEDGER,
  CODEX_PEER_POINTER_MAX_BYTES,
  codexPeerInstructions,
  reconcileCodexPeerGuidance,
} from '../../../src/agents/codex/peer-guidance.js';
import { withoutRemotePermissionArgs } from '../../../src/agents/codex/permissions.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase, type Db } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { KeyedMutex } from '../../../src/git/mutex.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';
import { AccountPreLaunch } from '../../../src/sessions/pre-launch.js';
import {
  WINDOWS_PROMPT_BUDGET,
  assertWindowsPromptFits,
} from '../../../src/sessions/windows-prompt.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';
import { linkDirectory } from '../../helpers/links.js';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const PLATFORMS = ['win32', 'linux', 'darwin'] as const;

describe('the pointer', () => {
  it('is under 600 bytes, ASCII and LF, on every platform', () => {
    expect(CODEX_PEER_POINTER_MAX_BYTES).toBe(600);
    for (const platform of PLATFORMS) {
      const text = codexPeerInstructions(platform);
      expect(Buffer.byteLength(text, 'utf8'), platform).toBeLessThan(600);
      expect(/^[\n\x20-\x7e]*$/.test(text), platform).toBe(true);
      expect(text.endsWith('\n'), platform).toBe(true);
      expect(text, platform).toContain('Puddle peers: you can start and use chats');
      expect(text, platform).toContain('Never use it to get round a permission question.');
    }
  });

  it('holds only the PowerShell form on Windows, one call with no &&', () => {
    const windows = codexPeerInstructions('win32');
    expect(windows).toContain(`  ${PEER_COMMAND_FORMS.powershell} guide\n`);
    expect(windows).not.toContain(PEER_COMMAND_FORMS.posix);
    expect(windows).not.toContain(PEER_COMMAND_FORMS.cmd);
    expect(windows).not.toContain('&&');
    // Elsewhere the roadmap's two lines: the POSIX form, then the PowerShell one.
    for (const platform of ['linux', 'darwin'] as const) {
      const text = codexPeerInstructions(platform);
      expect(text).toContain(`  ${PEER_COMMAND_FORMS.posix} guide\n`);
      expect(text).toContain(`  PowerShell: ${PEER_COMMAND_FORMS.powershell} guide\n`);
      expect(text).not.toContain('&&');
    }
  });

  // Windows only: Windows PowerShell 5.1 exists only there, and it is the
  // shell Codex 0.177.4 runs commands in on Windows (XF9).
  it.runIf(process.platform === 'win32')(
    'runs its line under Windows PowerShell 5.1 with -Command',
    async () => {
      const line = codexPeerInstructions('win32')
        .split('\n')
        .find((entry) => entry.trimStart().startsWith('& '));
      expect(line).toBeDefined();
      const helperDir = mkdtempSync(join(tmpdir(), 'puddle-codex-pointer-'));
      try {
        writeFileSync(
          join(helperDir, 'puddle-peer.mjs'),
          'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
        );
        const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
        const powershell = join(
          systemRoot,
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        );
        // PATHEXT is required: without it PowerShell does not treat node.exe as
        // an application and hands it to the shell instead of running it here.
        const env: NodeJS.ProcessEnv = {
          SystemRoot: systemRoot,
          windir: systemRoot,
          TEMP: helperDir,
          TMP: helperDir,
          PATHEXT: '.COM;.EXE;.BAT;.CMD',
          ComSpec: join(systemRoot, 'System32', 'cmd.exe'),
          PATH: join(systemRoot, 'System32'),
          PUDDLE_AGENT_HELPER_NODE: process.execPath,
          PUDDLE_AGENT_HELPER_DIR: helperDir,
        };
        const output = await new Promise<{ code: number | null; stdout: string }>(
          (resolve, reject) => {
            const child = spawn(
              powershell,
              [
                '-NoLogo',
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                `$v = $PSVersionTable.PSVersion; [Console]::Out.Write("$($v.Major).$($v.Minor) "); ${line!.trim()}`,
              ],
              { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
            );
            const timer = setTimeout(() => child.kill(), 30_000);
            let stdout = '';
            child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
            child.on('error', (error) => {
              clearTimeout(timer);
              reject(error);
            });
            child.on('close', (code) => {
              clearTimeout(timer);
              resolve({ code, stdout });
            });
          },
        );
        expect(output.code).toBe(0);
        expect(output.stdout).toBe('5.1 ["guide"]');
      } finally {
        rmSync(helperDir, { recursive: true, force: true });
      }
    },
    40_000,
  );
});

describe('the writer', () => {
  let config: string;
  const agents = () => join(config, CODEX_PEER_INSTRUCTIONS_FILE);
  const ledger = () => join(config, CODEX_PEER_LEDGER);
  const want = () => codexPeerInstructions(process.platform);

  beforeEach(() => {
    config = mkdtempSync(join(tmpdir(), 'puddle-codex-guidance-'));
  });

  afterEach(() => {
    rmSync(config, { recursive: true, force: true });
  });

  it('creates AGENTS.md only when absent, with its ledger, and then leaves it as it is', async () => {
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('installed');
    expect(readFileSync(agents(), 'utf8')).toBe(want());
    expect(JSON.parse(readFileSync(ledger(), 'utf8'))).toEqual({
      version: 1,
      files: { 'AGENTS.md': { sha256: sha256(want()) } },
    });
    const before = statSync(agents()).mtimeMs;
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('installed');
    expect(statSync(agents()).mtimeMs).toBe(before);
    expect(readdirSync(config).sort()).toEqual([CODEX_PEER_INSTRUCTIONS_FILE, CODEX_PEER_LEDGER]);
  });

  it('never changes an owner AGENTS.md and reports it as owner_file', async () => {
    writeFileSync(agents(), 'the owner wrote this\n');
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('owner_file');
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('owner_file');
    expect((await reconcileCodexPeerGuidance(config, false)).state).toBe('off');
    expect(readFileSync(agents(), 'utf8')).toBe('the owner wrote this\n');
    expect(readdirSync(config)).toEqual([CODEX_PEER_INSTRUCTIONS_FILE]);
  });

  it('removes only a copy that matches the ledger, and leaves an edited one alone', async () => {
    await reconcileCodexPeerGuidance(config, true);
    writeFileSync(agents(), `${want()}my own line\n`);
    expect((await reconcileCodexPeerGuidance(config, false)).state).toBe('edited');
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('edited');
    expect(readFileSync(agents(), 'utf8')).toBe(`${want()}my own line\n`);
    writeFileSync(agents(), want());
    expect((await reconcileCodexPeerGuidance(config, false)).state).toBe('off');
    expect(readdirSync(config)).toEqual([]);
  });

  it('replaces only its own older text', async () => {
    writeFileSync(agents(), 'an older Puddle pointer\n');
    writeFileSync(
      ledger(),
      JSON.stringify({
        version: 1,
        files: { 'AGENTS.md': { sha256: sha256('an older Puddle pointer\n') } },
      }),
    );
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('installed');
    expect(readFileSync(agents(), 'utf8')).toBe(want());
    expect(readdirSync(config).sort()).toEqual([CODEX_PEER_INSTRUCTIONS_FILE, CODEX_PEER_LEDGER]);
  });

  it('settles an install a stopped run left pending, by the file it finds', async () => {
    const pending = {
      version: 1,
      files: { 'AGENTS.md': { sha256: sha256(want()), pending: true } },
    };
    // The file was created before the run stopped: it is Puddle's.
    writeFileSync(ledger(), JSON.stringify(pending));
    writeFileSync(agents(), want());
    expect((await reconcileCodexPeerGuidance(config, false)).state).toBe('off');
    expect(readdirSync(config)).toEqual([]);
    // The owner created another file in between: it is the owner's.
    writeFileSync(ledger(), JSON.stringify(pending));
    writeFileSync(agents(), 'the owner wrote this\n');
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('owner_file');
    expect(readFileSync(agents(), 'utf8')).toBe('the owner wrote this\n');
    expect(existsSync(ledger())).toBe(false);
  });

  it('never follows a link at AGENTS.md', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'puddle-codex-elsewhere-'));
    try {
      linkDirectory(elsewhere, agents());
      expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('owner_file');
      expect((await reconcileCodexPeerGuidance(config, false)).state).toBe('off');
      expect(readdirSync(elsewhere)).toEqual([]);
      expect(readdirSync(config)).toEqual([CODEX_PEER_INSTRUCTIONS_FILE]);
    } finally {
      // The config folder and its link go in afterEach. Removing a link never touches its target.
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('writes nothing on an unreadable ledger', async () => {
    writeFileSync(ledger(), 'not json');
    expect((await reconcileCodexPeerGuidance(config, true)).state).toBe('ledger_unreadable');
    expect(readdirSync(config)).toEqual([CODEX_PEER_LEDGER]);
  });

  it('only reads under inspect', async () => {
    expect(
      (
        await reconcileCodexPeerGuidance(config, true, {
          inspect: true,
          sharedDir: null,
          beforeLaunch: false,
        })
      ).state,
    ).toBe('install_due');
    expect(readdirSync(config)).toEqual([]);
  });

  it('leaves a copy Windows holds open due, with its ledger entry', async () => {
    await reconcileCodexPeerGuidance(config, true, undefined, { platform: 'win32' });
    const busy = Object.assign(new Error('busy'), { code: 'EBUSY' });
    const outcome = await reconcileCodexPeerGuidance(config, false, undefined, {
      platform: 'win32',
      io: { rm: () => Promise.reject(busy) },
    });
    expect(outcome.state).toBe('removal_due');
    expect(existsSync(agents())).toBe(true);
    expect(
      (await reconcileCodexPeerGuidance(config, false, undefined, { platform: 'win32' })).state,
    ).toBe('off');
    expect(readdirSync(config)).toEqual([]);
  });
});

describe('through the core installer and the pre-launch step', () => {
  let root: string;
  let paths: PuddlePaths;
  let db: Db;
  let accounts: AccountStore;
  let profiles: ProfileStore;
  let profileId: string;
  let lines: string[];
  let installer: AccountSkillInstaller;
  let preLaunch: AccountPreLaunch;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'puddle-codex-guidance-installer-'));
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
      adapters: new AdapterRegistry([codex, fakeAdapter()]),
      profiles,
      paths,
      sharedConfig: { isEnabled: () => false },
      mutex: new KeyedMutex(),
      log: (line) => lines.push(line),
      skills: [HISTORY_ACCOUNT_SKILL, PEER_ACCOUNT_SKILL],
    });
    preLaunch = new AccountPreLaunch({
      paths,
      profiles,
      sessions: { listByStatus: () => [] },
      historySkill: installer,
    });
  });

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  function codexAccount(label: string, owned = true): Account {
    const dir = owned
      ? paths.accountConfigDir(profileId, 'codex', label)
      : join(root, 'outside', label);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return accounts.create({
      profile_id: profileId,
      agent_type: 'codex',
      label,
      config_dir: dir,
      skip_permissions_default: false,
    });
  }

  const agentsOf = (account: Account) => join(account.config_dir, CODEX_PEER_INSTRUCTIONS_FILE);

  it('is present on launch and resume only when the account may call, and absent otherwise', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const placed: Account[] = [];
    for (const access of ['full', 'call_only', 'start_only', 'off'] as const) {
      const account = codexAccount(access);
      accounts.setPeerSettings(account.id, { peer_access: access });
      placed.push(accounts.get(account.id));
    }
    const present = () =>
      Object.fromEntries(placed.map((account) => [account.label, existsSync(agentsOf(account))]));
    // The launch: session create runs the pre-launch step.
    for (const account of placed) await preLaunch.prepare('launch', account, codex);
    expect(present()).toEqual({ full: true, call_only: true, start_only: false, off: false });
    expect(readFileSync(agentsOf(placed[0]!), 'utf8')).toBe(
      codexPeerInstructions(process.platform),
    );
    // The resume runs the same step: off removes Puddle's copy and its ledger.
    profiles.patchSettings(profileId, { peerControl: false });
    for (const account of placed) await preLaunch.prepare('resume', account, codex);
    expect(present()).toEqual({ full: false, call_only: false, start_only: false, off: false });
    for (const account of placed) expect(readdirSync(account.config_dir)).toEqual([]);
    // On again: the next resume puts it back.
    profiles.patchSettings(profileId, { peerControl: true });
    for (const account of placed) await preLaunch.prepare('resume', account, codex);
    expect(present()).toEqual({ full: true, call_only: true, start_only: false, off: false });
    expect(lines).toEqual([]);
  });

  it('never changes an owner AGENTS.md, and logs owner_file once while peers are on', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const work = codexAccount('work');
    writeFileSync(agentsOf(work), 'the owner wrote this\n');
    await installer.account(work);
    await preLaunch.prepare('launch', work, codex);
    expect(readFileSync(agentsOf(work), 'utf8')).toBe('the owner wrote this\n');
    expect(readdirSync(work.config_dir)).toEqual([CODEX_PEER_INSTRUCTIONS_FILE]);
    expect(lines).toEqual([`account ${work.id}: peer skill not installed: owner_file`]);
  });

  it('refuses a config_dir outside the Puddle profiles tree and writes nothing', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const outside = codexAccount('outside', false);
    await installer.account(outside);
    expect(readdirSync(outside.config_dir)).toEqual([]);
    expect(lines).toEqual([
      expect.stringMatching(
        new RegExp(`^account ${outside.id}: peer skill not updated: refusing `),
      ),
    ]);
  });

  it('refuses an instructions file outside the account folder before the writer runs', async () => {
    profiles.patchSettings(profileId, { peerControl: true });
    const reconcile = vi.fn();
    const stray: AgentAdapter = {
      ...fakeAdapter(),
      id: 'stray',
      peerGuidanceTarget: () => ({
        kind: 'instructions',
        file: join(root, 'elsewhere', 'AGENTS.md'),
        reconcile,
      }),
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
    expect(readdirSync(dir)).toEqual([]);
    expect(lines).toEqual([
      expect.stringMatching(
        new RegExp(`^account ${account.id}: peer skill not updated: refusing `),
      ),
    ]);
  });
});

describe('launch arguments (guards, not failing first)', () => {
  const opts = (prompt?: string) => ({
    worktreePath: join(tmpdir(), 'work'),
    sessionId: '00000000-0000-4000-8000-000000000001',
    skipPermissions: false,
    ...(prompt === undefined ? {} : { prompt }),
  });

  it('carries no guidance on launch, resume or the remote arguments the owner computes, so the Windows prompt budget is untouched', () => {
    // The longest prompt the budget admits once quoted: its two quotes.
    const prompt = 'a'.repeat(WINDOWS_PROMPT_BUDGET - 2);
    expect(() => assertWindowsPromptFits(() => [prompt], 'win32')).not.toThrow();
    const launches = [
      codex.launchArgs(opts(prompt)),
      codex.launchArgs(opts()),
      codex.resumeArgs('thread-1', opts(prompt)),
      codex.resumeArgs('thread-1', opts()),
    ];
    expect(launches[0]).toEqual([prompt]);
    expect(launches[2]).toEqual(['resume', 'thread-1', prompt]);
    for (const args of launches) {
      const remote = codexRemoteArgs('ws://127.0.0.1:1', {
        args: withoutRemotePermissionArgs(args),
        opts: opts(),
      });
      for (const computed of [args, remote]) {
        const text = computed.join('\n');
        expect(text).not.toContain('developer_instructions');
        expect(text).not.toContain('Puddle peers');
        expect(text).not.toContain('puddle-peer.mjs');
      }
    }
  });

  it('permissions.ts refuses the same keys as before', () => {
    const refused = [
      'approval_policy',
      'approvals_reviewer',
      'default_permissions',
      'sandbox_mode',
      'sandbox_workspace_write',
      'permissions',
      'network',
    ];
    for (const key of refused) {
      expect(withoutRemotePermissionArgs(['-c', `${key}=x`]), key).toEqual([]);
      expect(withoutRemotePermissionArgs([`--config=${key}.inner=x`]), key).toEqual([]);
    }
    const kept = ['-c', 'developer_instructions=x', '-c', 'model_reasoning_effort=high'];
    expect(withoutRemotePermissionArgs(kept)).toEqual(kept);
  });
});

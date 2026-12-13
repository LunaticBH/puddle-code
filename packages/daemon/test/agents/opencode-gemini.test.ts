import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import type { LifecycleLaunchContext } from '../../src/agents/adapter.js';
import { geminiChatsDir, geminiCli } from '../../src/agents/gemini-cli/index.js';
import { openCodeDriver } from '../../src/agents/opencode/headless.js';
import { opencode, openCodeSessionsFor } from '../../src/agents/opencode/index.js';

function account(configDir: string, agentType: string): Account {
  return {
    id: 1,
    profile_id: 'p',
    agent_type: agentType,
    label: 'personal',
    config_dir: configDir,
    logged_in: true,
    skip_permissions_default: false,
    created_at: new Date().toISOString(),
  } as Account;
}

const OPTS = { worktreePath: '/wt', sessionId: 'puddle-uuid', skipPermissions: false };

describe('opencode adapter', () => {
  it('isolates every XDG root, since auth.json lives under the DATA root', () => {
    // Verified against opencode 1.18.10 `debug paths`: OPENCODE_CONFIG_DIR
    // relocates nothing, so all four XDG roots must be redirected.
    const env = opencode.env(account('/cfg', 'opencode'));
    // A native join: `\cfg\config` on Windows, the literal POSIX roots elsewhere.
    const root = (sub: string) =>
      process.platform === 'win32' ? join('/cfg', sub) : `/cfg/${sub}`;
    expect(env).toEqual({
      XDG_CONFIG_HOME: root('config'),
      XDG_DATA_HOME: root('data'),
      XDG_CACHE_HOME: root('cache'),
      XDG_STATE_HOME: root('state'),
    });
    expect(env['OPENCODE_CONFIG_DIR']).toBeUndefined();
  });

  it('creates the XDG roots when preparing a fresh config dir', () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    opencode.prepareConfigDir?.(cfg);
    for (const sub of ['config', 'data', 'cache', 'state']) {
      expect(() => mkdirSync(join(cfg, sub), { recursive: false })).toThrow(); // already exists
    }
    const plugin = readFileSync(
      join(cfg, 'config', 'opencode', 'plugins', 'puddle-sync.js'),
      'utf8',
    );
    expect(plugin).toContain('PUDDLE_AGENT_HELPER_DIR');
    const implementation = readFileSync(
      join(cfg, 'config', 'opencode', 'puddle-managed', 'puddle-sync.mjs'),
      'utf8',
    );
    expect(implementation).toContain("event?.type === 'session.created'");
    expect(implementation).toContain('info.parentID');
  });

  it('skips permissions with --auto and seeds the prompt with --prompt', () => {
    expect(opencode.launchArgs(OPTS)).toEqual([]);
    expect(opencode.launchArgs({ ...OPTS, skipPermissions: true, prompt: 'go' })).toEqual([
      '--auto',
      '--prompt',
      'go',
    ]);
    // SPEC §5 used to claim opencode could not flag permissions; --auto exists.
    expect(opencode.capabilities.skipPermissions).toBe(true);
  });

  it('resumes with --session <ses_id>', () => {
    expect(opencode.resumeArgs('ses_abc', OPTS)).toEqual(['--session', 'ses_abc']);
    expect(opencode.loginArgs()).toEqual(['auth', 'login']);
  });

  it('discovers the newest session recorded against the worktree', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    const store = join(cfg, 'data', 'opencode', 'storage', 'session', 'proj');
    mkdirSync(store, { recursive: true });
    writeFileSync(
      join(store, 'ses_old.json'),
      JSON.stringify({ id: 'ses_old', directory: '/wt', time: { updated: 100 } }),
    );
    writeFileSync(
      join(store, 'ses_new.json'),
      JSON.stringify({ id: 'ses_new', directory: '/wt', time: { updated: 200 } }),
    );
    writeFileSync(
      join(store, 'ses_other.json'),
      JSON.stringify({ id: 'ses_other', directory: '/elsewhere', time: { updated: 300 } }),
    );
    writeFileSync(
      join(store, 'ses_child.json'),
      JSON.stringify({
        id: 'ses_child',
        directory: '/wt',
        title: 'child',
        parentID: 'ses_new',
        time: { updated: 400 },
      }),
    );
    expect(await opencode.discoverSessionRef?.('/wt', account(cfg, 'opencode'))).toBe('ses_new');
    expect(await opencode.discoverSessionRef?.('/nope', account(cfg, 'opencode'))).toBeNull();
    const catalogue = await opencode.conversationDiscovery?.discover(account(cfg, 'opencode'));
    expect(catalogue?.map((row) => row.ref)).not.toContain('ses_child');
  });

  it('captures only a newly minted session when the cwd already has history', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    const store = join(cfg, 'data', 'opencode', 'storage', 'session', 'proj');
    mkdirSync(store, { recursive: true });
    writeFileSync(
      join(store, 'ses_old.json'),
      JSON.stringify({ id: 'ses_old', directory: '/wt', time: { created: 100, updated: 100 } }),
    );
    const excluded = await opencode.existingSessionRefs?.('/wt', account(cfg, 'opencode'));
    setTimeout(
      () =>
        writeFileSync(
          join(store, 'ses_new.json'),
          JSON.stringify({
            id: 'ses_new',
            directory: '/wt',
            time: { created: 200, updated: 200 },
          }),
        ),
      20,
    );

    await expect(
      opencode.resolveSessionRef(OPTS, account(cfg, 'opencode'), excluded),
    ).resolves.toBe('ses_new');
  });

  it('recovers by creation time and validates a stored ref', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    const store = join(cfg, 'data', 'opencode', 'storage', 'session', 'proj');
    mkdirSync(store, { recursive: true });
    const firstCreated = Date.parse('2026-07-01T10:00:05.000Z');
    const secondCreated = Date.parse('2026-07-02T10:00:05.000Z');
    writeFileSync(
      join(store, 'ses_first.json'),
      JSON.stringify({
        id: 'ses_first',
        directory: '/wt',
        time: { created: firstCreated, updated: firstCreated },
      }),
    );
    writeFileSync(
      join(store, 'ses_second.json'),
      JSON.stringify({
        id: 'ses_second',
        directory: '/wt',
        time: { created: secondCreated, updated: secondCreated },
      }),
    );
    const context = {
      sessionId: 'puddle-id',
      worktreePath: '/wt',
      createdAt: '2026-07-01T10:00:00.000Z',
    };
    expect(await opencode.discoverSessionRef?.('/wt', account(cfg, 'opencode'), context)).toBe(
      'ses_first',
    );
    expect(await opencode.sessionRefMatches?.('ses_first', context, account(cfg, 'opencode'))).toBe(
      true,
    );
    expect(
      await opencode.sessionRefMatches?.('ses_second', context, account(cfg, 'opencode')),
    ).toBe(false);
    expect(await opencode.hasConversation?.('ses_first', account(cfg, 'opencode'))).toBe(true);
  });

  it('matches a catalogue placement against the native creation time', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    const store = join(cfg, 'data', 'opencode', 'storage', 'session', 'proj');
    mkdirSync(store, { recursive: true });
    const nativeCreatedAt = '2026-07-01T10:00:05.000Z';
    writeFileSync(
      join(store, 'ses_catalogued.json'),
      JSON.stringify({
        id: 'ses_catalogued',
        directory: '/wt',
        time: {
          created: Date.parse(nativeCreatedAt),
          updated: Date.parse(nativeCreatedAt),
        },
      }),
    );
    const context = {
      sessionId: 'catalogue-placement',
      worktreePath: '/wt',
      createdAt: '2026-07-03T10:00:00.000Z',
      nativeCreatedAt,
    };
    expect(
      await opencode.sessionRefMatches?.('ses_catalogued', context, account(cfg, 'opencode')),
    ).toBe(true);
    expect(await opencode.discoverSessionRef?.('/wt', account(cfg, 'opencode'), context)).toBe(
      'ses_catalogued',
    );
  });

  it('refuses an ambiguous creation-time recovery', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    const store = join(cfg, 'data', 'opencode', 'storage', 'session', 'proj');
    mkdirSync(store, { recursive: true });
    const createdAt = Date.parse('2026-07-01T10:00:00.000Z');
    for (const [id, offset] of [
      ['ses_first', 5_000],
      ['ses_second', 10_000],
    ] as const) {
      writeFileSync(
        join(store, `${id}.json`),
        JSON.stringify({
          id,
          directory: '/wt',
          time: { created: createdAt + offset, updated: createdAt + offset },
        }),
      );
    }
    expect(
      await opencode.discoverSessionRef?.('/wt', account(cfg, 'opencode'), {
        sessionId: 'puddle-id',
        worktreePath: '/wt',
        createdAt: '2026-07-01T10:00:00.000Z',
      }),
    ).toBeNull();
  });

  it('returns null rather than guessing when the store is absent', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    expect(await opencode.discoverSessionRef?.('/wt', account(cfg, 'opencode'))).toBeNull();
  });

  it('yields the daemon event loop while indexing a large imported history', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    const store = join(cfg, 'data', 'opencode', 'storage', 'session', 'proj');
    mkdirSync(store, { recursive: true });
    for (let i = 0; i < 200; i++) {
      writeFileSync(
        join(store, `ses_${i}.json`),
        JSON.stringify({
          id: `ses_${i}`,
          directory: i === 199 ? '/wt' : '/other',
          time: { created: i, updated: i },
        }),
      );
    }
    let eventLoopTurn = false;
    const turn = new Promise<void>((resolve) =>
      setImmediate(() => {
        eventLoopTurn = true;
        resolve();
      }),
    );
    const pending = opencode.existingSessionRefs?.('/wt', account(cfg, 'opencode'));
    expect(pending).toBeInstanceOf(Promise);
    await turn;
    expect(eventLoopTurn).toBe(true);
    expect(await pending).toEqual(new Set(['ses_199']));
  });
});

describe('gemini-cli adapter', () => {
  it('installs additive native lifecycle hooks in the isolated Gemini home', () => {
    const cfg = mkdtempSync(join(tmpdir(), 'gm-cfg-'));
    geminiCli.prepareConfigDir?.(cfg);
    const settings = JSON.parse(readFileSync(join(cfg, '.gemini', 'settings.json'), 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    expect(Object.keys(settings.hooks).sort()).toEqual([
      'AfterAgent',
      'BeforeAgent',
      'SessionEnd',
      'SessionStart',
    ]);
    expect(readFileSync(join(cfg, '.gemini', 'puddle-signal.mjs'), 'utf8')).toContain(
      'PUDDLE_AGENT_SIGNAL_NONCE',
    );
  });

  it('isolates via GEMINI_CLI_HOME, never GEMINI_CONFIG_DIR', () => {
    // Verified 0.53.1: GEMINI_CONFIG_DIR is ignored and the CLI falls back to
    // the real ~/.gemini, which would breach SPEC §2.
    const env = geminiCli.env(account('/cfg', 'gemini-cli'));
    // K22: and an API key in the account's own encrypted file, not the keychain.
    expect(env).toEqual({ GEMINI_CLI_HOME: '/cfg', GEMINI_FORCE_FILE_STORAGE: 'true' });
    expect(env['GEMINI_CONFIG_DIR']).toBeUndefined();
  });

  it('presets the session id and stays interactive when seeding a prompt', () => {
    expect(geminiCli.launchArgs(OPTS)).toEqual(['--session-id', 'puddle-uuid']);
    // -p/--prompt is headless and would exit immediately; -i keeps the TUI.
    const withPrompt = geminiCli.launchArgs({ ...OPTS, prompt: 'go' });
    expect(withPrompt).toContain('--prompt-interactive');
    expect(withPrompt).not.toContain('--prompt');
    expect(geminiCli.capabilities.presetSessionId).toBe(true);
  });

  it('skips permissions with the explicit approval mode', () => {
    expect(geminiCli.launchArgs({ ...OPTS, skipPermissions: true })).toEqual([
      '--session-id',
      'puddle-uuid',
      '--approval-mode',
      'yolo',
    ]);
  });

  it('resumes by ref and logs in via a bare launch (it has no auth subcommand)', () => {
    expect(geminiCli.resumeArgs('abc-123', OPTS)).toEqual(['--resume', 'abc-123']);
    expect(geminiCli.loginArgs()).toEqual([]);
  });

  it('echoes the preset id as the session ref', async () => {
    expect(await geminiCli.resolveSessionRef(OPTS, account('/cfg', 'gemini-cli'))).toBe(
      'puddle-uuid',
    );
  });

  it('detects login from the credentials file, since there is no status command', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'gm-cfg-'));
    const dir = join(cfg, '.gemini');
    mkdirSync(dir, { recursive: true });
    expect(await geminiCli.checkLoggedIn?.(account(cfg, 'gemini-cli'))).toBe(false);
    writeFileSync(join(dir, 'oauth_creds.json'), '{}');
    expect(await geminiCli.checkLoggedIn?.(account(cfg, 'gemini-cli'))).toBe(true);
  });

  it('resolves and catalogues chats through the CLI’s own projects.json map', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'gm-cfg-'));
    const dir = join(cfg, '.gemini');
    mkdirSync(join(dir, 'tmp', 'puddle', 'chats'), { recursive: true });
    writeFileSync(
      join(dir, 'projects.json'),
      JSON.stringify({ projects: { '/wt': 'puddle' } }, null, 2),
    );
    // A 0.73.0 chat: the file name holds only the id's first 8 characters.
    const id = '3f1c2b9a-6d4e-4f7a-9b2c-1d2e3f4a5b6c';
    writeFileSync(
      join(dir, 'tmp', 'puddle', 'chats', 'session-2026-12-12T10-15-3f1c2b9a.jsonl'),
      JSON.stringify({ sessionId: id, projectHash: 'h', kind: 'main' }) +
        '\n' +
        JSON.stringify({ id: 'm1', type: 'user', content: [{ text: 'Hello' }] }) +
        '\n',
    );
    expect(await geminiCli.discoverSessionRef?.('/wt', account(cfg, 'gemini-cli'))).toBe(id);
    // An unmapped worktree is a miss, not a wrong answer.
    expect(await geminiCli.discoverSessionRef?.('/other', account(cfg, 'gemini-cli'))).toBeNull();
    expect(await geminiCli.conversationDiscovery?.discover(account(cfg, 'gemini-cli'))).toEqual([
      expect.objectContaining({ ref: id, cwd: '/wt' }),
    ]);
  });

  it('recovers only a chat Gemini could resume, newest first, and never an excluded one', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'gm-cfg-'));
    const chats = join(cfg, '.gemini', 'tmp', 'puddle', 'chats');
    mkdirSync(chats, { recursive: true });
    writeFileSync(
      join(cfg, '.gemini', 'projects.json'),
      JSON.stringify({ projects: { '/wt': 'puddle' } }),
    );
    const chat = (name: string, sessionId: string | null, prompted: boolean, mtime: number) => {
      const file = join(chats, name);
      writeFileSync(
        file,
        (sessionId === null
          ? '{"projectHash":"h"}'
          : JSON.stringify({ sessionId, projectHash: 'h' })) +
          '\n' +
          (prompted ? JSON.stringify({ id: 'm1', type: 'user', content: 'Hi' }) + '\n' : ''),
      );
      utimesSync(file, mtime, mtime);
    };
    chat('session-2026-12-12T10-15-aaaaaaaa.jsonl', 'aaaaaaaa-old', true, 1_000);
    chat('session-2026-12-12T10-16-bbbbbbbb.jsonl', 'bbbbbbbb-new', true, 2_000);
    chat('session-2026-12-12T10-17-cccccccc.jsonl', 'cccccccc-empty', false, 3_000);
    chat('session-2026-12-12T10-18-dddddddd.jsonl', null, true, 4_000);
    const gemini = account(cfg, 'gemini-cli');
    expect(await geminiCli.discoverSessionRef?.('/wt', gemini)).toBe('bbbbbbbb-new');
    const context = {
      sessionId: 'p',
      worktreePath: '/wt',
      createdAt: '2026-12-12T10:00:00Z',
      excludeRefs: new Set(['bbbbbbbb-new']),
    };
    expect(await geminiCli.discoverSessionRef?.('/wt', gemini, context)).toBe('aaaaaaaa-old');
  });
});

// Windows spells one directory several ways (agents/native-cwd.ts): OpenCode
// may record a different drive-letter case or separators, and Gemini CLI
// lower-cases its projects.json keys. These run on every OS with an injected
// platform, and pin POSIX's exact identity beside the Windows match.
describe('Windows-spelt native directories', () => {
  const WORKTREE = 'C:\\Users\\Me\\Projects\\wt';

  it('matches OpenCode sessions recorded under another spelling of the worktree on Windows only', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'oc-cfg-'));
    const store = join(cfg, 'data', 'opencode', 'storage', 'session', 'proj');
    mkdirSync(store, { recursive: true });
    for (const [id, directory, updated] of [
      ['ses_lower', 'c:/users/me/projects/wt', 100],
      ['ses_verbatim', '\\\\?\\C:\\Users\\Me\\Projects\\wt', 200],
      ['ses_exact', WORKTREE, 50],
      ['ses_other', 'C:\\Users\\Me\\Projects\\wt-2', 300],
    ] as const) {
      writeFileSync(
        join(store, `${id}.json`),
        JSON.stringify({ id, directory, time: { created: updated, updated } }),
      );
    }
    const ids = async (platform: NodeJS.Platform) =>
      (await openCodeSessionsFor(cfg, WORKTREE, platform)).map((session) => session.id);
    expect(await ids('win32')).toEqual(['ses_verbatim', 'ses_lower', 'ses_exact']);
    expect(await ids('linux')).toEqual(['ses_exact']);
    expect(await ids('darwin')).toEqual(['ses_exact']);
    // The catalogue keeps each directory exactly as OpenCode recorded it.
    const catalogue = await opencode.conversationDiscovery?.discover(account(cfg, 'opencode'));
    expect(catalogue?.find((row) => row.ref === 'ses_lower')?.cwd).toBe('c:/users/me/projects/wt');
  });

  it('finds Gemini chats through a lower-cased projects.json key on Windows only', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'gm-cfg-'));
    const dir = join(cfg, '.gemini');
    mkdirSync(join(dir, 'tmp', 'wt', 'chats'), { recursive: true });
    writeFileSync(
      join(dir, 'projects.json'),
      JSON.stringify({ projects: { 'c:\\users\\me\\projects\\wt': 'wt' } }),
    );
    writeFileSync(join(dir, 'tmp', 'wt', 'chats', 'session-1.json'), '{}');
    expect(geminiChatsDir(cfg, WORKTREE, 'win32')).toBe(join(dir, 'tmp', 'wt', 'chats'));
    expect(geminiChatsDir(cfg, 'C:/Users/Me/Projects/wt', 'win32')).toBe(
      join(dir, 'tmp', 'wt', 'chats'),
    );
    expect(geminiChatsDir(cfg, 'C:\\Users\\Me\\Projects\\wt-2', 'win32')).toBeNull();
    expect(geminiChatsDir(cfg, WORKTREE, 'linux')).toBeNull();
    expect(geminiChatsDir(cfg, WORKTREE, 'darwin')).toBeNull();
    // An exact key still wins over another spelling on Windows.
    mkdirSync(join(dir, 'tmp', 'exact', 'chats'), { recursive: true });
    writeFileSync(
      join(dir, 'projects.json'),
      JSON.stringify({ projects: { 'c:\\users\\me\\projects\\wt': 'wt', [WORKTREE]: 'exact' } }),
    );
    expect(geminiChatsDir(cfg, WORKTREE, 'win32')).toBe(join(dir, 'tmp', 'exact', 'chats'));
    expect(await geminiCli.conversationDiscovery?.discover(account(cfg, 'gemini-cli'))).toEqual([
      expect.objectContaining({ ref: 'session-1', cwd: 'c:\\users\\me\\projects\\wt' }),
    ]);
  });

  it('never guesses between Gemini projects that spell one Windows directory differently', () => {
    const cfg = mkdtempSync(join(tmpdir(), 'gm-cfg-'));
    const dir = join(cfg, '.gemini');
    for (const name of ['old', 'new', 'same'])
      mkdirSync(join(dir, 'tmp', name, 'chats'), { recursive: true });
    const write = (projects: Record<string, string>) =>
      writeFileSync(join(dir, 'projects.json'), JSON.stringify({ projects }));
    // An older CLI's key comes first in the file; the lower-cased key Gemini
    // writes on Windows names the current project and wins whatever the order.
    write({ 'C:\\Users\\Me\\Projects\\wt': 'old', 'c:\\users\\me\\projects\\wt': 'new' });
    expect(geminiChatsDir(cfg, 'C:/Users/Me/Projects/wt', 'win32')).toBe(
      join(dir, 'tmp', 'new', 'chats'),
    );
    expect(geminiChatsDir(cfg, 'C:\\USERS\\me\\Projects\\wt\\', 'win32')).toBe(
      join(dir, 'tmp', 'new', 'chats'),
    );
    // With no lower-cased key among differing names, discovery refuses.
    write({ 'C:\\Users\\Me\\Projects\\wt': 'old', 'C:/Users/Me/Projects/wt': 'new' });
    expect(geminiChatsDir(cfg, 'c:\\users\\ME\\projects\\wt', 'win32')).toBeNull();
    // Several spellings that agree on the project name are not ambiguous.
    write({ 'C:\\Users\\Me\\Projects\\wt': 'same', 'C:/Users/Me/Projects/wt': 'same' });
    expect(geminiChatsDir(cfg, 'c:\\users\\ME\\projects\\wt', 'win32')).toBe(
      join(dir, 'tmp', 'same', 'chats'),
    );
    // POSIX stays exact.
    expect(geminiChatsDir(cfg, 'C:/Users/Me/Projects/wt', 'linux')).toBe(
      join(dir, 'tmp', 'same', 'chats'),
    );
    expect(geminiChatsDir(cfg, 'c:\\users\\ME\\projects\\wt', 'linux')).toBeNull();
  });

  it('joins the OpenCode headless XDG roots natively on Windows and keeps the POSIX text', () => {
    const context = (configDir: string) =>
      ({
        account: account(configDir, 'opencode'),
        opts: { skipPermissions: false },
      }) as unknown as LifecycleLaunchContext;
    expect(openCodeDriver(context('C:\\Puddle\\acct'), false, 'win32').env).toEqual({
      XDG_CONFIG_HOME: 'C:\\Puddle\\acct\\config',
      XDG_DATA_HOME: 'C:\\Puddle\\acct\\data',
      XDG_CACHE_HOME: 'C:\\Puddle\\acct\\cache',
      XDG_STATE_HOME: 'C:\\Puddle\\acct\\state',
    });
    for (const platform of ['linux', 'darwin'] as const) {
      expect(openCodeDriver(context('/home/me/acct'), false, platform).env).toEqual({
        XDG_CONFIG_HOME: '/home/me/acct/config',
        XDG_DATA_HOME: '/home/me/acct/data',
        XDG_CACHE_HOME: '/home/me/acct/cache',
        XDG_STATE_HOME: '/home/me/acct/state',
      });
    }
  });
});

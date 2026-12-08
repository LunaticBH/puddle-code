import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkAcceptanceEnvironment,
  findOnPath,
  installRecorder,
  portFree,
  recordHookPayload,
  recorderHooks,
} from '../../../../scripts/acceptance/account-switching.mjs';

const SCRIPT = fileURLToPath(
  new URL('../../../../scripts/acceptance/account-switching.mjs', import.meta.url),
);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-acceptance-'));
  dirs.push(dir);
  return dir;
}

/** A Linux terminal set up as the manual script asks, with every probe answering "safe". */
function safeLinux(overrides: Record<string, unknown> = {}) {
  const root = scratch();
  const realHome = join(root, 'owner');
  const home = join(root, 'throwaway');
  mkdirSync(realHome);
  mkdirSync(home);
  const asked: string[] = [];
  return {
    root,
    realHome,
    home,
    asked,
    input: {
      platform: 'linux',
      realHome,
      env: {
        HOME: home,
        PUDDLE_HOME: join(home, '.puddle'),
        PATH: '/usr/bin:/bin',
        DISABLE_AUTOUPDATER: '1',
      } as Record<string, string | undefined>,
      userManagerReachable: () => false,
      portFree: async () => true,
      findOnPath: (name: string) => (name === 'claude' ? '/opt/claude/bin/claude' : null),
      ports: [7433, 7434],
      realpath: (path: string) => {
        asked.push(path);
        try {
          return realpathSync(path);
        } catch {
          return null;
        }
      },
      ...overrides,
    },
  };
}

const ids = (result: { problems: Array<{ id: string }> }) => result.problems.map((p) => p.id);

describe('environment check for the manual two-account run', () => {
  it('passes a plain Linux terminal with a throwaway HOME and names the claude it found', async () => {
    const { input, asked } = safeLinux();
    const result = await checkAcceptanceEnvironment(input);
    expect(result.problems).toEqual([]);
    expect(result.notes.join('\n')).toContain('/opt/claude/bin/claude');
    // The check only resolves the two home folders. It never opens a credential file.
    expect(asked.some((path) => path.includes('credentials'))).toBe(false);
  });

  it('refuses a coding-agent or Puddle shell and names the variables without their values', async () => {
    const { input } = safeLinux();
    input.env.CLAUDECODE = '1';
    input.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
    input.env.PUDDLE_AGENT_SIGNAL_NONCE = 'nonce-value-1234';
    const result = await checkAcceptanceEnvironment(input);
    expect(ids(result)).toEqual(['agent_shell']);
    const message = result.problems[0]!.message;
    expect(message).toContain('CLAUDECODE');
    expect(message).toContain('CLAUDE_CODE_ENTRYPOINT');
    expect(message).toContain('PUDDLE_AGENT_SIGNAL_NONCE');
    expect(message).not.toContain('nonce-value-1234');
  });

  it('refuses API keys and a set CLAUDE_CONFIG_DIR without printing a value', async () => {
    const { input } = safeLinux();
    input.env.ANTHROPIC_API_KEY = 'sk-secret-value';
    input.env.CLAUDE_CONFIG_DIR = '/somewhere/.claude';
    const result = await checkAcceptanceEnvironment(input);
    expect(ids(result).sort()).toEqual(['api_key', 'claude_config_dir']);
    expect(JSON.stringify(result)).not.toContain('sk-secret-value');
    expect(JSON.stringify(result)).not.toContain('/somewhere/.claude');
  });

  it('refuses the real home, a link to it, a folder that holds it and a missing HOME', async () => {
    const { input, realHome, root } = safeLinux();
    // The real home's .puddle is also refused as PUDDLE_HOME.
    const real = await checkAcceptanceEnvironment({
      ...input,
      env: { ...input.env, HOME: realHome, PUDDLE_HOME: join(realHome, '.puddle') },
    });
    expect(ids(real)).toEqual(['home', 'puddle_home']);
    const holder = await checkAcceptanceEnvironment({
      ...input,
      env: { ...input.env, HOME: root, PUDDLE_HOME: join(root, '.puddle') },
    });
    expect(ids(holder)).toEqual(['home']);
    const link = join(scratch(), 'link');
    symlinkSync(realHome, link);
    const linked = await checkAcceptanceEnvironment({
      ...input,
      env: { ...input.env, HOME: link, PUDDLE_HOME: join(link, '.puddle') },
    });
    expect(ids(linked)).toEqual(['home', 'puddle_home']);
    const missing = join(root, 'not-there');
    const absent = await checkAcceptanceEnvironment({
      ...input,
      env: { ...input.env, HOME: missing, PUDDLE_HOME: join(missing, '.puddle') },
    });
    expect(ids(absent)).toEqual(['home']);
    const unset = await checkAcceptanceEnvironment({
      ...input,
      env: { ...input.env, HOME: undefined },
    });
    expect(ids(unset)).toContain('home');
  });

  it('requires PUDDLE_HOME to be the .puddle folder of the throwaway HOME', async () => {
    const { input, realHome, home } = safeLinux();
    for (const puddleHome of [undefined, join(realHome, '.puddle'), join(home, 'other')]) {
      const result = await checkAcceptanceEnvironment({
        ...input,
        env: { ...input.env, PUDDLE_HOME: puddleHome },
      });
      expect(ids(result)).toEqual(['puddle_home']);
    }
  });

  it('refuses a reachable systemd user manager on Linux and never asks on Windows', async () => {
    const { input } = safeLinux({ userManagerReachable: () => true });
    const result = await checkAcceptanceEnvironment(input);
    expect(ids(result)).toEqual(['systemd_user']);
    expect(result.problems[0]!.message).toContain('XDG_RUNTIME_DIR');
    let asked = false;
    const windows = await checkAcceptanceEnvironment({
      ...input,
      platform: 'win32',
      realHome: 'C:\\Users\\owner',
      env: {
        HOME: 'C:\\Temp\\accept',
        USERPROFILE: 'c:\\temp\\ACCEPT',
        PUDDLE_HOME: 'C:\\Temp\\accept\\.puddle',
        DISABLE_AUTOUPDATER: '1',
      },
      realpath: (path: string) => path,
      isDirectory: () => true,
      listDirectory: () => [],
      userManagerReachable: () => {
        asked = true;
        return true;
      },
    });
    expect(asked).toBe(false);
    expect(windows.problems).toEqual([]);
  });

  it('on Windows requires USERPROFILE to be the same throwaway folder as HOME', async () => {
    const { input } = safeLinux();
    const windows = {
      ...input,
      platform: 'win32',
      realHome: 'C:\\Users\\owner',
      realpath: (path: string) => path,
      isDirectory: () => true,
      listDirectory: () => [],
    };
    const env = { HOME: 'C:\\Temp\\accept', PUDDLE_HOME: 'C:\\Temp\\accept\\.puddle' };
    expect(ids(await checkAcceptanceEnvironment({ ...windows, env }))).toEqual(['home']);
    const real = { ...env, USERPROFILE: 'C:\\Users\\owner' };
    expect(ids(await checkAcceptanceEnvironment({ ...windows, env: real }))).toEqual(['home']);
    const both = { HOME: 'c:\\users\\OWNER', USERPROFILE: 'C:\\Users\\owner' };
    const result = await checkAcceptanceEnvironment({
      ...windows,
      env: { ...both, PUDDLE_HOME: 'C:\\Users\\owner\\.puddle' },
    });
    expect(ids(result)).toEqual(['home', 'puddle_home']);
  });

  it('refuses a HOME that already holds anything, such as an earlier run or a linked .puddle', async () => {
    const { input, home } = safeLinux();
    writeFileSync(join(home, 'leftover'), '');
    const stray = await checkAcceptanceEnvironment(input);
    expect(ids(stray)).toEqual(['home']);
    expect(stray.problems[0]!.message).toContain('empty');
    rmSync(join(home, 'leftover'));
    mkdirSync(join(home, '.puddle'));
    expect(ids(await checkAcceptanceEnvironment(input))).toEqual(['home']);
  });

  it('refuses a PUDDLE_HOME that resolves into the real Puddle home', async () => {
    const { input, realHome, home } = safeLinux();
    const realPuddle = join(realHome, '.puddle');
    mkdirSync(realPuddle);
    symlinkSync(realPuddle, join(home, '.puddle'));
    const linked = await checkAcceptanceEnvironment(input);
    expect(ids(linked).sort()).toEqual(['home', 'puddle_home']);
    // A throwaway HOME placed inside the real .puddle is just as unsafe, even while empty.
    const inner = join(realPuddle, 'scratch');
    mkdirSync(inner);
    const nested = await checkAcceptanceEnvironment({
      ...input,
      env: { ...input.env, HOME: inner, PUDDLE_HOME: join(inner, '.puddle') },
    });
    expect(ids(nested)).toEqual(['puddle_home']);
  });

  it('refuses macOS, where the installer would restart the real launchd job', async () => {
    const { input } = safeLinux();
    const result = await checkAcceptanceEnvironment({ ...input, platform: 'darwin' });
    expect(ids(result)).toEqual(['platform']);
    expect(result.problems[0]!.message).toContain('dev.puddle.puddled');
  });

  it('refuses when a Puddle port is taken, naming the port', async () => {
    const { input } = safeLinux({ portFree: async (port: number) => port !== 7434 });
    const result = await checkAcceptanceEnvironment(input);
    expect(ids(result)).toEqual(['ports']);
    expect(result.problems[0]!.message).toContain('7434');
    expect(result.problems[0]!.message).not.toContain('7433');
  });

  it('refuses when no claude is on PATH', async () => {
    const { input } = safeLinux({ findOnPath: () => null });
    expect(ids(await checkAcceptanceEnvironment(input))).toEqual(['claude']);
  });

  it('notes a missing DISABLE_AUTOUPDATER without refusing', async () => {
    const { input } = safeLinux();
    delete input.env.DISABLE_AUTOUPDATER;
    const result = await checkAcceptanceEnvironment(input);
    expect(result.problems).toEqual([]);
    expect(result.notes.join('\n')).toContain('DISABLE_AUTOUPDATER');
  });
});

describe('the default probes', () => {
  it('reports a port as taken while a server listens on it and free after it closes', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    expect(await portFree(address.port)).toBe(false);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await portFree(address.port)).toBe(true);
  });

  it('finds an executable claude on PATH and skips one that is not executable', () => {
    const plain = scratch();
    const exec = scratch();
    writeFileSync(join(plain, 'claude'), '#!/bin/sh\n');
    chmodSync(join(plain, 'claude'), 0o644);
    writeFileSync(join(exec, 'claude'), '#!/bin/sh\n');
    chmodSync(join(exec, 'claude'), 0o755);
    expect(findOnPath('claude', { PATH: `${plain}:${exec}` }, 'linux')).toBe(join(exec, 'claude'));
    expect(findOnPath('claude', { PATH: plain }, 'linux')).toBeNull();
  });

  it('runs as a command, exits 1 in an agent shell and prints no value', () => {
    const home = scratch();
    const result = spawnSync(process.execPath, [SCRIPT, 'check'], {
      windowsHide: true,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        PUDDLE_HOME: join(home, '.puddle'),
        CLAUDECODE: 'marker-value-5678',
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('CLAUDECODE');
    expect(result.stdout).toContain('Not safe to launch');
    expect(result.stdout + result.stderr).not.toContain('marker-value-5678');
  });
});

describe('the hook recorder for facts 2 and 3', () => {
  it('keeps the error fields and the payload keys, and no other value', () => {
    const out = join(scratch(), 'hooks.jsonl');
    recordHookPayload(
      JSON.stringify({
        hook_event_name: 'StopFailure',
        session_id: 'session-uuid-1',
        transcript_path: '/home/x/.claude/projects/p/session.jsonl',
        cwd: '/work/repo',
        error: 'rate_limit',
        error_details: 'Usage limit reached',
        last_assistant_message: 'private reply text',
      }),
      out,
      () => '2026-12-06T00:00:00.000Z',
    );
    recordHookPayload(
      JSON.stringify({
        hook_event_name: 'Notification',
        notification_type: 'quota_auto_resume_scheduled',
        message: 'Continuing automatically at 5pm',
        session_id: 'session-uuid-1',
      }),
      out,
      () => '2026-12-06T00:00:01.000Z',
    );
    const lines = readFileSync(out, 'utf8').trim().split('\n');
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        recorded_at: '2026-12-06T00:00:00.000Z',
        keys: [
          'cwd',
          'error',
          'error_details',
          'hook_event_name',
          'last_assistant_message',
          'session_id',
          'transcript_path',
        ],
        hook_event_name: 'StopFailure',
        error: 'rate_limit',
        error_details: 'Usage limit reached',
      },
      {
        recorded_at: '2026-12-06T00:00:01.000Z',
        keys: ['hook_event_name', 'message', 'notification_type', 'session_id'],
        hook_event_name: 'Notification',
        notification_type: 'quota_auto_resume_scheduled',
        message: 'Continuing automatically at 5pm',
      },
    ]);
    const text = readFileSync(out, 'utf8');
    for (const value of ['session-uuid-1', 'private reply text', '/work/repo', 'projects/p'])
      expect(text).not.toContain(value);
  });

  it('bounds recorded text, records unparsable input as such and never throws', () => {
    const out = join(scratch(), 'hooks.jsonl');
    recordHookPayload(
      JSON.stringify({ hook_event_name: 'StopFailure', error_details: 'x'.repeat(5000) }),
      out,
    );
    recordHookPayload('not json', out);
    expect(() => recordHookPayload('{}', join(scratch(), 'missing', 'dir', 'x'))).not.toThrow();
    const [first, second] = readFileSync(out, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(first.error_details).toHaveLength(500);
    expect(second).toMatchObject({ unparsable: true, keys: [] });
  });

  it('prints hook groups that call the recorder with absolute paths', () => {
    const groups = recorderHooks('/tmp/accept/hooks.jsonl', '/usr/bin/node', '/repo/script.mjs');
    expect(Object.keys(groups)).toEqual(['StopFailure', 'Notification']);
    expect(groups.StopFailure).toEqual([
      {
        hooks: [
          {
            type: 'command',
            command: "'/usr/bin/node' '/repo/script.mjs' record '/tmp/accept/hooks.jsonl'",
          },
        ],
      },
    ]);
    expect(() => recorderHooks('relative.jsonl', '/usr/bin/node', '/repo/script.mjs')).toThrow();
    const quoted = recorderHooks("/tmp/it's/h.jsonl", '/usr/bin/node', '/repo/s.mjs');
    expect(quoted.StopFailure[0]!.hooks[0]!.command).toContain("'/tmp/it'\\''s/h.jsonl'");
  });
});

describe('installing the recorder into an account folder', () => {
  function account() {
    const puddleHome = join(scratch(), '.puddle');
    const configDir = join(puddleHome, 'profiles', 'p1', 'accounts', 'claude-code', 'a');
    mkdirSync(configDir, { recursive: true });
    const puddleHook = { hooks: [{ type: 'command', command: 'sh puddle-hook.sh failed' }] };
    const settings = {
      cleanupPeriodDays: 3650,
      statusLine: { type: 'command', command: 'node puddle-statusline.mjs' },
      hooks: { StopFailure: [puddleHook], Stop: [puddleHook] },
    };
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify(settings, null, 2));
    return { puddleHome, configDir, settings, puddleHook };
  }
  const options = (puddleHome: string) => ({
    puddleHome,
    node: '/usr/bin/node',
    script: '/repo/script.mjs',
  });

  it('adds the recorder groups after the existing hooks and keeps every other key', () => {
    const { puddleHome, configDir, settings, puddleHook } = account();
    const out = join(puddleHome, '..', 'hooks.jsonl');
    installRecorder(configDir, out, options(puddleHome));
    installRecorder(configDir, out, options(puddleHome));
    const written = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'));
    const groups = recorderHooks(out, '/usr/bin/node', '/repo/script.mjs');
    expect(written).toEqual({
      ...settings,
      hooks: {
        StopFailure: [puddleHook, ...groups.StopFailure],
        Stop: [puddleHook],
        Notification: groups.Notification,
      },
    });
  });

  it('refuses a folder outside the Puddle profiles, a linked or corrupt settings file', () => {
    const { puddleHome, configDir } = account();
    const out = join(puddleHome, 'hooks.jsonl');
    const outside = scratch();
    writeFileSync(join(outside, 'settings.json'), '{}');
    expect(() => installRecorder(outside, out, options(puddleHome))).toThrow(/profiles/);
    expect(readFileSync(join(outside, 'settings.json'), 'utf8')).toBe('{}');

    const settings = join(configDir, 'settings.json');
    const target = join(scratch(), 'real-settings.json');
    writeFileSync(target, '{}');
    rmSync(settings);
    symlinkSync(target, settings);
    expect(() => installRecorder(configDir, out, options(puddleHome))).toThrow(/link/);
    expect(readFileSync(target, 'utf8')).toBe('{}');

    rmSync(settings);
    writeFileSync(settings, '{ not json');
    expect(() => installRecorder(configDir, out, options(puddleHome))).toThrow(/not valid JSON/);
    expect(readFileSync(settings, 'utf8')).toBe('{ not json');

    rmSync(settings);
    expect(() => installRecorder(configDir, out, options(puddleHome))).toThrow(/settings.json/);
  });

  it('refuses and keeps a concurrent write by Puddle made while the recorder was being added', () => {
    const { puddleHome, configDir } = account();
    const settings = join(configDir, 'settings.json');
    const concurrent = JSON.stringify({ cleanupPeriodDays: 3650, hooks: { Stop: [] } });
    expect(() =>
      installRecorder(configDir, join(puddleHome, 'hooks.jsonl'), {
        ...options(puddleHome),
        beforeReplace: () => writeFileSync(settings, concurrent),
      }),
    ).toThrow(/changed/);
    expect(readFileSync(settings, 'utf8')).toBe(concurrent);
    expect(readdirSync(configDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});

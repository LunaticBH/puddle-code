import type { SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

interface Spawned {
  file: string;
  args: string[];
  options: SpawnOptions;
}

// Every ssh/scp child is recorded; each fake child exits with `exit.code`
// straight away, or fails to start when `exit.error` is set.
const spawned = vi.hoisted(() => [] as Spawned[]);
const exit = vi.hoisted(() => ({ code: 0, error: null as Error | null, stderr: '' }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (file: string, args: string[], options: SpawnOptions) => {
      spawned.push({ file, args: [...args], options });
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: 4242,
        exitCode: null as number | null,
        signalCode: null,
        kill: () => true,
      });
      setImmediate(() => {
        if (exit.error) return child.emit('error', exit.error);
        if (exit.stderr) child.stderr.write(exit.stderr);
        child.stdout.end();
        child.stderr.end();
        child.exitCode = exit.code;
        child.emit('exit', exit.code, null);
        child.emit('close', exit.code, null);
      });
      return child;
    },
  };
});

const { requirePromptlessSsh, SshTransport } = await import('../../src/lib/transport/ssh.js');
const { spawnClient } = await import('../../src/lib/transport/spawn.js');
const { CliError } = await import('../../src/lib/types.js');

type Options = ConstructorParameters<typeof SshTransport>[1];

/** Every ssh/scp entry point, driven far enough to spawn its child. */
async function spawnAll(transport: InstanceType<typeof SshTransport>) {
  await transport.open();
  await transport.isAlive();
  await transport.cancelForward(4100, 4200);
  await transport.exec('true');
  await transport.runAttached('true').result;
  // The fake child's close ends the channel; its abort is expected.
  transport.openChannel('true').on('error', () => {});
  await new Promise((resolve) => setImmediate(resolve));
  await transport.copyTo('/local/file', '/remote/file');
}

const batchOption = (args: string[]) =>
  args.some((arg, index) => arg === 'BatchMode=yes' && args[index - 1] === '-o');

const home = mkdtempSync(join(tmpdir(), 'puddle-ssh-spawn-'));
beforeAll(() => {
  // A POSIX client's ControlPath lives in the client home.
  vi.stubEnv('PUDDLE_HOME', join(home, '.puddle'));
  if (process.platform === 'win32') {
    // A Windows client resolves a bare ssh and scp on PATH before spawning:
    // give it this test's own (never run, since spawn is mocked), not the machine's.
    const bin = join(home, 'bin');
    mkdirSync(bin);
    for (const name of ['ssh.exe', 'scp.exe']) writeFileSync(join(bin, name), '');
    vi.stubEnv('PATH', bin);
  }
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  spawned.length = 0;
  exit.code = 0;
  exit.error = null;
  exit.stderr = '';
});

/**
 * Windows gives a hidden child no visible console, so it cannot prompt on
 * the user's terminal: only a client without a terminal of its own hides
 * its ssh and scp children, and a Windows client with no console at all
 * also stops every one of them from prompting (BatchMode). POSIX clients
 * keep their argv exactly, whatever the console.
 */
describe('which ssh and scp children hide and never prompt', () => {
  const clients: Array<[string, Options]> = [
    ['the terminal CLI, which may prompt on its console', { hasConsole: true }],
    ['a client without a console (a background frontend)', { hasConsole: false }],
    ['a client asking for batch mode', { hasConsole: true, batchMode: true }],
    ['a graphical embedder with an askpass helper', { askpassProgram: 'askpass.exe' }],
  ];

  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    for (const [client, options] of clients) {
      const windows = platform === 'win32';
      const askpass = options?.askpassProgram !== undefined;
      const batch =
        options?.batchMode === true || (windows && options?.hasConsole === false && !askpass);
      const hidden = askpass || (windows && (batch || options?.hasConsole === false));
      it(`${hidden ? 'hides' : 'keeps'} them${batch ? ' in batch mode' : ''} for ${client} (${platform})`, async () => {
        const ssh = new SshTransport('alice@devbox', { ...options, platform });
        expect(ssh.hideConsole).toBe(hidden);
        expect(ssh.batchMode).toBe(batch);
        await spawnAll(ssh);
        expect(spawned.length).toBe(windows ? 6 : 8); // -O check and cancel need a master
        for (const child of spawned) {
          expect(child.options.windowsHide).toBe(hidden);
          expect(child.options.shell).not.toBe(true);
        }
        if (windows) {
          // Without a master, batch mode reaches every child, the scp included.
          for (const child of spawned) expect(batchOption(child.args)).toBe(batch);
        } else {
          // A master's users never prompt; only open() may, unless asked not to.
          expect(batchOption(spawned[0]!.args)).toBe(batch);
          for (const child of spawned.slice(1)) expect(batchOption(child.args)).toBe(true);
        }
      });
    }
  }

  it('gives a POSIX client the same argv with or without a console', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const argv = async (options: Options) => {
        spawned.length = 0;
        await spawnAll(new SshTransport('alice@devbox', { ...options, platform }));
        return spawned.map(({ file, args }) => ({ file, args }));
      };
      expect(await argv({ hasConsole: false })).toEqual(await argv({ hasConsole: true }));
      expect(await argv({ hasConsole: true })).toEqual(await argv(undefined));
    }
  });

  it('starts no child through a shell in any transport source', () => {
    for (const file of ['ssh.ts', 'tunnel.ts', 'spawn.ts']) {
      const source = readFileSync(
        fileURLToPath(new URL(`../../src/lib/transport/${file}`, import.meta.url)),
        'utf8',
      );
      expect(source).not.toMatch(/shell:\s*true/);
    }
  });
});

describe('requirePromptlessSsh', () => {
  it('opens a batch-mode transport when the host needs no prompt', async () => {
    const ssh = await requirePromptlessSsh('alice@devbox', { platform: 'win32', hasConsole: true });
    expect(ssh.batchMode).toBe(true);
    expect(ssh.hideConsole).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(batchOption(spawned[0]!.args)).toBe(true);
    expect(spawned[0]!.args.slice(-2)).toEqual(['alice@devbox', 'true']);
  });

  it('refuses a host that would prompt, before anything detaches', async () => {
    exit.code = 255; // what ssh -o BatchMode=yes answers instead of prompting
    const refused = requirePromptlessSsh('alice@devbox', { platform: 'win32', hasConsole: true });
    await expect(refused).rejects.toMatchObject({
      code: 'ssh_unreachable',
      message: 'a background frontend on Windows needs SSH to alice@devbox to work without prompts',
      hint: expect.stringContaining('--foreground'),
    });
    expect(batchOption(spawned[0]!.args)).toBe(true);
  });

  it('keeps what ssh itself said, since 255 is also a down host or an unknown key', async () => {
    exit.code = 255;
    exit.stderr =
      'Warning: something earlier\r\n' +
      'No ED25519 host key is known for devbox and you have requested strict checking.\r\n' +
      'Host key verification failed.\r\n';
    const refused = requirePromptlessSsh('alice@devbox', { platform: 'win32', hasConsole: true });
    await expect(refused).rejects.toMatchObject({
      code: 'ssh_unreachable',
      message:
        'a background frontend on Windows needs SSH to alice@devbox to work without prompts ' +
        '(ssh said: Warning: something earlier / No ED25519 host key is known for devbox and ' +
        'you have requested strict checking. / Host key verification failed.)',
      hint: expect.stringContaining('known_hosts'),
    });
    // Only the probe pipes its stderr; the shared terminal keeps stdin and stdout.
    expect(spawned[0]!.options.stdio).toEqual(['inherit', 'inherit', 'pipe']);
  });

  it('leaves an ordinary open() showing ssh on the terminal', async () => {
    await new SshTransport('alice@devbox', { platform: 'win32', hasConsole: true }).open();
    expect(spawned[0]!.options.stdio).toBe('inherit');
  });

  it('reports an ssh that cannot be started as it is', async () => {
    exit.error = Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' });
    await expect(
      requirePromptlessSsh('alice@devbox', { platform: 'win32', hasConsole: true }),
    ).rejects.toThrow(/could not run ssh: spawn ssh ENOENT/);
  });
});

/** The launcher npm's cmd-shim writes for a `#!/usr/bin/env node` script. */
const NPM_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\ssh.mjs" %*',
  '',
].join('\r\n');

/** Windows rules, driven on every OS: the files are only read, never run. */
describe('spawnClient', () => {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-ssh-shim-'));
  const env = { PATH: '', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\cmd.exe' };
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('spawns exactly what it is given on POSIX', () => {
    spawnClient('ssh', ['-o', 'BatchMode=yes', 'host', 'true'], { stdio: 'ignore' }, 'linux');
    expect(spawned).toEqual([
      { file: 'ssh', args: ['-o', 'BatchMode=yes', 'host', 'true'], options: { stdio: 'ignore' } },
    ]);
  });

  it('unwraps an npm-style ssh.cmd into node and its script on Windows', () => {
    const shim = join(dir, 'ssh.cmd');
    writeFileSync(shim, NPM_SHIM);
    writeFileSync(join(dir, 'node.exe'), '');
    spawnClient(shim, ['host', '--', "sh -c 'echo 100%'"], { env, windowsHide: true }, 'win32');
    expect(spawned).toHaveLength(1);
    const [child] = spawned;
    expect(child!.file).toBe(join(dir, 'node.exe'));
    expect(child!.args).toEqual([join(dir, 'ssh.mjs'), 'host', '--', "sh -c 'echo 100%'"]);
    expect(child!.options).toMatchObject({ windowsHide: true, shell: false });
    expect(child!.options.windowsVerbatimArguments).toBeUndefined();
  });

  it('runs another batch file through cmd.exe with strict quoting', () => {
    const wrapper = join(dir, 'wrapper.cmd');
    writeFileSync(wrapper, '@echo off\r\nC:\\OpenSSH\\ssh.exe %*\r\n');
    spawnClient(wrapper, ['-T', 'alice@devbox', 'a b'], { env }, 'win32');
    const [child] = spawned;
    expect(child!.file).toBe('C:\\Windows\\cmd.exe');
    expect(child!.args).toEqual(['/d', '/s', '/c', `""${wrapper}" -T alice@devbox "a b""`]);
    expect(child!.options).toMatchObject({ windowsVerbatimArguments: true, shell: false });
  });

  it('prefers an .exe anywhere on PATH to a batch file earlier on it', () => {
    const first = mkdtempSync(join(dir, 'first-'));
    const second = mkdtempSync(join(dir, 'second-'));
    writeFileSync(join(first, 'ssh.cmd'), '@echo off\r\nC:\\Tools\\proxy.exe %*\r\n');
    writeFileSync(join(second, 'ssh.exe'), '');
    const path = `${first};${second}`;
    spawnClient(
      'ssh',
      ['host', '--', "sh -c 'echo 100%'"],
      { env: { ...env, PATH: path } },
      'win32',
    );
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.file).toBe(join(second, 'ssh.exe'));
    expect(spawned[0]!.args).toEqual(['host', '--', "sh -c 'echo 100%'"]);
    expect(spawned[0]!.options.windowsVerbatimArguments).toBeUndefined();
  });

  it('falls back to a shim on PATH only when no .exe exists there', () => {
    const only = mkdtempSync(join(dir, 'only-'));
    writeFileSync(join(only, 'ssh.cmd'), NPM_SHIM);
    writeFileSync(join(only, 'node.exe'), '');
    spawnClient('ssh', ['host', 'true'], { env: { ...env, PATH: only } }, 'win32');
    expect(spawned[0]!.file).toBe(join(only, 'node.exe'));
    expect(spawned[0]!.args).toEqual([join(only, 'ssh.mjs'), 'host', 'true']);
  });

  it('refuses a bare name no absolute PATH entry has, before anything starts', () => {
    // libuv would search the working directory for it, where a repository's ssh.exe could run.
    let error: unknown;
    try {
      spawnClient('ssh', ['host', 'true'], { env: { ...env, PATH: '.;relative\\bin' } }, 'win32');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({
      code: 'ssh_unreachable',
      message: 'could not run ssh: it was not found on PATH',
    });
    expect(spawned).toEqual([]);
  });

  it('refuses an argument cmd.exe cannot carry, before anything starts', () => {
    const wrapper = join(dir, 'wrapper.cmd');
    writeFileSync(wrapper, '@echo off\r\nC:\\OpenSSH\\ssh.exe %*\r\n');
    let error: unknown;
    try {
      spawnClient(wrapper, ['host', '--', 'sh -c "echo %PATH%"'], { env }, 'win32');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({ code: 'ssh_unreachable' });
    expect(spawned).toEqual([]);
  });

  // Only a process that really runs on Windows resolves an SshTransport's programme this way.
  it.runIf(process.platform === 'win32')('rejects an exec through such a wrapper', async () => {
    const wrapper = join(dir, 'wrapper.cmd');
    writeFileSync(wrapper, '@echo off\r\nC:\\OpenSSH\\ssh.exe %*\r\n');
    const ssh = new SshTransport('alice@devbox', {
      platform: 'win32',
      hasConsole: true,
      sshBinary: wrapper,
    });
    await expect(ssh.exec('echo "%PATH%"')).rejects.toMatchObject({ code: 'ssh_unreachable' });
    expect(spawned).toEqual([]);
  });
});

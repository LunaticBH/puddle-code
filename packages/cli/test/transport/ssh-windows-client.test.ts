import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { listWindowsProcesses, type WindowsProcess } from '@puddle/shared/node/platform';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertFakeExecutable } from '../../../daemon/test/helpers/fake-executable.js';
import { findFreePort } from '../../src/lib/transport/net.js';
import { consoleAttached } from '../../src/lib/transport/spawn.js';
import { requirePromptlessSsh, SshTransport } from '../../src/lib/transport/ssh.js';
import { openCallbackForward, openTunnel } from '../../src/lib/transport/tunnel.js';
import { FAKE_SSH_SCRIPT, fakeSshBinary } from '../helpers/fake-ssh.js';

/**
 * Whether this worker has a console. A child that may prompt keeps it, and
 * without one Windows would give that child a new, visible console window:
 * such cases only run with a console, and every other case passes what is
 * really there, so a console-less worker hides its children.
 */
const hasConsole = process.platform === 'win32' && consoleAttached();

/**
 * A Windows client's ssh children, run for real against the Node fake ssh
 * behind an npm-style `ssh.cmd` shim (helpers/fake-ssh.ts). Nothing here
 * reaches a real host: the fake answers, and `.invalid` names resolve
 * nowhere. Windows only: elsewhere the shim and its unwrapping do not exist,
 * and `ssh-spawn.test.ts` covers the argv on every OS.
 */
describe.runIf(process.platform === 'win32')('a Windows client against a fake ssh.cmd', () => {
  const HOST = 'alice@fixture.invalid';
  let dir = '';
  let fakeSsh = '';
  let argvLog = '';
  let upstream: Server | undefined;

  /** Every argv the fake received since the last check. */
  const received = (): string[][] => {
    if (!existsSync(argvLog)) return [];
    const lines = readFileSync(argvLog, 'utf8').split('\n').filter(Boolean);
    rmSync(argvLog);
    return lines.map((line) => JSON.parse(line) as string[]);
  };
  const batch = (args: string[]) =>
    args.some((arg, index) => arg === 'BatchMode=yes' && args[index - 1] === '-o');

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'puddle-ssh-windows-'));
    fakeSsh = fakeSshBinary(join(dir, 'bin'));
    argvLog = join(dir, 'argv.jsonl');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    rmSync(argvLog, { force: true });
    if (upstream) await new Promise((resolve) => upstream!.close(resolve));
    upstream = undefined;
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // Without a console its unhidden children would open visible windows.
  it.runIf(hasConsole)(
    'runs the shim as node and its script, answering true and an exec (needs a console)',
    async () => {
      vi.stubEnv('FAKE_SSH_ARGV', argvLog);
      vi.stubEnv('FAKE_SSH_ECHO', '1');
      const ssh = new SshTransport(HOST, {
        platform: 'win32',
        hasConsole: true,
        sshBinary: fakeSsh,
      });
      expect(ssh.hideConsole).toBe(false);
      await ssh.open();
      const result = await ssh.exec('echo hello', { timeoutMs: 30_000 });
      expect(result).toMatchObject({ code: 0, stdout: "ran: sh -c 'echo hello'\n" });
      const argv = received();
      expect(argv).toHaveLength(2);
      expect(argv[0]!.slice(-2)).toEqual([HOST, 'true']);
      expect(argv[1]!.slice(-3)).toEqual([HOST, '--', "sh -c 'echo hello'"]);
      // A terminal client may prompt on its console: no batch mode.
      for (const args of argv) expect(batch(args)).toBe(false);
    },
    60_000,
  );

  it('finds a bare ssh on PATH as the shim, never through cmd.exe', async () => {
    const path = `${dirname(fakeSsh)};${dirname(process.execPath)}`;
    // A bare `ssh` must resolve inside this test's directory, or nothing runs.
    assertFakeExecutable('ssh', path, dirname(fakeSsh));
    vi.stubEnv('PATH', path);
    vi.stubEnv('FAKE_SSH_ARGV', argvLog);
    const ssh = new SshTransport(HOST, { platform: 'win32', hasConsole });
    await ssh.open();
    expect(received()).toHaveLength(1);
  }, 60_000);

  it('carries a tunnel through the shimmed forwarder', async () => {
    const server = createServer((socket) => {
      socket.on('error', () => {}); // closing the forwarder may reset it
      socket.end('hello through the tunnel');
    });
    upstream = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const ssh = new SshTransport(HOST, { platform: 'win32', hasConsole, sshBinary: fakeSsh });
    const tunnel = await openTunnel(ssh, port, { sshBinary: fakeSsh });
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        let text = '';
        const socket = connect(tunnel.localPort, '127.0.0.1');
        socket.on('data', (chunk) => (text += chunk.toString()));
        socket.on('end', () => resolve(text));
        socket.on('error', reject);
      });
      expect(reply).toBe('hello through the tunnel');
    } finally {
      await tunnel.close();
    }
  }, 60_000);

  it('never lets a client without a console prompt, in any child', async () => {
    vi.stubEnv('FAKE_SSH_ARGV', argvLog);
    vi.stubEnv('FAKE_SSH_ECHO', '1');
    const ssh = new SshTransport(HOST, {
      platform: 'win32',
      hasConsole: false,
      sshBinary: fakeSsh,
    });
    expect(ssh.hideConsole).toBe(true);
    expect(ssh.batchMode).toBe(true);
    await ssh.open();
    // The shim runs as node and its script here too, hidden.
    expect(await ssh.exec('true', { timeoutMs: 30_000 })).toMatchObject({
      code: 0,
      stdout: "ran: sh -c 'true'\n",
    });
    const argv = received();
    expect(argv).toHaveLength(2);
    for (const args of argv) expect(batch(args)).toBe(true);
  }, 60_000);

  it('refuses a target that would prompt, in batch mode', async () => {
    vi.stubEnv('FAKE_SSH_ARGV', argvLog);
    vi.stubEnv('FAKE_SSH_PROMPT', '1');
    await expect(
      requirePromptlessSsh(HOST, { platform: 'win32', hasConsole: true, sshBinary: fakeSsh }),
    ).rejects.toMatchObject({
      code: 'ssh_unreachable',
      message:
        `a background frontend on Windows needs SSH to ${HOST} to work without prompts ` +
        '(ssh said: alice@devbox: Permission denied (publickey,password).)',
    });
    const argv = received();
    expect(argv).toHaveLength(1);
    expect(batch(argv[0]!)).toBe(true);
  }, 60_000);

  /**
   * A batch file that is not an npm-style shim runs through cmd.exe, so the
   * forwarding ssh is cmd.exe's child: killing cmd.exe alone would leave it
   * holding the port and its session. The fake's command lines name `wrapperDir`.
   */
  describe('through a plain wrapper.cmd', () => {
    let wrapperDir = '';
    let wrapper = '';
    const forwarders = async (): Promise<WindowsProcess[]> =>
      (await listWindowsProcesses({ fresh: true })).filter(
        (entry) =>
          entry.pid !== process.pid &&
          entry.commandLine !== null &&
          entry.commandLine.includes(wrapperDir),
      );
    const settle = async (): Promise<WindowsProcess[]> => {
      // TerminateProcess is asynchronous: give the table up to ten seconds to agree.
      for (let attempt = 0; ; attempt++) {
        const left = await forwarders();
        if (left.length === 0 || attempt === 20) return left;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };

    beforeAll(() => {
      wrapperDir = mkdtempSync(join(tmpdir(), 'puddle-ssh-wrapper-'));
      wrapper = join(wrapperDir, 'ssh.cmd');
      // The `rem` line keeps it from being read as a shim; the script path names wrapperDir.
      writeFileSync(join(wrapperDir, 'ssh.mjs'), readFileSync(FAKE_SSH_SCRIPT, 'utf8'));
      writeFileSync(
        wrapper,
        `@echo off\r\nrem a site wrapper\r\n"${process.execPath}" "${join(wrapperDir, 'ssh.mjs')}" %*\r\n`,
      );
    });
    afterEach(async () => {
      for (const entry of await forwarders()) {
        try {
          process.kill(entry.pid);
        } catch {
          // Already gone.
        }
      }
    });
    afterAll(() => {
      rmSync(wrapperDir, { recursive: true, force: true });
    });

    it('stops the tunnel forwarder and everything it started on close', async () => {
      const server = createServer((socket) => {
        socket.on('error', () => {});
        socket.end('hello through the wrapper');
      });
      upstream = server;
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const ssh = new SshTransport(HOST, { platform: 'win32', hasConsole, sshBinary: wrapper });
      const tunnel = await openTunnel(ssh, port, { sshBinary: wrapper });
      try {
        expect(await forwarders()).not.toEqual([]);
      } finally {
        await tunnel.close();
      }
      expect(await settle()).toEqual([]);
    }, 60_000);

    it("finds the OAuth callback forward as cmd.exe's child, and stops it on close", async () => {
      const port = await findFreePort();
      const ssh = new SshTransport(HOST, { platform: 'win32', hasConsole, sshBinary: wrapper });
      const close = await openCallbackForward(ssh, port, { sshBinary: wrapper });
      expect(close).not.toBeNull();
      await close!();
      expect(await settle()).toEqual([]);
    }, 60_000);
  });
});

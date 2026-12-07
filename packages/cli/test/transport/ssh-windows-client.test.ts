import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertFakeExecutable } from '../../../daemon/test/helpers/fake-executable.js';
import { requirePromptlessSsh, SshTransport } from '../../src/lib/transport/ssh.js';
import { openTunnel } from '../../src/lib/transport/tunnel.js';
import { fakeSshBinary } from '../helpers/fake-ssh.js';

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

  it('runs the shim as node and its script, answering true and an exec', async () => {
    vi.stubEnv('FAKE_SSH_ARGV', argvLog);
    vi.stubEnv('FAKE_SSH_ECHO', '1');
    const ssh = new SshTransport(HOST, { platform: 'win32', hasConsole: true, sshBinary: fakeSsh });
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
  }, 60_000);

  it('finds a bare ssh on PATH as the shim, never through cmd.exe', async () => {
    const path = `${dirname(fakeSsh)};${dirname(process.execPath)}`;
    // A bare `ssh` must resolve inside this test's directory, or nothing runs.
    assertFakeExecutable('ssh', path, dirname(fakeSsh));
    vi.stubEnv('PATH', path);
    vi.stubEnv('FAKE_SSH_ARGV', argvLog);
    const ssh = new SshTransport(HOST, { platform: 'win32', hasConsole: true });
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
    const ssh = new SshTransport(HOST, { platform: 'win32', hasConsole: true, sshBinary: fakeSsh });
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
    await ssh.exec('true', { timeoutMs: 30_000 });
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
      message: `a background frontend on Windows needs SSH to ${HOST} to work without prompts`,
    });
    const argv = received();
    expect(argv).toHaveLength(1);
    expect(batch(argv[0]!)).toBe(true);
  }, 60_000);
});

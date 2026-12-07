import type { SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

interface Spawned {
  file: string;
  args: string[];
  options: SpawnOptions;
}

// Every ssh/scp child is recorded. A `-N` forward runs until it is killed;
// any other child exits 0 straight away. Nothing real is started.
const spawned = vi.hoisted(() => [] as Spawned[]);
// When set, a `-N` forward has already exited when it is spawned and writes
// this to its stderr only afterwards (after `late.ms`), as an ssh whose
// complaint reaches the pipe after its exit does.
const late = vi.hoisted(() => ({ say: null as string | null, ms: 20 }));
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
        pid: 4343,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: () => {
          if (child.exitCode !== null || child.signalCode !== null) return false;
          child.signalCode = 'SIGTERM';
          setImmediate(() => {
            child.stdout.end();
            child.stderr.end();
            child.emit('exit', null, 'SIGTERM');
            child.emit('close', null, 'SIGTERM');
          });
          return true;
        },
      });
      if (args.includes('-N') && late.say !== null) {
        const say = late.say;
        child.exitCode = 255;
        setImmediate(() => child.emit('exit', 255, null));
        setTimeout(() => {
          child.stdout.end();
          child.stderr.end(say);
          child.emit('close', 255, null);
        }, late.ms);
      } else if (!args.includes('-N')) {
        setImmediate(() => {
          child.stdout.end();
          child.stderr.end();
          child.exitCode = 0;
          child.emit('exit', 0, null);
          child.emit('close', 0, null);
        });
      }
      return child;
    },
  };
});

// No socket is opened: the forward is taken as up, and the local port as free.
vi.mock('../../src/lib/transport/net.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/transport/net.js')>();
  return {
    ...actual,
    findFreePort: async () => 40_123,
    tcpListening: async () => false,
    loopbackPortOccupied: async () => true,
    waitForTcp: async () => true,
  };
});

const { SshTransport } = await import('../../src/lib/transport/ssh.js');
const { openCallbackForward, openTunnel } = await import('../../src/lib/transport/tunnel.js');
const { sshStderrMode, sshStderrSettled } = await import('../../src/lib/transport/ssh-stderr.js');

const home = mkdtempSync(join(tmpdir(), 'puddle-ssh-stderr-stdio-'));
beforeAll(() => {
  // A POSIX client's ControlPath lives in the client home.
  vi.stubEnv('PUDDLE_HOME', join(home, '.puddle'));
  if (process.platform === 'win32') {
    // A Windows client resolves a bare ssh and scp on PATH: give it this
    // test's own (never run, since spawn is mocked), not the machine's.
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
  late.say = null;
});

/** The stdio of the children that inherit stderr upstream: forwards and scp. */
async function forwardAndCopyStdio(platform: NodeJS.Platform, askpass: boolean) {
  const ssh = new SshTransport('alice@devbox', {
    platform,
    hasConsole: true,
    ...(askpass ? { askpassProgram: 'askpass.exe' } : {}),
  });
  const tunnel = await openTunnel(ssh, 7434, { ready: async () => true });
  await tunnel.close();
  const closeForward = await openCallbackForward(ssh, 1455, { listening: async () => true });
  expect(closeForward).not.toBeNull();
  await closeForward!();
  await ssh.copyTo('/local/file', '/remote/file');
  const forwards = spawned.filter(({ args }) => args.includes('-N'));
  const copies = spawned.filter(({ args }) => args.includes('alice@devbox:/remote/file'));
  expect(forwards).toHaveLength(2);
  expect(copies).toHaveLength(1);
  return [...forwards, ...copies].map(({ options }) => options.stdio);
}

/**
 * S4-3: only a Windows client in askpass mode (the desktop) pipes the
 * stderr of its forwards and scp, so libuv gives the hidden child no console.
 * Every other client, POSIX included, keeps upstream's inherited stderr.
 */
describe('the stderr of forwards and scp', () => {
  const PIPED = ['ignore', 'ignore', 'pipe'];
  // Upstream's literal stdio at all three call sites, pinned for POSIX.
  const INHERITED = ['ignore', 'ignore', 'inherit'];

  it('is piped on a Windows client with an askpass helper', async () => {
    expect(await forwardAndCopyStdio('win32', true)).toEqual([PIPED, PIPED, PIPED]);
  });

  it('is inherited on a Windows client without an askpass helper', async () => {
    expect(await forwardAndCopyStdio('win32', false)).toEqual([INHERITED, INHERITED, INHERITED]);
  });

  for (const platform of ['linux', 'darwin'] as const) {
    for (const askpass of [false, true]) {
      it(`is inherited unchanged on ${platform} ${askpass ? 'with' : 'without'} askpass`, async () => {
        expect(await forwardAndCopyStdio(platform, askpass)).toEqual([
          INHERITED,
          INHERITED,
          INHERITED,
        ]);
      });
    }
  }

  it('is decided by the client platform and askpass alone', () => {
    expect(sshStderrMode('win32', true)).toBe('pipe');
    expect(sshStderrMode('win32', false)).toBe('inherit');
    for (const platform of ['linux', 'darwin', 'freebsd'] as const) {
      expect(sshStderrMode(platform, true)).toBe('inherit');
      expect(sshStderrMode(platform, false)).toBe('inherit');
    }
  });
});

/**
 * S4-3 review: a failed forward's report is read once its piped stderr has
 * drained, not in the tick its ssh is given up on, so ssh's last line is kept
 * even when it reaches the pipe after the child's exit.
 */
describe('a failed forward’s report on a piped stderr', () => {
  const COMPLAINT = 'Host key verification failed.\n';
  const askpassClient = () =>
    new SshTransport('alice@devbox', {
      platform: 'win32',
      hasConsole: true,
      askpassProgram: 'askpass.exe',
    });

  it('keeps what the tunnel’s first forward said after it exited', async () => {
    late.say = COMPLAINT;
    const warnings: string[] = [];
    const logger = { info() {}, warn: (m: string) => warnings.push(m) };
    await expect(
      openTunnel(askpassClient(), 7434, { ready: async () => false, logger }),
    ).rejects.toThrow(/\(ssh said: Host key verification failed\.\)/);
    expect(warnings.join('\n')).toContain('ssh said: Host key verification failed.');
  });

  it('keeps what the callback forward said after it exited', async () => {
    late.say = COMPLAINT;
    const warnings: string[] = [];
    const logger = { info() {}, warn: (m: string) => warnings.push(m) };
    const closeForward = await openCallbackForward(askpassClient(), 1455, {
      listening: async () => false,
      logger,
    });
    expect(closeForward).toBeNull();
    expect(warnings.join('\n')).toContain(
      'forward did not come up (ssh said: Host key verification failed.)',
    );
  });

  it('stops waiting for a stderr that never ends at its bound', async () => {
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stderr }) as never;
    const started = Date.now();
    await sshStderrSettled(child, 5);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(stderr.readableEnded).toBe(false);
  });

  it('does not wait for an inherited stderr', async () => {
    const child = Object.assign(new EventEmitter(), { stderr: null }) as never;
    await sshStderrSettled(child, 60_000);
  });
});

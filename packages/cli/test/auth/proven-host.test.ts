import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Server, Socket } from 'node:net';
import { Duplex, PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { launcherProofScope } from '@puddle/shared';
import {
  atomicPrivateJson,
  digest,
  initialisePrivateHome,
  ipcPath,
  ipcProof,
  jsonLines,
  listenPrivate,
  readPrivateJson,
} from '@puddle/shared/node';
import { inspectHostLocally } from '../../src/lib/auth/host-inspection.js';
import { relayHostControl } from '../../src/lib/auth/host-control-relay.js';
import {
  requestFrontendShutdown,
  requestInvitation,
  startLauncher,
} from '../../src/lib/auth/launcher.js';
import { acquireAuthority, hostControlProof } from '../../src/lib/auth/connection-authority.js';
import { exitCli } from '../../src/cli/exit.js';
import { LocalTransport } from '../../src/lib/transport/local.js';
import { SshTransport } from '../../src/lib/transport/ssh.js';

import { versionFixture } from '../../../shared/test/helpers/version.js';
/**
 * Fork 72 in the CLI's clients of private pipes: on Windows the
 * host pipe's and the launcher pipe's servers must prove they can read the
 * home before anything else is sent or believed. Most cases run on every OS
 * with an injected platform. Homes sit under the run's profile on Windows (a
 * home elsewhere in the run directory fails the private home check there).
 */

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function home(): string {
  const parent = mkdtempSync(
    join(process.platform === 'win32' ? homedir() : tmpdir(), 'puddle-proven-'),
  );
  cleanup.push(() => rmSync(parent, { recursive: true, force: true }));
  const path = join(parent, '.puddle');
  initialisePrivateHome(path);
  return path;
}

/** A private server at `scope`'s pipe that records each line and answers with `answer`. */
async function serve(
  at: string,
  scope: string,
  answer: (request: Record<string, unknown>, socket: Socket) => void,
) {
  const path = ipcPath(at, scope);
  if (process.platform !== 'win32')
    cleanup.push(() => rmSync(dirname(path), { recursive: true, force: true }));
  const received: Array<Record<string, unknown>> = [];
  const sockets = new Set<Socket>();
  const server: Server = await listenPrivate(path, (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    jsonLines(
      socket,
      (value) => {
        received.push(value as Record<string, unknown>);
        answer(value as Record<string, unknown>, socket);
      },
      () => socket.destroy(),
    );
  });
  cleanup.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { path, received };
}

const version = versionFixture({ version: 'fixture' });
const authority = (extra: object = {}) => ({
  t: 'authority',
  generation: '00000000-0000-4000-8000-000000000000',
  token: `cn_${'a'.repeat(64)}`,
  validForMs: 45_000,
  port: 1,
  version,
  ...extra,
});
const send = (socket: Socket, message: object) => socket.write(JSON.stringify(message) + '\n');
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

describe('host inspection on Windows', () => {
  it('refuses a squatter answering without the home proof, before using its token', async () => {
    const at = home();
    const squatter = await serve(at, 'host', (_request, socket) => send(socket, authority()));
    await expect(inspectHostLocally(at, 'win32')).rejects.toMatchObject({
      code: 'daemon_unreachable',
    });
    expect(squatter.received).toEqual([{ t: 'open', challenge: expect.any(String) }]);
  });

  it('refuses a squatter answering with a wrong proof', async () => {
    const at = home();
    const squatter = await serve(at, 'host', (_request, socket) =>
      send(socket, authority({ proof: 'e'.repeat(64) })),
    );
    await expect(inspectHostLocally(at, 'win32')).rejects.toMatchObject({
      code: 'daemon_unreachable',
    });
    expect(squatter.received).toHaveLength(1);
  });

  it('sends POSIX inspection without a challenge', async () => {
    const at = home();
    const server = await serve(at, 'host', (_request, socket) => socket.destroy());
    await expect(inspectHostLocally(at, 'linux')).rejects.toThrow();
    expect(server.received).toEqual([{ t: 'open' }]);
  });
});

/** A fake host pipe for the relay: its frames and a way to answer. */
function fakePipe() {
  const frames: string[] = [];
  const pipe = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      frames.push(String(chunk));
      callback();
    },
  });
  return { pipe, frames, answer: (message: object) => pipe.push(JSON.stringify(message) + '\n') };
}

function relay(at: string, platform: NodeJS.Platform) {
  const fake = fakePipe();
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on('data', (chunk: Buffer) => lines.push(...String(chunk).split('\n').filter(Boolean)));
  relayHostControl(at, input, output, { platform, connect: () => fake.pipe });
  cleanup.push(() => {
    input.destroy();
    fake.pipe.destroy();
  });
  return { ...fake, input, lines };
}

describe('the SSH helper relay', () => {
  it('passes POSIX frames through unchanged', async () => {
    const at = home();
    const r = relay(at, 'linux');
    r.input.write('{"t":"open"}\n');
    await tick();
    expect(r.frames).toEqual(['{"t":"open"}\n']);
    r.answer(authority());
    await tick();
    expect(r.lines.map((line) => JSON.parse(line) as unknown)).toEqual([authority()]);
    r.input.write('{"t":"renew","resources":[]}\n');
    await tick();
    expect(r.frames[1]).toBe('{"t":"renew","resources":[]}\n');
  });

  it('adds a challenge on Windows and forwards a proven answer', async () => {
    const at = home();
    const r = relay(at, 'win32');
    r.input.write('{"t":"open"}\n');
    await tick();
    const open = JSON.parse(r.frames[0]!) as { challenge: string };
    expect(open).toEqual({ t: 'open', challenge: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const proof = ipcProof(at, 'host', open.challenge);
    r.answer(authority({ proof }));
    await tick();
    expect(JSON.parse(r.lines[0]!)).toEqual(authority({ proof }));
    r.input.write('{"t":"renew","resources":[]}\n');
    await tick();
    expect(r.frames).toHaveLength(2);
  });

  it('refuses an unproven Windows answer and writes nothing more to the pipe', async () => {
    const at = home();
    const r = relay(at, 'win32');
    r.input.write('{"t":"open"}\n');
    await tick();
    r.answer(authority());
    await tick();
    expect(r.lines).toEqual(['{"t":"error","code":"unavailable"}']);
    r.input.write('{"t":"renew","resources":[]}\n');
    await tick();
    expect(r.frames).toHaveLength(1);
    expect(r.pipe.destroyed).toBe(true);
  });

  it('forwards nothing more on Windows before the proof arrives', async () => {
    const at = home();
    const r = relay(at, 'win32');
    r.input.write('{"t":"open"}\n{"t":"renew","resources":[]}\n');
    await tick();
    expect(r.frames).toHaveLength(1);
    expect(r.lines).toEqual(['{"t":"error","code":"unavailable"}']);
  });

  it('refuses a first frame other than open on Windows', async () => {
    const at = home();
    const r = relay(at, 'win32');
    r.input.write('{"t":"renew","resources":[]}\n');
    await tick();
    expect(r.frames).toEqual([]);
    expect(r.lines).toEqual(['{"t":"error","code":"unavailable"}']);
  });
});

describe('the launcher pipe', () => {
  const invite = () => 'http://localhost:7433/#invite=iv_x';

  it('proves itself on Windows before the secret is released, then invites', async () => {
    const at = home();
    const launcher = await startLauncher(at, 'local:test', invite, { platform: 'win32' });
    cleanup.push(() => launcher.close());
    await expect(requestInvitation(at, launcher.path, { platform: 'win32' })).resolves.toBe(
      invite(),
    );
  });

  it('keeps POSIX invitations as they were', async () => {
    const at = home();
    const launcher = await startLauncher(at, 'local:test', invite, { platform: 'linux' });
    cleanup.push(() => launcher.close());
    await expect(requestInvitation(at, launcher.path, { platform: 'linux' })).resolves.toBe(
      invite(),
    );
  });

  for (const [name, answer] of [
    ['answers no proof', (socket: Socket) => send(socket, { t: 'proven', proof: 'e'.repeat(64) })],
    ['answers a URL at once', (socket: Socket) => send(socket, { url: 'http://localhost:1/' })],
    ['stays silent', () => {}],
  ] as const) {
    it(`never sends the stored secret to a squatter that ${name}`, async () => {
      const at = home();
      const path = ipcPath(at, 'launcher:squatted');
      const stored = 'f'.repeat(64);
      atomicPrivateJson(join(at, 'launcher-authority', digest(path) + '.json'), {
        secret: stored,
      });
      const squatter = await serve(at, 'launcher:squatted', (_request, socket) => answer(socket));
      const pending = requestInvitation(at, path, { platform: 'win32' });
      const settled = pending.then(
        () => 'resolved',
        () => 'rejected',
      );
      expect(await settled).toBe('rejected');
      expect(squatter.received).toEqual([{ t: 'challenge', challenge: expect.any(String) }]);
      expect(JSON.stringify(squatter.received)).not.toContain(stored);
    }, 15_000);
  }

  it('accepts a proven Windows shutdown request', async () => {
    const at = home();
    let stopped = 0;
    const launcher = await startLauncher(at, 'local:test', invite, {
      platform: 'win32',
      onShutdown: () => stopped++,
    });
    cleanup.push(() => launcher.close());
    await requestFrontendShutdown(at, launcher.path, { platform: 'win32' });
    expect(stopped).toBe(1);
  });

  it('refuses shutdown off Windows and without a handler', async () => {
    let stopped = 0;
    for (const options of [
      { platform: 'linux' as const, onShutdown: () => stopped++ },
      { platform: 'win32' as const },
    ]) {
      const at = home();
      const launcher = await startLauncher(at, 'local:test', invite, options);
      cleanup.push(() => launcher.close());
      await expect(
        requestFrontendShutdown(at, launcher.path, { platform: options.platform }),
      ).rejects.toThrow();
    }
    expect(stopped).toBe(0);
  });

  it('keeps a live Windows launcher reachable when a second one on its identity fails to bind', async () => {
    const at = home();
    const first = await startLauncher(at, 'local:test', invite, { platform: 'win32' });
    cleanup.push(() => first.close());
    await expect(
      startLauncher(at, 'local:test', () => 'http://localhost:1/', { platform: 'win32' }),
    ).rejects.toThrow();
    await expect(requestInvitation(at, first.path, { platform: 'win32' })).resolves.toBe(invite());
  });

  it('reaches a Windows launcher started after another on its identity closed', async () => {
    const at = home();
    const first = await startLauncher(at, 'local:test', invite, { platform: 'win32' });
    await first.close();
    const next = 'http://localhost:7433/#invite=iv_next';
    const second = await startLauncher(at, 'local:test', () => next, { platform: 'win32' });
    cleanup.push(() => second.close());
    await expect(requestInvitation(at, second.path, { platform: 'win32' })).resolves.toBe(next);
  });

  it("never removes a secret file that holds another launcher's secret", async () => {
    const at = home();
    const launcher = await startLauncher(at, 'local:test', invite, { platform: 'win32' });
    const file = join(at, 'launcher-authority', digest(launcher.path) + '.json');
    const successor = { secret: 'a'.repeat(64) };
    atomicPrivateJson(file, successor);
    await launcher.close();
    expect(readPrivateJson(file)).toEqual(successor);
  });

  it('removes its own secret file when it closes', async () => {
    const at = home();
    const launcher = await startLauncher(at, 'local:test', invite, { platform: 'win32' });
    const file = join(at, 'launcher-authority', digest(launcher.path) + '.json');
    expect(existsSync(file)).toBe(true);
    await launcher.close();
    expect(existsSync(file)).toBe(false);
  });

  it('binds the launcher proof to its pipe', () => {
    const at = home();
    const challenge = 'c'.repeat(64);
    expect(ipcProof(at, launcherProofScope('a'), challenge)).not.toBe(
      ipcProof(at, launcherProofScope('b'), challenge),
    );
  });
});

describe('the CLI host connection', () => {
  it('requires the proof only from a local transport on Windows', () => {
    expect(hostControlProof(new LocalTransport(), 'win32')).toBeDefined();
    expect(hostControlProof(new LocalTransport(), 'linux')).toBeUndefined();
    expect(hostControlProof(new LocalTransport(), 'darwin')).toBeUndefined();
    expect(
      hostControlProof(
        new SshTransport('user@example.invalid', { platform: 'win32', hasConsole: true }),
        'win32',
      ),
    ).toBeUndefined();
  });

  it.runIf(process.platform === 'win32')(
    'refuses a squatter on the local host pipe (acquireAuthority)',
    async () => {
      const at = home();
      const previous = process.env.PUDDLE_HOME;
      process.env.PUDDLE_HOME = at;
      cleanup.push(() => {
        if (previous === undefined) delete process.env.PUDDLE_HOME;
        else process.env.PUDDLE_HOME = previous;
      });
      const squatter = await serve(at, 'host', (_request, socket) => send(socket, authority()));
      await expect(acquireAuthority(new LocalTransport())).rejects.toMatchObject({
        code: 'daemon_unreachable',
      });
      expect(squatter.received).toEqual([{ t: 'open', challenge: expect.any(String) }]);
    },
  );
});

describe('exitCli', () => {
  it('exits at once off Windows', () => {
    const exits: number[] = [];
    exitCli(3, { platform: 'linux', exit: (code) => exits.push(code) });
    exitCli(4, { platform: 'darwin', exit: (code) => exits.push(code) });
    expect(exits).toEqual([3, 4]);
  });

  it('on Windows sets the code and forces the exit after a second, unreferenced', () => {
    const exits: number[] = [];
    const timers: Array<{ ms: number; run: () => void; unref: boolean }> = [];
    const previous = process.exitCode;
    try {
      exitCli(0, {
        platform: 'win32',
        exit: (code) => exits.push(code),
        setTimer: (run, ms) => {
          const timer = { ms, run, unref: false };
          timers.push(timer);
          return {
            unref: () => {
              timer.unref = true;
            },
          };
        },
      });
      expect(process.exitCode).toBe(0);
      expect(exits).toEqual([]);
      expect(timers).toEqual([expect.objectContaining({ ms: 1000, unref: true })]);
      timers[0]!.run();
      expect(exits).toEqual([0]);
    } finally {
      process.exitCode = previous;
    }
  });
});

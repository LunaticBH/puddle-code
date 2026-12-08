import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_PROTOCOL_VERSION, type RuntimeLaunch } from '@puddle/shared';
import { ipcPath, ipcProof, listenPrivate } from '@puddle/shared/node';

// The endpoint check follows the real host, not the injected platform: the
// POSIX check lstats a Unix socket, and on a Windows named pipe a stat would
// open it as a client. That lets the POSIX case run over a real pipe too.
vi.mock('@puddle/shared/node', async (original) => {
  const actual = await original<typeof import('@puddle/shared/node')>();
  return { ...actual, checkIpcEndpoint: (path: string) => actual.checkIpcEndpoint(path) };
});
import { RuntimeClient, RuntimeServerUnproven } from '../../../src/runtime/transport/client.js';
import {
  encodeRuntimeFrame,
  readRuntimeFrames,
  writeRuntimeFrame,
} from '../../../src/runtime/transport/framing.js';

type Behaviour = 'prove' | 'wrong-proof' | 'other-home' | 'error' | 'close';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function fixture() {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-client-proof-'));
  const home = join(parent, '.puddle');
  const launch = {
    identity: { runtime_id: randomUUID(), incarnation: randomUUID() },
    secret: randomBytes(32).toString('hex'),
  } as RuntimeLaunch;
  const scope = `runtime:${launch.identity.runtime_id}`;
  const path = ipcPath(home, scope);
  cleanups.push(() => {
    rmSync(parent, { recursive: true, force: true });
    // POSIX endpoints live in their own directory under /tmp.
    if (process.platform !== 'win32') rmSync(dirname(path), { recursive: true, force: true });
  });
  const controller = { id: randomUUID(), epoch: 1 } as Parameters<typeof RuntimeClient.open>[2];
  return { home, launch, scope, path, controller };
}

/**
 * A test server on the runtime pipe name of the home. It records the raw
 * bytes and the frames it receives and answers a challenge as `behaviour`
 * says; any other request gets `ok`.
 */
async function server(
  home: string,
  scope: string,
  behaviour: Behaviour,
): Promise<{ raw: () => Buffer; frames: Array<Record<string, unknown>> }> {
  const chunks: Buffer[] = [];
  const frames: Array<Record<string, unknown>> = [];
  const sockets = new Set<Socket>();
  const other = join(mkdtempSync(join(tmpdir(), 'puddle-client-proof-other-')), '.puddle');
  const listener: Server = await listenPrivate(ipcPath(home, scope), (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    readRuntimeFrames(
      socket,
      (value) => {
        const request = value as { t: string; id: string; challenge?: string };
        frames.push(request);
        if (request.t !== 'challenge') {
          writeRuntimeFrame(socket, { t: 'ok', id: request.id });
          return;
        }
        if (behaviour === 'close') socket.destroy();
        else if (behaviour === 'error')
          writeRuntimeFrame(socket, {
            t: 'error',
            id: request.id,
            code: 'invalid_request',
            message: 'unknown request',
          });
        else
          writeRuntimeFrame(socket, {
            t: 'proven',
            id: request.id,
            proof:
              behaviour === 'prove'
                ? ipcProof(home, scope, request.challenge!)
                : behaviour === 'other-home'
                  ? ipcProof(other, scope, request.challenge!)
                  : 'ab'.repeat(32),
          });
      },
      () => socket.destroy(),
    );
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    rmSync(join(other, '..'), { recursive: true, force: true });
  });
  return { raw: () => Buffer.concat(chunks), frames };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('runtime client pipe proof (runtime protocol 1.3)', () => {
  it('keeps hello as the first and only handshake frame on POSIX, byte for byte', async () => {
    const { home, launch, scope, controller } = fixture();
    const owner = await server(home, scope, 'prove');
    const client = await RuntimeClient.open(home, launch, controller, 'linux');
    client.close();
    expect(owner.frames.map((frame) => frame.t)).toEqual(['hello']);
    const id = owner.frames[0]!.id;
    // The exact frame a 1.2 client sent, but for the protocol minor.
    expect(owner.raw()).toEqual(
      encodeRuntimeFrame({
        t: 'hello',
        id,
        protocol: RUNTIME_PROTOCOL_VERSION,
        runtime_id: launch.identity.runtime_id,
        incarnation: launch.identity.incarnation,
        secret: launch.secret,
        controller_id: controller.id,
        controller_epoch: controller.epoch,
      }),
    );
    await RuntimeClient.requestShutdown(home, launch, 'linux');
    expect(owner.frames.map((frame) => frame.t)).toEqual(['hello', 'shutdown']);
  });

  it('sends the challenge first on Windows and hello only after a valid proof', async () => {
    const { home, launch, scope, controller } = fixture();
    const owner = await server(home, scope, 'prove');
    const client = await RuntimeClient.open(home, launch, controller, 'win32');
    client.close();
    expect(owner.frames.map((frame) => frame.t)).toEqual(['challenge', 'hello']);
    expect(Object.keys(owner.frames[0]!).sort()).toEqual(['challenge', 'id', 't']);
    expect(owner.frames[0]!.challenge).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each<Behaviour>(['wrong-proof', 'other-home', 'error', 'close'])(
    'sends a squatter no byte of hello or the secret on Windows (%s)',
    async (behaviour) => {
      const { home, launch, scope, controller } = fixture();
      const squatter = await server(home, scope, behaviour);
      await expect(RuntimeClient.open(home, launch, controller, 'win32')).rejects.toBeInstanceOf(
        RuntimeServerUnproven,
      );
      await settle();
      expect(squatter.frames.map((frame) => frame.t)).toEqual(['challenge']);
      const raw = squatter.raw();
      expect(raw.length).toBe(4 + raw.readUInt32BE(0));
      expect(raw.toString('utf8')).not.toContain(launch.secret);
      expect(raw.toString('utf8')).not.toContain(controller.id);
    },
  );

  it('proves the owner before asking it to shut down on Windows', async () => {
    const { home, launch, scope } = fixture();
    const squatter = await server(home, scope, 'wrong-proof');
    await expect(RuntimeClient.requestShutdown(home, launch, 'win32')).rejects.toBeInstanceOf(
      RuntimeServerUnproven,
    );
    await settle();
    expect(squatter.frames.map((frame) => frame.t)).toEqual(['challenge']);
    expect(squatter.raw().toString('utf8')).not.toContain(launch.secret);

    const next = fixture();
    const owner = await server(next.home, next.scope, 'prove');
    await RuntimeClient.requestShutdown(next.home, next.launch, 'win32');
    expect(owner.frames.map((frame) => frame.t)).toEqual(['challenge', 'shutdown']);
    expect(owner.frames[1]).toEqual({
      t: 'shutdown',
      id: owner.frames[1]!.id,
      runtime_id: next.launch.identity.runtime_id,
      incarnation: next.launch.identity.incarnation,
      secret: next.launch.secret,
    });
  });
});

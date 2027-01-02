import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, type Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { controlResponseSchema, type HostShutdownReply } from '@puddle/shared';
import { HostControlClient } from '@puddle/shared/node/host-control';
import { ipcPath, jsonLines } from '@puddle/shared/node';
import { LeaseRegistry } from '../../src/security/leases.js';
import { startHostControl, type HostShutdownControl } from '../../src/security/control.js';

import { versionFixture } from '../../../shared/test/helpers/version.js';
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const accepted = (): HostShutdownReply => ({
  kind: 'attempt',
  attempt: { attempt_id: randomUUID(), phase: 'stopping', owners: [] },
});

async function fixture(execute?: HostShutdownControl['execute'], withControl = true) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-control-shutdown-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  let now = 0;
  const registry = new LeaseRegistry(() => now);
  cleanups.push(() => registry.dispose());
  const control = {
    execute: vi.fn<HostShutdownControl['execute']>(execute ?? (async () => accepted())),
    release: vi.fn<HostShutdownControl['release']>(),
  };
  cleanups.push(
    await startHostControl(
      home,
      registry,
      () => ({ port: 7434, version: versionFixture({ version: 'fixture' }) }),
      undefined,
      undefined,
      withControl ? control : undefined,
    ),
  );
  let socket!: Socket;
  const client = new HostControlClient(async () => {
    socket = connect(ipcPath(home, 'host'));
    return socket;
  }, false);
  cleanups.push(() => client.close());
  await client.establish();
  return {
    home,
    control,
    client,
    socket: () => socket,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function exchange(socket: Socket, message: unknown) {
  const reply = new Promise<ReturnType<typeof controlResponseSchema.parse>>((resolve, reject) => {
    const stop = jsonLines(
      socket,
      (value) => {
        stop();
        resolve(controlResponseSchema.parse(value));
      },
      () => reject(new Error('invalid response')),
    );
    socket.once('error', reject);
  });
  socket.write(JSON.stringify(message) + '\n');
  return reply;
}

it('correlates shut down replies and releases the channel when its socket closes', async () => {
  const f = await fixture();
  const reply = await f.client.hostShutdown({ action: 'status', attempt_id: randomUUID() });
  expect(reply.kind).toBe('attempt');
  expect(f.control.execute).toHaveBeenCalledOnce();
  const [, authorised, channel] = f.control.execute.mock.calls[0]!;
  expect(authorised()).toBe(true);
  expect(f.control.release).not.toHaveBeenCalled();
  f.socket().destroy();
  await vi.waitFor(() => expect(f.control.release).toHaveBeenCalledWith(channel));
  expect(authorised()).toBe(false);
});

it('denies a profile-scoped channel, as a connector or remote lease would hold', async () => {
  const f = await fixture();
  const socket = connect(ipcPath(f.home, 'host'));
  cleanups.push(() => {
    socket.destroy();
  });
  expect((await exchange(socket, { t: 'open', profile: '0123456789' })).t).toBe('authority');
  for (const command of [
    { action: 'review' },
    {
      action: 'stop-sessions',
      review_id: randomUUID(),
      fingerprint: 'f'.repeat(64),
      attempt_id: randomUUID(),
      consented: [],
    },
    { action: 'abandon', attempt_id: randomUUID() },
    { action: 'exit-daemon', attempt_id: randomUUID() },
  ]) {
    const request_id = randomUUID();
    expect(await exchange(socket, { t: 'host-shutdown', request_id, command })).toEqual({
      t: 'host-shutdown-result',
      request_id,
      result: { kind: 'error', code: 'rejected' },
    });
  }
  expect(f.control.execute).not.toHaveBeenCalled();
});

it('denies a channel that has not opened its authority', async () => {
  const f = await fixture();
  const socket = connect(ipcPath(f.home, 'host'));
  cleanups.push(() => {
    socket.destroy();
  });
  const request_id = randomUUID();
  expect(
    await exchange(socket, { t: 'host-shutdown', request_id, command: { action: 'review' } }),
  ).toEqual({ t: 'host-shutdown-result', request_id, result: { kind: 'error', code: 'rejected' } });
  expect(f.control.execute).not.toHaveBeenCalled();
});

it('keeps an accepted stop as answered when authority ends after acceptance', async () => {
  const lapse = { now: () => {} };
  const result = accepted();
  const f = await fixture(async (command) => {
    // The lease lapses while the daemon accepts the attempt.
    lapse.now();
    return command.action === 'review' ? { kind: 'error', code: 'failed' } : result;
  });
  lapse.now = () => f.advance(46_000);
  f.advance(1000);
  const stopped = f.client.hostShutdown({
    action: 'stop-sessions',
    review_id: randomUUID(),
    fingerprint: 'f',
    attempt_id: randomUUID(),
    consented: [],
  });
  expect(await stopped).toEqual(result);
});

it('withholds a read when authority ends before its reply', async () => {
  const lapse = { now: () => {} };
  const f = await fixture(async () => {
    lapse.now();
    return accepted();
  });
  lapse.now = () => f.advance(46_000);
  expect(await f.client.hostShutdown({ action: 'status', attempt_id: randomUUID() })).toEqual({
    kind: 'error',
    code: 'rejected',
  });
});

it('answers unavailable when the daemon composed no shut down control', async () => {
  const f = await fixture(undefined, false);
  expect(await f.client.hostShutdown({ action: 'review' })).toEqual({
    kind: 'error',
    code: 'unavailable',
  });
});

it('rejects shut down commands that do not match the private schema', async () => {
  const f = await fixture();
  const socket = connect(ipcPath(f.home, 'host'));
  cleanups.push(() => {
    socket.destroy();
  });
  expect((await exchange(socket, { t: 'open' })).t).toBe('authority');
  expect(
    await exchange(socket, {
      t: 'host-shutdown',
      request_id: randomUUID(),
      command: { action: 'stop-sessions', keep_working: true },
    }),
  ).toEqual({ t: 'error', code: 'invalid_control' });
  expect(f.control.execute).not.toHaveBeenCalled();
});

import { connect, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { SupervisorRuntime } from '@puddle/shared';
import { ipcPath, ipcProof, listenPrivate } from '@puddle/shared/node';
import { supervisorRequest } from '@puddle/shared/node/platform';
import type { OwnerOutcome } from '../../../src/supervision/windows/owners.js';
import {
  WindowsSupervisor,
  type OwnerControl,
} from '../../../src/supervision/windows/supervisor.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';

/**
 * The Windows supervisor's core (stage 2 plan, S2-8) with stand-in owners,
 * job check and clock. Its pipe is a Unix socket on POSIX (ipcPath), so this
 * runs on every OS.
 */
const id = '11111111-2222-4333-8444-555555555555';
const servers: Server[] = [];
const supervisors: WindowsSupervisor[] = [];
// The supervisor and connector pipes are sockets in /tmp on POSIX.
const dirs = temporaryDirs({ ipcScopes: ['supervisor', 'remote'] });
afterEach(async () => {
  try {
    for (const supervisor of supervisors.splice(0)) await supervisor.shutdown('test over');
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    dirs.removeAll();
  }
});

function owners(overrides: Partial<OwnerControl> = {}) {
  const calls: string[] = [];
  const runtime: SupervisorRuntime = {
    runtime_id: id,
    pid: 77,
    created_at_ms: 5,
    state: 'running',
  };
  const control: OwnerControl = {
    adopt: async () => void calls.push('adopt'),
    start: async (runtimeId): Promise<OwnerOutcome> => {
      calls.push(`start ${runtimeId}`);
      return { outcome: 'accepted', runtime };
    },
    stop: async (runtimeId): Promise<OwnerOutcome> => {
      calls.push(`stop ${runtimeId}`);
      return { outcome: 'accepted', runtime: { ...runtime, state: 'exited', exit_code: 0 } };
    },
    list: () => [runtime],
    close: async () => void calls.push('close'),
    ...overrides,
  };
  return { control, calls };
}

function supervisor(
  home: string,
  options: { contained?: boolean; control?: OwnerControl; pid?: number } = {},
) {
  const log: string[] = [];
  const made = new WindowsSupervisor({
    pid: options.pid ?? 1234,
    log: (line) => log.push(line),
    listen: (onConnection) => listenPrivate(ipcPath(home, 'supervisor'), onConnection),
    holder: async () => (await supervisorRequest(home, 'status')).kind,
    contained: async () => options.contained ?? false,
    created: async () => 1_700_000_000_000,
    proof: (challenge) => ipcProof(home, 'supervisor', challenge),
    owners: options.control ?? owners().control,
  });
  return { made, log };
}

/** Starts one and waits for its pipe to answer. */
async function running(home: string, options: Parameters<typeof supervisor>[1] = {}) {
  const started = supervisor(home, options);
  supervisors.push(started.made);
  const done = started.made.run();
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await supervisorRequest(home, 'status')).kind === 'proven') break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return { ...started, done };
}

/** Sends one raw line and reads the answer line. */
function raw(home: string, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(ipcPath(home, 'supervisor'));
    let data = '';
    socket.on('data', (chunk) => (data += chunk.toString()));
    socket.on('end', () => resolve(data));
    socket.on('close', () => resolve(data));
    socket.on('error', reject);
    socket.on('connect', () => socket.write(line + '\n'));
  });
}

const freshHome = () => dirs.make('puddle-supervisor-');

describe('the Windows supervisor core', () => {
  it('answers status with its proof, and re-adopts before taking requests', async () => {
    const home = freshHome();
    const { control, calls } = owners();
    await running(home, { control });
    const answer = await supervisorRequest(home, 'status');
    expect(answer).toMatchObject({
      kind: 'proven',
      reply: { t: 'supervisor', v: 1, pid: 1234, contained: false, stopping: false },
    });
    expect(calls[0]).toBe('adopt');
    expect(await supervisorRequest(home, 'runtimes')).toMatchObject({
      reply: { runtimes: [{ runtime_id: id, state: 'running' }] },
    });
  });

  it('exits 0 beside a proven holder and 1 beside a foreign one', async () => {
    const home = freshHome();
    await running(home);
    const second = supervisor(home, { pid: 99 });
    expect(await second.made.run()).toBe(0);
    expect(second.log.join('\n')).toMatch(/already runs/);

    const squatted = freshHome();
    const server = await listenPrivate(ipcPath(squatted, 'supervisor'), (socket) => {
      socket.on('error', () => {});
      socket.once('data', () =>
        socket.end(JSON.stringify({ t: 'supervisor', proof: '0'.repeat(64) }) + '\n'),
      );
    });
    servers.push(server);
    const third = supervisor(squatted);
    expect(await third.made.run()).toBe(1);
    expect(third.log.join('\n')).toMatch(/cannot prove/);
  });

  it('answers another contract version or an unknown verb `unsupported`, a bad known one `invalid_request`', async () => {
    const home = freshHome();
    await running(home);
    const challenge = 'c'.repeat(64);
    const proof = ipcProof(home, 'supervisor', challenge);
    expect(JSON.parse(await raw(home, JSON.stringify({ v: 2, t: 'status', challenge })))).toEqual({
      t: 'error',
      proof,
      code: 'unsupported',
    });
    expect(
      JSON.parse(await raw(home, JSON.stringify({ v: 1, t: 'restart_connector', challenge }))),
    ).toEqual({ t: 'error', proof, code: 'unsupported' });
    expect(
      JSON.parse(await raw(home, JSON.stringify({ v: 1, t: 'start-runtime', challenge }))),
    ).toEqual({ t: 'error', proof, code: 'invalid_request' });
    // No challenge: nothing to prove, so no answer at all.
    expect(await raw(home, JSON.stringify({ v: 1, t: 'status' }))).toBe('');
  });

  it('refuses start-runtime while contained, and still stops', async () => {
    const home = freshHome();
    const { control, calls } = owners();
    await running(home, { contained: true, control });
    const started = await supervisorRequest(home, 'start-runtime', { runtimeId: id });
    expect(started).toMatchObject({
      kind: 'proven',
      reply: { contained: true, outcome: 'refused', message: expect.stringMatching(/contained/) },
    });
    expect(calls).not.toContain(`start ${id}`);
    expect(await supervisorRequest(home, 'stop-runtime', { runtimeId: id })).toMatchObject({
      reply: { outcome: 'accepted' },
    });
    expect(calls).toContain(`stop ${id}`);
  });

  it('settles its job before it listens, asks its creation time or adopts', async () => {
    // A process that has started an ordinary child can itself read as in a
    // job afterwards (docs/engineering/host/windows-native.md, decision 8), so the job it inherited
    // is read before anything here may start one: the pipe (ipcPath may run
    // PowerShell), the helper behind `created` and re-adoption.
    const home = freshHome();
    const order: string[] = [];
    let settle!: (contained: boolean) => void;
    const { control } = owners({ adopt: async () => void order.push('adopt') });
    const made = new WindowsSupervisor({
      pid: 1234,
      log: () => {},
      listen: (onConnection) => {
        order.push('listen');
        return listenPrivate(ipcPath(home, 'supervisor'), onConnection);
      },
      holder: async () => (await supervisorRequest(home, 'status')).kind,
      contained: () => {
        order.push('contained');
        return new Promise<boolean>((resolve) => (settle = resolve));
      },
      created: async () => {
        order.push('created');
        return 1_700_000_000_000;
      },
      proof: (challenge) => ipcProof(home, 'supervisor', challenge),
      owners: control,
    });
    supervisors.push(made);
    void made.run();
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(['contained']);
    settle(false);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await supervisorRequest(home, 'status')).kind === 'proven') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(order).toEqual(['contained', 'listen', 'created', 'adopt']);
    expect(await supervisorRequest(home, 'status')).toMatchObject({
      reply: { contained: false },
    });
  });

  it('relays starts and stops with their runtime', async () => {
    const home = freshHome();
    const { control, calls } = owners();
    await running(home, { control });
    expect(await supervisorRequest(home, 'start-runtime', { runtimeId: id })).toMatchObject({
      reply: { outcome: 'accepted', runtimes: [{ runtime_id: id, pid: 77 }] },
    });
    expect(await supervisorRequest(home, 'stop-runtime', { runtimeId: id })).toMatchObject({
      reply: { outcome: 'accepted', runtimes: [{ state: 'exited', exit_code: 0 }] },
    });
    expect(calls).toEqual(['adopt', `start ${id}`, `stop ${id}`]);
  });

  it('shuts down on request, closing its pipe and leaving owners to run on', async () => {
    const home = freshHome();
    const { control, calls } = owners();
    const { done } = await running(home, { control });
    const answer = await supervisorRequest(home, 'shutdown');
    expect(answer).toMatchObject({ kind: 'proven', reply: { stopping: true } });
    expect(await done).toBe(0);
    expect(calls).toContain('close');
    expect(calls.some((call) => call.startsWith('stop'))).toBe(false);
    expect(await supervisorRequest(home, 'status')).toMatchObject({
      kind: expect.stringMatching(/absent|unavailable/),
    });
  });

  it('refuses a start that arrives once a shutdown was taken', async () => {
    const home = freshHome();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { control, calls } = owners({
      // A stop in flight keeps the shutdown waiting on the owners.
      close: async () => {
        await held;
      },
    });
    const { made } = await running(home, { control });
    const closing = made.shutdown('test');
    const late = await supervisorRequest(home, 'start-runtime', { runtimeId: id });
    expect(late.kind === 'proven' ? late.reply : late).toMatchObject(
      late.kind === 'proven' ? { outcome: 'refused' } : { kind: expect.any(String) },
    );
    expect(calls).not.toContain(`start ${id}`);
    release();
    await closing;
  });
});

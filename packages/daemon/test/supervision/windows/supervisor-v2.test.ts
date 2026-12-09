import { afterEach, describe, expect, it } from 'vitest';
import type { SupervisorService } from '@puddle/shared';
import { ipcPath, ipcProof, listenPrivate } from '@puddle/shared/node';
import { supervisorRequest, supervisorServiceRequest } from '@puddle/shared/node/platform';
import type { ServiceOutcome } from '../../../src/supervision/windows/service.js';
import {
  WindowsSupervisor,
  type OwnerControl,
  type SupervisorServices,
} from '../../../src/supervision/windows/supervisor.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';

/**
 * Private supervisor contract version 2 (stage 4 plan, S4-7) on the
 * supervisor's core, with stand-in owners and services: version 1 clients
 * are still served in the version 1 shape, version 2 answers carry the
 * daemon and the connector, the new verbs reach their service, the
 * supervisor starts its daemon (and a supervised connector) when it starts,
 * and its shutdown stops both while owners run on. Its pipe is a Unix
 * socket on POSIX (ipcPath), so this runs on every OS.
 */
const supervisors: WindowsSupervisor[] = [];
// The supervisor and connector pipes are sockets in /tmp on POSIX.
const dirs = temporaryDirs({ ipcScopes: ['supervisor', 'remote'] });
afterEach(async () => {
  try {
    for (const supervisor of supervisors.splice(0)) await supervisor.shutdown('test over');
  } finally {
    dirs.removeAll();
  }
});

const freshHome = () => dirs.make('puddle-supervisor-v2-');

function owners(calls: string[]): OwnerControl {
  return {
    adopt: async () => void calls.push('adopt'),
    start: async () => ({ outcome: 'accepted' }),
    stop: async () => ({ outcome: 'accepted' }),
    list: () => [],
    close: async () => void calls.push('owners close'),
  };
}

function standInService(name: string, calls: string[]) {
  let view: SupervisorService = {
    state: 'stopped',
    pid: null,
    created_at_ms: null,
    restarts: 0,
    given_up: false,
  };
  return {
    view: () => view,
    start: async (): Promise<ServiceOutcome> => {
      calls.push(`start ${name}`);
      if (view.state === 'running') return { outcome: 'already' };
      view = { ...view, state: 'running', pid: name === 'daemon' ? 41 : 42, created_at_ms: 9 };
      return { outcome: 'accepted' };
    },
    stop: async (): Promise<ServiceOutcome> => {
      calls.push(`stop ${name}`);
      if (view.state !== 'running') return { outcome: 'already' };
      view = { ...view, state: 'stopped', pid: null, created_at_ms: null };
      return { outcome: 'accepted' };
    },
    close: async () => {
      calls.push(`close ${name}`);
      view = { ...view, state: 'stopped', pid: null, created_at_ms: null };
    },
  };
}

async function running(home: string, options: { connectorWanted?: boolean } = {}) {
  const calls: string[] = [];
  const services: SupervisorServices = {
    daemon: standInService('daemon', calls),
    connector: standInService('connector', calls),
    connectorWanted: () => options.connectorWanted ?? false,
  };
  const made = new WindowsSupervisor({
    pid: 1234,
    log: () => {},
    listen: (onConnection) => listenPrivate(ipcPath(home, 'supervisor'), onConnection),
    holder: async () => (await supervisorRequest(home, 'status')).kind,
    contained: async () => false,
    created: async () => 1_700_000_000_000,
    proof: (challenge) => ipcProof(home, 'supervisor', challenge),
    owners: owners(calls),
    services,
  });
  supervisors.push(made);
  const done = made.run();
  for (let attempt = 0; attempt < 100; attempt++) {
    const answer = await supervisorServiceRequest(home, 'daemon');
    if (answer.kind === 'proven' && answer.reply.t === 'supervisor' && answer.reply.daemon.pid)
      break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return { made, calls, done };
}

describe('the Windows supervisor, contract version 2', () => {
  it('starts its daemon when it starts, and the connector only while supervised', async () => {
    const home = freshHome();
    const { calls } = await running(home);
    expect(calls).toEqual(['adopt', 'start daemon']);
    const answer = await supervisorServiceRequest(home, 'status');
    expect(answer).toMatchObject({
      kind: 'proven',
      reply: {
        t: 'supervisor',
        v: 2,
        pid: 1234,
        daemon: { state: 'running', pid: 41 },
        connector: { state: 'stopped', pid: null },
      },
    });

    const supervised = freshHome();
    const other = await running(supervised, { connectorWanted: true });
    expect(other.calls).toEqual(['adopt', 'start daemon', 'start connector']);
  });

  it('still answers version 1 in the version 1 shape', async () => {
    const home = freshHome();
    await running(home);
    const answer = await supervisorRequest(home, 'status');
    expect(answer.kind).toBe('proven');
    if (answer.kind !== 'proven') return;
    expect(answer.reply).toMatchObject({ t: 'supervisor', v: 1, pid: 1234 });
    expect(answer.reply).not.toHaveProperty('daemon');
    expect(answer.reply).not.toHaveProperty('connector');
    // A daemon verb asked in version 1 is unknown there.
    const asked = await supervisorRequest(home, 'start-daemon' as 'status');
    expect(asked).toMatchObject({ kind: 'proven', reply: { t: 'error', code: 'unsupported' } });
  });

  it('routes the daemon and connector verbs to their service', async () => {
    const home = freshHome();
    const { calls } = await running(home);
    expect(await supervisorServiceRequest(home, 'start-daemon')).toMatchObject({
      reply: { outcome: 'already', daemon: { state: 'running' } },
    });
    expect(await supervisorServiceRequest(home, 'stop-daemon')).toMatchObject({
      reply: { outcome: 'accepted', daemon: { state: 'stopped', pid: null } },
    });
    expect(await supervisorServiceRequest(home, 'start-connector')).toMatchObject({
      reply: { outcome: 'accepted', connector: { state: 'running', pid: 42 } },
    });
    expect(await supervisorServiceRequest(home, 'stop-connector')).toMatchObject({
      reply: { outcome: 'accepted', connector: { state: 'stopped' } },
    });
    expect(calls.slice(2)).toEqual([
      'start daemon',
      'stop daemon',
      'start connector',
      'stop connector',
    ]);
  });

  it('serves the version 1 runtime verbs in version 2 too', async () => {
    const home = freshHome();
    await running(home);
    expect(await supervisorServiceRequest(home, 'runtimes')).toMatchObject({
      kind: 'proven',
      reply: { v: 2, runtimes: [], daemon: { state: 'running' } },
    });
  });

  it('stops the daemon and the connector on shutdown, leaving owners to run on', async () => {
    const home = freshHome();
    const { calls, done } = await running(home, { connectorWanted: true });
    expect(await supervisorServiceRequest(home, 'shutdown')).toMatchObject({
      reply: { stopping: true },
    });
    expect(await done).toBe(0);
    expect(calls).toEqual(
      expect.arrayContaining(['close connector', 'close daemon', 'owners close']),
    );
    expect(calls.indexOf('owners close')).toBeGreaterThan(calls.indexOf('close daemon'));
    // Owners are never stopped by the supervisor's own exit.
    expect(calls.filter((call) => call.startsWith('stop'))).toEqual([]);
  });

  it('refuses to start a service once a shutdown was taken', async () => {
    const home = freshHome();
    const { made } = await running(home);
    const closing = made.shutdown('test');
    const late = await supervisorServiceRequest(home, 'start-daemon');
    if (late.kind === 'proven' && late.reply.t === 'supervisor')
      expect(late.reply).toMatchObject({ outcome: 'refused', stopping: true });
    await closing;
  });
});

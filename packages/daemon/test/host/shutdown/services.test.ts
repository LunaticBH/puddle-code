import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { hostShutdownServicesResultSchema } from '@puddle/shared';
import {
  inspectShutdownServices,
  stopShutdownServices,
} from '../../../src/host/shutdown/services.js';
import { restoreShutdownConnector } from '../../../src/host/shutdown/restore.js';
import { acquireHostClaim } from '../../../src/security/claims.js';
import { acquireInstallationLock } from '../../../src/host/installation/lock.js';
import { HostUpdateOperations } from '../../../src/updates/operations/store.js';
import { acceptedCheckpointUpdate, checkpointWorker } from '../../helpers/update-checkpoint.js';
import { shutdownServicesFixture } from '../../helpers/shutdown-services.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture(kind: 'systemd' | 'launchd' = 'systemd') {
  const f = shutdownServicesFixture(kind);
  cleanup.push(() => f.close());
  const stop = (attempt = randomUUID()) =>
    stopShutdownServices(f.home, f.root, attempt, f.options).then((result) => ({
      attempt,
      result: hostShutdownServicesResultSchema.parse(result),
    }));
  const inspect = (attempt = randomUUID()) =>
    inspectShutdownServices(f.home, f.root, attempt, f.options).then((result) =>
      hostShutdownServicesResultSchema.parse(result),
    );
  return { ...f, stop, inspect };
}

it.each(['systemd', 'launchd'] as const)(
  'stops the %s connector, then the daemon, once each, journalled before each stop and proven afterwards',
  async (kind) => {
    const f = fixture(kind);
    const definitions = [readFileSync(f.definitions.daemon), readFileSync(f.definitions.connector)];
    const attempt = randomUUID();
    expect(await f.inspect(attempt)).toMatchObject({
      refusal: null,
      supervisor: kind,
      journal: 'absent',
      connector: 'running',
      daemon: 'running',
    });
    expect(f.mutations()).toEqual([]);
    f.state.onStop = (component) => {
      // The journal records the stop as started before the one supervisor command.
      const actions = f.journal(attempt).actions;
      expect(actions.find(({ action }) => action === `stop-${component}`)?.state).toBe('started');
    };
    const { result } = await f.stop(attempt);
    expect(result).toEqual({
      attempt_id: attempt,
      refusal: null,
      supervisor: kind,
      journal: 'present',
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'finished' },
        { name: 'restore-connector', state: 'planned' },
      ],
      connector: 'stopped',
      daemon: 'stopped',
    });
    expect(f.stops()).toEqual(['connector', 'daemon']);
    // Nothing is disabled, restarted or rewritten: the services stay installed and enabled.
    expect(f.mutations()).toHaveLength(2);
    expect([readFileSync(f.definitions.daemon), readFileSync(f.definitions.connector)]).toEqual(
      definitions,
    );
    const file = join(f.home, 'shutdown/attempts', `${attempt}.json`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(f.home, 'shutdown')).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(f.home, 'shutdown/latest.json'), 'utf8'))).toEqual({
      format: 1,
      attempt_id: attempt,
      recent: [attempt],
    });
    expect(statSync(join(f.home, 'shutdown/latest.json')).mode & 0o777).toBe(0o600);
    expect(f.journal(attempt).boot_id).toBe(f.boot.current);
    // Exclusion is released afterwards.
    acquireInstallationLock(f.home).release();
    acquireHostClaim(f.home, 'host-update-coordinator').release();
    // The private output never carries definitions, paths or PIDs.
    const output = JSON.stringify(result);
    for (const secret of ['private fixture value', f.home, String(f.state.pid.daemon)])
      expect(output).not.toContain(secret);
  },
);

it('omits the connector actions when no connector is installed', async () => {
  const f = fixture();
  f.state.running.connector = false;
  rmSync(f.definitions.connector);
  const { result } = await f.stop();
  expect(result.actions).toEqual([{ name: 'stop-daemon', state: 'finished' }]);
  expect(result.connector).toBe('absent');
  expect(f.stops()).toEqual(['daemon']);
});

it('leaves an installed connector that is already stopped alone and plans no restore', async () => {
  const f = fixture('launchd');
  f.state.running.connector = false;
  const { result } = await f.stop();
  expect(result.actions).toEqual([{ name: 'stop-daemon', state: 'finished' }]);
  expect(result.connector).toBe('stopped');
  expect(f.stops()).toEqual(['daemon']);
});

it.each([
  ['dispatched-update', 'update_in_progress'],
  ['live-worker', 'update_in_progress'],
  ['execution-claim', 'update_in_progress'],
  ['coordinator-claim', 'busy'],
  ['installer', 'busy'],
  ['removal', 'removal_in_progress'],
  ['purge', 'removal_in_progress'],
  ['nohup-without-pid', 'service_unknown'],
  ['none', 'unsupported_supervision'],
  ['no-manager', 'unsupported_supervision'],
  ['no-daemon-record', 'service_unknown'],
  ['unknown-connector', 'service_unknown'],
] as const)(
  'refuses %s with %s before anything is stopped or written',
  async (failure, refusal) => {
    const f = fixture();
    if (failure === 'dispatched-update') acceptedCheckpointUpdate(f.home);
    else if (failure === 'live-worker') {
      const accepted = acceptedCheckpointUpdate(f.home);
      checkpointWorker(f.home, accepted, {
        pid: process.pid,
        controller: { id: randomUUID(), epoch: 5 },
      });
      const worker = accepted.store.claimExecution(
        accepted.operation,
        accepted.operation.dispatch_id!,
        accepted.operation.preflight!,
      );
      worker.verifying();
      worker.complete('a'.repeat(64));
      worker.release();
    } else if (failure === 'execution-claim' || failure === 'coordinator-claim') {
      const claim = acquireHostClaim(
        f.home,
        failure === 'execution-claim' ? 'host-update-execution' : 'host-update-coordinator',
      );
      cleanup.push(() => claim.release());
    } else if (failure === 'installer') {
      const lock = acquireInstallationLock(f.home);
      cleanup.push(() => lock.release());
    } else if (failure === 'removal' || failure === 'purge') {
      mkdirSync(join(f.home, 'installation/removal'), { recursive: true, mode: 0o700 });
      writeFileSync(
        join(
          f.home,
          'installation/removal',
          failure === 'removal' ? 'services.json' : 'purge.json',
        ),
        '{',
        { mode: 0o600 },
      );
    } else if (failure === 'nohup-without-pid') writeFileSync(join(f.home, 'supervisor'), 'nohup');
    else if (failure === 'none') writeFileSync(join(f.home, 'supervisor'), 'none');
    else if (failure === 'no-manager') f.options.platform = 'freebsd';
    else if (failure === 'no-daemon-record') rmSync(join(f.home, 'runtime.json'));
    else {
      // An installed connector that does not answer and is not positively stopped.
      f.options.connectorManager = async () => null;
    }
    const attempt = randomUUID();
    expect((await f.inspect(attempt)).refusal).toBe(refusal);
    const { result } = await f.stop(attempt);
    expect(result).toMatchObject({ refusal, journal: 'absent', actions: [] });
    expect(f.mutations()).toEqual([]);
    expect(f.journalExists(attempt)).toBe(false);
    expect(() => readFileSync(join(f.home, 'shutdown/latest.json'))).toThrow();
  },
);

it('accepts a staged update that was never dispatched and leaves it as it was', async () => {
  const f = fixture();
  const store = new HostUpdateOperations(f.home);
  const pending = store.begin([{ component: 'daemon', version: '0.4.1' }]).operation;
  expect((await f.inspect()).refusal).toBeNull();
  const { result } = await f.stop();
  expect(result.refusal).toBeNull();
  expect(result.daemon).toBe('stopped');
  expect(store.read()).toEqual(pending);
});

it('refuses an attempt whose journal exists and observes it without another stop', async () => {
  const f = fixture();
  const { attempt } = await f.stop();
  const commands = f.mutations().length;
  const observed = await f.inspect(attempt);
  expect(observed).toMatchObject({
    refusal: 'attempt_exists',
    journal: 'present',
    connector: 'stopped',
    daemon: 'stopped',
  });
  expect(observed.actions.map(({ state }) => state)).toEqual(['finished', 'finished', 'planned']);
  const again = await f.stop(attempt);
  expect(again.result).toMatchObject({ refusal: 'attempt_exists', journal: 'present' });
  expect(f.mutations()).toHaveLength(commands);
});

it('succeeds a second time after a relaunch, with its own journal', async () => {
  const f = fixture();
  const first = await f.stop();
  f.relaunch();
  f.state.running.connector = true;
  const second = await f.stop();
  expect(second.result).toMatchObject({ refusal: null, connector: 'stopped', daemon: 'stopped' });
  expect(f.stops()).toEqual(['connector', 'daemon', 'connector', 'daemon']);
  expect(f.journalExists(first.attempt)).toBe(true);
  expect(JSON.parse(readFileSync(join(f.home, 'shutdown/latest.json'), 'utf8')).attempt_id).toBe(
    second.attempt,
  );
});

it('keeps only the eight newest attempt journals', async () => {
  const f = fixture();
  const attempts: string[] = [];
  for (let index = 0; index < 11; index++) {
    if (index > 0) {
      f.relaunch();
      f.state.running.connector = true;
    }
    attempts.push((await f.stop()).attempt);
  }
  const kept = attempts.filter((attempt) => f.journalExists(attempt));
  expect(kept).toEqual(attempts.slice(-8));
});

it.each(['connector', 'daemon'] as const)(
  'observes a lost %s stop reply without sending the stop again',
  async (component) => {
    const f = fixture();
    f.state.lost.add(component);
    const { result } = await f.stop();
    expect(result).toMatchObject({ refusal: null, connector: 'stopped', daemon: 'stopped' });
    expect(f.stops()).toEqual(['connector', 'daemon']);
  },
);

it('reports a daemon that keeps its controller claim as unconfirmed and never stops it twice', async () => {
  const f = fixture();
  f.state.keepsController = true;
  const { attempt, result } = await f.stop();
  expect(result).toMatchObject({ refusal: null, connector: 'stopped', daemon: 'unconfirmed' });
  expect(result.actions.map(({ state }) => state)).toEqual(['finished', 'started', 'planned']);
  expect(f.stops()).toEqual(['connector', 'daemon']);
  // The injected clock reached the 15 s deadline; no real time passed.
  expect(f.options.now!()).toBeGreaterThanOrEqual(15_000);
  const observed = await f.inspect(attempt);
  expect(observed).toMatchObject({ refusal: 'attempt_exists', daemon: 'unconfirmed' });
  expect(f.stops()).toEqual(['connector', 'daemon']);
});

it('leaves the daemon running when the connector stop is not confirmed', async () => {
  const f = fixture('launchd');
  f.state.stuck.add('connector');
  const { result } = await f.stop();
  expect(result).toMatchObject({ connector: 'unconfirmed', daemon: 'running' });
  expect(result.actions.map(({ state }) => state)).toEqual(['started', 'planned', 'planned']);
  expect(f.stops()).toEqual(['connector']);
});

it('sends nothing when the definition changed after review or the helper was interrupted', async () => {
  const f = fixture();
  let reads = 0;
  f.state.onCat = (component) => {
    // The first read is the review. The connector's unit changes before its stop.
    if (component === 'connector' && ++reads === 1) f.state.changed.add('connector');
  };
  const changed = await f.stop();
  expect(changed.result).toMatchObject({ connector: 'running', daemon: 'running' });
  // The refused stop is recorded as never sent, so a lost reply never reads as a sent stop.
  expect(changed.result.actions.map(({ state }) => state)).toEqual([
    'skipped',
    'planned',
    'planned',
  ]);
  expect(f.stops()).toEqual([]);
  expect(await f.inspect(changed.attempt)).toMatchObject({
    refusal: 'attempt_exists',
    connector: 'running',
    daemon: 'running',
  });
  expect(f.starts()).toEqual([]);
  f.state.changed.clear();
  let allowed = true;
  f.options.authorised = () => allowed;
  f.state.onStop = () => {
    throw new Error('A stop was sent after the interruption');
  };
  allowed = false;
  await expect(f.stop()).rejects.toThrow();
  expect(f.stops()).toEqual([]);
});

const connectorStarts = (f: ReturnType<typeof fixture>) =>
  f.starts().filter((component) => component === 'connector');

it('restores the connector at once when its stop is proven late and the daemon still runs', async () => {
  const f = fixture();
  f.state.stuck.add('connector');
  let late = 0;
  f.options.authorised = () => {
    // The connector stops just after its 15 s confirmation window ended.
    if (f.options.now!() >= 15_000 && ++late === 2) {
      f.state.stuck.delete('connector');
      f.state.running.connector = false;
    }
    return true;
  };
  const { attempt, result } = await f.stop();
  expect(result).toMatchObject({ connector: 'running', daemon: 'running' });
  expect(result.actions).toEqual([
    { name: 'stop-connector', state: 'finished' },
    { name: 'stop-daemon', state: 'skipped' },
    { name: 'restore-connector', state: 'finished' },
  ]);
  expect(f.stops()).toEqual(['connector']);
  expect(connectorStarts(f)).toEqual(['connector']);
  expect(f.state.running.connector).toBe(true);
  expect(await f.inspect(attempt)).toMatchObject({ connector: 'running', daemon: 'running' });
  expect(connectorStarts(f)).toEqual(['connector']);
});

it('restores the connector at once when the daemon stop is refused before dispatch', async () => {
  const f = fixture();
  f.state.onCat = (component) => {
    // The first read is the review. The daemon's unit changes before its stop.
    if (component === 'daemon') f.state.changed.add('daemon');
  };
  const { attempt, result } = await f.stop();
  expect(result).toMatchObject({ connector: 'running', daemon: 'running' });
  expect(result.actions.map(({ state }) => state)).toEqual(['finished', 'skipped', 'finished']);
  expect(f.stops()).toEqual(['connector']);
  expect(connectorStarts(f)).toEqual(['connector']);
  expect(await f.inspect(attempt)).toMatchObject({ connector: 'running', daemon: 'running' });
  // The next explicit start finds nothing left to restore.
  f.state.changed.clear();
  expect(await restoreShutdownConnector(f.home, { ...f.options, requireCurrent: () => {} })).toBe(
    'none',
  );
  expect(connectorStarts(f)).toEqual(['connector']);
});

it.each(['stuck', 'interrupted'] as const)(
  'carries an unrestored connector (%s) into the next attempt and starts it once',
  async (failure) => {
    const f = fixture();
    const manager = f.options.connectorManager!;
    let allowed = true;
    if (failure === 'stuck') f.state.stuck.add('connector');
    else {
      // Interrupted between the two stops: nothing may be sent after that.
      f.options.authorised = () => allowed;
      f.options.connectorManager = async (home) => {
        const response = await manager(home);
        if (!response) allowed = false;
        return response;
      };
    }
    const first = randomUUID();
    if (failure === 'stuck')
      expect((await f.stop(first)).result).toMatchObject({
        connector: 'unconfirmed',
        daemon: 'running',
      });
    else await expect(f.stop(first)).rejects.toThrow();
    expect(f.starts()).toEqual([]);
    // The connector stopped later. A new shut down carries the earlier restore.
    f.state.stuck.clear();
    f.state.running.connector = false;
    allowed = true;
    f.options.connectorManager = manager;
    const { attempt, result } = await f.stop();
    expect(result).toMatchObject({ refusal: null, connector: 'stopped', daemon: 'stopped' });
    expect(result.actions).toEqual([
      { name: 'stop-daemon', state: 'finished' },
      { name: 'restore-connector', state: 'planned' },
    ]);
    expect(f.stops()).toEqual(['connector', 'daemon']);
    f.relaunch();
    const restore = () =>
      restoreShutdownConnector(f.home, { ...f.options, requireCurrent: () => {} });
    expect(await restore()).toBe('restored');
    expect(f.journal(attempt).actions.at(-1)?.state).toBe('finished');
    expect(await restore()).toBe('none');
    expect(connectorStarts(f)).toEqual(['connector']);
  },
);

it('carries no restore across a kernel boot change', async () => {
  const f = fixture();
  f.state.stuck.add('connector');
  await f.stop();
  f.state.stuck.clear();
  f.state.running.connector = false;
  f.boot.current = randomUUID();
  const { result } = await f.stop();
  expect(result.actions).toEqual([{ name: 'stop-daemon', state: 'finished' }]);
  f.relaunch();
  expect(await restoreShutdownConnector(f.home, { ...f.options, requireCurrent: () => {} })).toBe(
    'none',
  );
  expect(f.starts()).toEqual([]);
});

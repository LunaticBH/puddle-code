import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { hostShutdownServicesResultSchema } from '@puddle/shared';
import {
  inspectShutdownServices,
  stopShutdownServices,
  withdrawShutdownExit,
} from '../../../src/host/shutdown/services.js';
import { acceptedCheckpointUpdate } from '../../helpers/update-checkpoint.js';
import { shutdownServicesFixture } from '../../helpers/shutdown-services.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/**
 * P4: a home whose installer chose nohup, with the daemon's pid in both records and its
 * controller claim held by the test. The scripted service manager answers nothing here:
 * every test asserts that no supervisor command is run, and no PID is ever signalled.
 */
function fixture(connector: 'running' | 'absent' = 'absent') {
  const f = shutdownServicesFixture('systemd');
  cleanup.push(() => f.close());
  writeFileSync(join(f.home, 'supervisor'), 'nohup', { mode: 0o600 });
  writeFileSync(join(f.home, 'puddled.pid'), `${f.state.pid.daemon}\n`, { mode: 0o600 });
  f.state.running.connector = connector === 'running';
  const parse = hostShutdownServicesResultSchema.parse;
  return {
    ...f,
    stop: (attempt: string) => stopShutdownServices(f.home, f.root, attempt, f.options).then(parse),
    inspect: (attempt: string) =>
      inspectShutdownServices(f.home, f.root, attempt, f.options).then(parse),
    withdraw: (attempt: string) =>
      withdrawShutdownExit(f.home, f.root, attempt, f.options).then(parse),
  };
}

it('records the exit before the engine sends it, then proves it by the released claim', async () => {
  const f = fixture();
  const attempt = randomUUID();
  expect(await f.inspect(attempt)).toEqual({
    attempt_id: attempt,
    refusal: null,
    supervisor: 'nohup',
    journal: 'absent',
    actions: [],
    connector: 'absent',
    daemon: 'running',
  });
  // First call: the intent is durable before the one send, which is the engine's.
  expect(await f.stop(attempt)).toEqual({
    attempt_id: attempt,
    refusal: null,
    supervisor: 'nohup',
    journal: 'present',
    actions: [{ name: 'stop-daemon', state: 'started' }],
    connector: 'absent',
    daemon: 'running',
  });
  expect(f.journal(attempt).actions).toEqual([{ action: 'stop-daemon', state: 'started' }]);
  expect(statSync(join(f.home, 'shutdown/attempts', `${attempt}.json`)).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(join(f.home, 'shutdown/latest.json'), 'utf8')).attempt_id).toBe(
    attempt,
  );
  // Before the daemon exits, observation says the stop is not confirmed.
  expect(await f.inspect(attempt)).toMatchObject({
    refusal: 'attempt_exists',
    daemon: 'unconfirmed',
  });
  f.exitDaemon();
  expect(await f.stop(attempt)).toEqual({
    attempt_id: attempt,
    refusal: null,
    supervisor: 'nohup',
    journal: 'present',
    actions: [{ name: 'stop-daemon', state: 'finished' }],
    connector: 'absent',
    daemon: 'stopped',
  });
  // A later call only observes.
  expect(await f.stop(attempt)).toMatchObject({
    refusal: 'attempt_exists',
    actions: [{ name: 'stop-daemon', state: 'finished' }],
    daemon: 'stopped',
  });
  expect(f.commands).toEqual([]);
  const output = JSON.stringify(await f.inspect(attempt));
  expect(output).not.toContain(f.home);
  expect(output).not.toContain(String(f.state.pid.daemon));
});

it('reports a daemon that keeps its claim as unconfirmed and never finishes the journal', async () => {
  const f = fixture();
  const attempt = randomUUID();
  await f.stop(attempt);
  expect(await f.stop(attempt)).toMatchObject({
    refusal: null,
    actions: [{ name: 'stop-daemon', state: 'started' }],
    daemon: 'unconfirmed',
  });
  expect(f.journal(attempt).actions).toEqual([{ action: 'stop-daemon', state: 'started' }]);
  expect(f.commands).toEqual([]);
});

it('records an exit the engine never sent as skipped, so observation says running', async () => {
  const f = fixture();
  const attempt = randomUUID();
  await f.stop(attempt);
  expect(await f.withdraw(attempt)).toMatchObject({
    refusal: 'attempt_exists',
    actions: [{ name: 'stop-daemon', state: 'skipped' }],
    daemon: 'running',
  });
  expect(f.journal(attempt).actions).toEqual([{ action: 'stop-daemon', state: 'skipped' }]);
  expect(await f.inspect(attempt)).toMatchObject({ daemon: 'running' });
  // Repeated, it only observes. A later stop never sends or proves anything for it.
  expect(await f.withdraw(attempt)).toMatchObject({
    actions: [{ name: 'stop-daemon', state: 'skipped' }],
  });
  expect(await f.stop(attempt)).toMatchObject({
    refusal: 'attempt_exists',
    actions: [{ name: 'stop-daemon', state: 'skipped' }],
    daemon: 'running',
  });
  expect(f.commands).toEqual([]);
});

it('never withdraws a proven exit, a service attempt or an attempt that was not recorded', async () => {
  const f = fixture();
  const attempt = randomUUID();
  await f.stop(attempt);
  f.exitDaemon();
  await f.stop(attempt);
  expect(await f.withdraw(attempt)).toMatchObject({
    actions: [{ name: 'stop-daemon', state: 'finished' }],
    daemon: 'stopped',
  });
  const unknown = randomUUID();
  expect(await f.withdraw(unknown)).toMatchObject({ journal: 'absent', daemon: 'unknown' });
  expect(f.journalExists(unknown)).toBe(false);
});

it('leaves a connector no manager supervises running, and plans no restore', async () => {
  const f = fixture('running');
  const attempt = randomUUID();
  expect(await f.inspect(attempt)).toMatchObject({ connector: 'running', daemon: 'running' });
  expect(await f.stop(attempt)).toMatchObject({
    actions: [{ name: 'stop-daemon', state: 'started' }],
    connector: 'running',
  });
  f.exitDaemon();
  expect(await f.stop(attempt)).toMatchObject({ connector: 'running', daemon: 'stopped' });
  expect(f.commands).toEqual([]);
});

it.each(['pid-mismatch', 'no-pid', 'not-running', 'update'] as const)(
  'refuses %s before anything is written',
  async (failure) => {
    const f = fixture();
    if (failure === 'pid-mismatch')
      writeFileSync(join(f.home, 'puddled.pid'), '7\n', { mode: 0o600 });
    else if (failure === 'no-pid') writeFileSync(join(f.home, 'puddled.pid'), 'x', { mode: 0o600 });
    else if (failure === 'not-running') f.exitDaemon();
    else acceptedCheckpointUpdate(f.home);
    const refusal = failure === 'update' ? 'update_in_progress' : 'service_unknown';
    const attempt = randomUUID();
    expect(await f.inspect(attempt)).toMatchObject({ refusal, journal: 'absent' });
    expect(await f.stop(attempt)).toMatchObject({ refusal, journal: 'absent', actions: [] });
    expect(f.journalExists(attempt)).toBe(false);
    expect(f.commands).toEqual([]);
  },
);

import { randomUUID } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { restoreShutdownConnector } from '../../../src/host/shutdown/restore.js';
import { stopShutdownServices } from '../../../src/host/shutdown/services.js';
import { shutdownServicesFixture } from '../../helpers/shutdown-services.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/** A completed shut down, then the daemon started again as `--start-daemon` does. */
async function stopped(kind: 'systemd' | 'launchd' = 'systemd') {
  const f = shutdownServicesFixture(kind);
  cleanup.push(() => f.close());
  const attempt = randomUUID();
  const { daemon } = await stopShutdownServices(f.home, f.root, attempt, f.options);
  f.relaunch();
  const restore = () =>
    restoreShutdownConnector(f.home, { ...f.options, requireCurrent: () => {} });
  const connectorStarts = () => f.starts().filter((component) => component === 'connector');
  const recorded = (action: string) =>
    f.journal(attempt).actions.find((item) => item.action === action)?.state;
  return { ...f, attempt, daemon, restore, connectorStarts, recorded };
}

it.each(['systemd', 'launchd'] as const)(
  'starts the %s connector the latest shut down stopped, once',
  async (kind) => {
    const f = await stopped(kind);
    expect(await f.restore()).toBe('restored');
    expect(f.connectorStarts()).toEqual(['connector']);
    expect(f.state.running.connector).toBe(true);
    expect(f.recorded('restore-connector')).toBe('finished');
    expect(await f.restore()).toBe('none');
    expect(f.connectorStarts()).toHaveLength(1);
    // Nothing else is started, enabled or reset.
    expect(f.starts()).toEqual(['connector']);
    expect(f.mutations()).toHaveLength(3);
  },
);

it.each([
  ['a kernel boot change', 'boot'],
  ['an unknown boot identity', 'unknown-boot'],
  ['a connector that already runs', 'running'],
  ['a changed connector definition', 'changed'],
] as const)('skips the restore after %s and never runs it later', async (_name, reason) => {
  const f = await stopped();
  if (reason === 'boot') f.boot.current = randomUUID();
  else if (reason === 'unknown-boot') f.boot.current = null;
  else if (reason === 'running') f.state.running.connector = true;
  else f.state.changed.add('connector');
  expect(await f.restore()).toBe('not_needed');
  expect(f.connectorStarts()).toEqual([]);
  expect(f.recorded('restore-connector')).toBe('skipped');
  f.boot.current = f.journal(f.attempt).boot_id;
  f.state.running.connector = false;
  f.state.changed.clear();
  expect(await f.restore()).toBe('none');
  expect(f.connectorStarts()).toEqual([]);
});

it('reports a lost start reply and never starts the connector again', async () => {
  const f = await stopped();
  f.state.startLost = true;
  await expect(f.restore()).rejects.toThrow();
  expect(f.recorded('restore-connector')).toBe('started');
  f.state.startLost = false;
  f.state.running.connector = false;
  expect(await f.restore()).toBe('none');
  expect(f.connectorStarts()).toEqual(['connector']);
});

it('restores after a daemon stop that was sent but not confirmed in time', async () => {
  const f = shutdownServicesFixture();
  cleanup.push(() => f.close());
  f.state.keepsController = true;
  const attempt = randomUUID();
  expect((await stopShutdownServices(f.home, f.root, attempt, f.options)).daemon).toBe(
    'unconfirmed',
  );
  // The daemon exited later. Startup proved its service stopped before starting it again,
  // so the restore needs no probe of the daemon.
  expect(await restoreShutdownConnector(f.home, { ...f.options, requireCurrent: () => {} })).toBe(
    'restored',
  );
  const states = f.journal(attempt).actions.map(({ state }) => state);
  expect(states).toEqual(['finished', 'finished', 'finished']);
});

it('does nothing without a recorded shut down or a stopped connector to restore', async () => {
  const f = shutdownServicesFixture();
  cleanup.push(() => f.close());
  const restore = () =>
    restoreShutdownConnector(f.home, { ...f.options, requireCurrent: () => {} });
  expect(await restore()).toBe('none');
  // Reading creates nothing.
  expect(existsSync(join(f.home, 'shutdown'))).toBe(false);
  f.state.running.connector = false;
  rmSync(f.definitions.connector);
  await stopShutdownServices(f.home, f.root, randomUUID(), f.options);
  f.relaunch();
  expect(await restore()).toBe('none');
  expect(f.starts()).toEqual([]);
});

it.each(['latest', 'journal', 'missing-journal'] as const)(
  'reads an unusable record (%s) as nothing to restore, never as a failed restore',
  async (broken) => {
    const f = await stopped();
    if (broken === 'latest') writeFileSync(join(f.home, 'shutdown/latest.json'), '{"format":');
    else if (broken === 'journal')
      writeFileSync(join(f.home, 'shutdown/attempts', `${f.attempt}.json`), '{"truncated');
    else rmSync(join(f.home, 'shutdown/attempts', `${f.attempt}.json`));
    expect(await f.restore()).toBe('none');
    expect(await f.restore()).toBe('none');
    expect(f.starts()).toEqual([]);
  },
);

it('refuses before any start when the host changed', async () => {
  const f = await stopped();
  await expect(
    restoreShutdownConnector(f.home, {
      ...f.options,
      requireCurrent: () => {
        throw new Error('A removal was recorded');
      },
    }),
  ).rejects.toThrow('removal');
  expect(f.connectorStarts()).toEqual([]);
  expect(f.recorded('restore-connector')).toBe('planned');
});

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostShutdownReply } from '@puddle/shared';
import { HostShutdown, type HostShutdownDependencies } from '../../../src/host/shutdown/attempt.js';
import { detachedDaemonExitPermitted } from '../../../src/host/shutdown/detached.js';
import { shutdownFixture } from '../../helpers/host-shutdown.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** One attempt with no owners, driven to the point where the engine asks the daemon to exit. */
function fixture(exit: HostShutdownDependencies['exit'] | undefined) {
  const f = shutdownFixture([]);
  const notices: string[] = [];
  const fences: Array<{ lifted: boolean }> = [];
  const shutdown = new HostShutdown({
    reviewer: f.reviewer,
    runtimes: f.runtimes,
    controls: { stop: f.stop, huddles: { stop: f.huddleStop } },
    session: () => null,
    spawned: () => [],
    killed: () => {},
    fence: () => {
      const fence = { lifted: false };
      fences.push(fence);
      return { drain: async () => {}, lift: () => void (fence.lifted = true) };
    },
    notify: {
      stopping: (id) => notices.push(`stopping ${id}`),
      cancelled: (id) => notices.push(`cancelled ${id}`),
    },
    ...(exit ? { exit } : {}),
  });
  const channel = {};
  const run = (command: Parameters<HostShutdown['execute']>[0], on: object = channel) =>
    shutdown.execute(command, () => true, on);
  const prepare = async (servicesStopping = true) => {
    const reviewed = await run({ action: 'review' });
    if (reviewed.kind !== 'review') throw new Error('no review');
    const attempt_id = randomUUID();
    const started = await run({
      action: 'stop-sessions',
      review_id: reviewed.review.review_id,
      fingerprint: reviewed.review.fingerprint,
      attempt_id,
      consented: [],
    });
    expect(started.kind).toBe('attempt');
    await vi.waitFor(async () => {
      const status = await run({ action: 'status', attempt_id });
      expect(status).toMatchObject({ attempt: { phase: 'sessions_stopped' } });
    });
    if (servicesStopping)
      expect(await run({ action: 'services-stopping', attempt_id })).toMatchObject({
        kind: 'attempt',
      });
    return attempt_id;
  };
  return { shutdown, notices, fences, channel, run, prepare };
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const rejected: HostShutdownReply = { kind: 'error', code: 'rejected' };

it('asks a detached daemon to exit once, after it replied, on the attempt channel', async () => {
  const request = vi.fn();
  const f = fixture({ permitted: async () => true, request });
  const attempt_id = await f.prepare();
  const reply = await f.run({ action: 'exit-daemon', attempt_id });
  expect(reply).toMatchObject({ kind: 'attempt', attempt: { attempt_id } });
  // The reply goes out before the graceful close begins.
  expect(request).not.toHaveBeenCalled();
  await turn();
  expect(request).toHaveBeenCalledOnce();
  // Never sent twice, and the engine can no longer withdraw it.
  expect(await f.run({ action: 'exit-daemon', attempt_id })).toEqual(rejected);
  expect(await f.run({ action: 'abandon', attempt_id })).toEqual(rejected);
  await turn();
  expect(request).toHaveBeenCalledOnce();
  // The channel closing is the success path: nothing is withdrawn.
  f.shutdown.release(f.channel);
  expect(f.notices).toEqual([`stopping ${attempt_id}`]);
});

it('refuses the exit before services-stopping, from another channel, or where it is not permitted', async () => {
  const request = vi.fn();
  let permitted = true;
  const f = fixture({ permitted: async () => permitted, request });
  const early = await f.prepare(false);
  expect(await f.run({ action: 'exit-daemon', attempt_id: early })).toEqual(rejected);
  expect(await f.run({ action: 'services-stopping', attempt_id: early })).toMatchObject({
    kind: 'attempt',
  });
  expect(await f.run({ action: 'exit-daemon', attempt_id: early }, {})).toEqual(rejected);
  expect(await f.run({ action: 'exit-daemon', attempt_id: randomUUID() })).toEqual(rejected);
  permitted = false;
  expect(await f.run({ action: 'exit-daemon', attempt_id: early })).toEqual(rejected);
  // A refused exit leaves the attempt to the engine, which still holds its fence.
  expect(f.fences[0]!.lifted).toBe(false);
  await turn();
  expect(request).not.toHaveBeenCalled();
});

it('refuses the exit when the daemon has no exit of its own, or the check fails', async () => {
  const none = fixture(undefined);
  const attempt = await none.prepare();
  expect(await none.run({ action: 'exit-daemon', attempt_id: attempt })).toEqual(rejected);
  const request = vi.fn();
  const failing = fixture({
    permitted: async () => {
      throw new Error('/private/path is unreadable');
    },
    request,
  });
  const other = await failing.prepare();
  expect(await failing.run({ action: 'exit-daemon', attempt_id: other })).toEqual(rejected);
  await turn();
  expect(request).not.toHaveBeenCalled();
});

it('refuses the exit after the channel was lost or the attempt abandoned', async () => {
  const request = vi.fn();
  const f = fixture({ permitted: async () => true, request });
  const attempt_id = await f.prepare();
  expect(await f.run({ action: 'abandon', attempt_id })).toMatchObject({ kind: 'attempt' });
  expect(await f.run({ action: 'exit-daemon', attempt_id })).toEqual(rejected);
  const g = fixture({ permitted: async () => true, request });
  const lost = await g.prepare();
  g.shutdown.release(g.channel);
  expect(await g.run({ action: 'exit-daemon', attempt_id: lost })).toEqual(rejected);
  await turn();
  expect(request).not.toHaveBeenCalled();
});

function home(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-shutdown-detached-'));
  homes.push(directory);
  for (const [name, contents] of Object.entries(files))
    writeFileSync(join(directory, name), contents, { mode: 0o600 });
  return directory;
}

it('permits the exit only for the nohup daemon whose pid both records name', async () => {
  const pid = 424_242;
  const runtime = JSON.stringify({ port: 7434, pid });
  const uid = process.getuid!();
  const permitted = (files: Record<string, string>) =>
    detachedDaemonExitPermitted(home(files), pid, uid);
  expect(
    await permitted({ supervisor: 'nohup\n', 'puddled.pid': `${pid}\n`, 'runtime.json': runtime }),
  ).toBe(true);
  for (const marker of ['systemd', 'launchd', 'none', 'unknown'])
    expect(
      await permitted({ supervisor: marker, 'puddled.pid': `${pid}\n`, 'runtime.json': runtime }),
    ).toBe(false);
  expect(
    await permitted({ supervisor: 'nohup', 'puddled.pid': '1\n', 'runtime.json': runtime }),
  ).toBe(false);
  expect(
    await permitted({
      supervisor: 'nohup',
      'puddled.pid': `${pid}\n`,
      'runtime.json': JSON.stringify({ port: 7434, pid: 1 }),
    }),
  ).toBe(false);
  expect(await permitted({ supervisor: 'nohup', 'runtime.json': runtime })).toBe(false);
  expect(await permitted({ supervisor: 'nohup', 'puddled.pid': `${pid}\n` })).toBe(false);
  expect(
    await permitted({ supervisor: 'nohup', 'puddled.pid': ` ${pid}x`, 'runtime.json': runtime }),
  ).toBe(false);
  expect(await permitted({ 'puddled.pid': `${pid}\n`, 'runtime.json': runtime })).toBe(false);
});

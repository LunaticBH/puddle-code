import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Transport } from '../../src/lib/transport/transport.js';

/**
 * Where a daemon upgrade goes on a Windows host (stage 4 plan, S4-12), on
 * every OS: the quiescent upgrade is chosen by host platform before any
 * inspection or coordinator call, never as a fallback after one; POSIX
 * hosts keep the coordinator and never fall back to bootstrap; and every
 * managed update entry point refuses a Windows host before contacting
 * anything.
 */

const mock = vi.hoisted(() => ({
  installed: vi.fn(),
  install: vi.fn(),
  inspect: vi.fn(),
  update: vi.fn(),
  start: vi.fn(),
  acquire: vi.fn(),
  open: vi.fn(),
  quiescent: vi.fn(),
}));
vi.mock('../../src/lib/installation/bootstrap.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/installation/bootstrap.js')>()),
  installedVersion: mock.installed,
  installDaemon: mock.install,
}));
vi.mock('../../src/lib/auth/control-channel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/auth/control-channel.js')>()),
  inspectHost: mock.inspect,
}));
vi.mock('../../src/lib/installation/host/start.js', () => ({
  startInstalledDaemonForInspection: mock.start,
}));
vi.mock('../../src/lib/auth/connection-authority.js', () => ({
  acquireAuthority: mock.acquire,
  acquireHostUpdateAuthority: mock.acquire,
}));
vi.mock('../../src/lib/transport/open.js', () => ({ openHostTransport: mock.open }));
vi.mock('../../src/lib/host/windows/ops.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/host/windows/ops.js')>();
  return {
    ...actual,
    windowsOps: (transport: Transport) =>
      transport.hostPlatform === 'win32' ? { quiescentUpgrade: mock.quiescent } : null,
  };
});

import { upgradeDaemon } from '../../src/lib/installation/upgrade.js';
import { upgradeHostComponent } from '../../src/lib/installation/host/upgrade.js';
import { runUpdates } from '../../src/cli/management/updates.js';
import { pinnedDaemonVersion } from '../../src/lib/version.js';

import { versionFixture } from '../../../shared/test/helpers/version.js';
afterEach(() => vi.resetAllMocks());

function transport(platform: NodeJS.Platform, kind: 'local' | 'ssh' = 'local'): Transport {
  const exec = vi.fn(async () => {
    throw new Error('no host command may run here');
  });
  return {
    kind,
    label: 'fixture-host',
    hostPlatform: platform,
    exec,
    readFile: async () => null,
    copyTo: async () => {
      throw new Error('nothing is delivered');
    },
    dispose() {},
  } as unknown as Transport;
}

describe('upgradeDaemon', () => {
  it('takes the quiescent upgrade on a Windows host before any inspection or coordinator call', async () => {
    mock.quiescent.mockResolvedValue({
      outcome: 'upgraded',
      from: '1.0.0',
      to: '2.0.0',
      generation: '2.0.0~x',
    });
    const logger = { info: vi.fn(), warn: vi.fn() };
    await expect(upgradeDaemon(transport('win32'), { version: '2.0.0', logger })).resolves.toEqual({
      from: '1.0.0',
      to: '2.0.0',
      liveSessions: 0,
    });
    expect(mock.quiescent).toHaveBeenCalledExactlyOnceWith({ version: '2.0.0', logger });
    for (const call of [mock.installed, mock.inspect, mock.update, mock.start, mock.install])
      expect(call).not.toHaveBeenCalled();
    expect(mock.acquire).not.toHaveBeenCalled();
  });

  it('asks for the pinned release when none is named, and lets a zip name its own', async () => {
    mock.quiescent.mockResolvedValue({ outcome: 'current', from: 'x', to: 'x', generation: 'x~y' });
    await upgradeDaemon(transport('win32'));
    expect(mock.quiescent).toHaveBeenLastCalledWith({ version: pinnedDaemonVersion() });
    await upgradeDaemon(transport('win32'), { tarball: 'C:\\z\\puddled-v3.0.0-win32-x64.zip' });
    expect(mock.quiescent).toHaveBeenLastCalledWith({
      tarball: 'C:\\z\\puddled-v3.0.0-win32-x64.zip',
    });
  });

  it('passes a refusal through without any other attempt', async () => {
    mock.quiescent.mockRejectedValue(new Error('live work'));
    await expect(upgradeDaemon(transport('win32'), { version: '2.0.0' })).rejects.toThrow(
      'live work',
    );
    expect(mock.quiescent).toHaveBeenCalledOnce();
    expect(mock.install).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it('keeps POSIX hosts on the coordinator, with no bootstrap after its failure', async () => {
    mock.installed.mockResolvedValue('0.4.0');
    mock.inspect.mockResolvedValue({
      t: 'inspection',
      port: 7434,
      liveSessions: 0,
      version: versionFixture({ version: '0.4.0' }),
    });
    // The coordinator's authority is lost: the shared transaction fails there.
    mock.acquire.mockRejectedValue(new Error('Reply lost'));
    for (const platform of ['linux', 'darwin'] as const) {
      await expect(upgradeDaemon(transport(platform, 'ssh'), { version: '0.4.1' })).rejects.toThrow(
        'Reply lost',
      );
    }
    expect(mock.quiescent).not.toHaveBeenCalled();
    expect(mock.install).not.toHaveBeenCalled();
    expect(mock.acquire).toHaveBeenCalledTimes(2);
  });
});

describe('managed host updates on a Windows host', () => {
  it.each([
    ['runtime', 'upgrading the runtime alone is not available on Windows hosts'],
    ['daemon', 'managed host updates are not available on Windows hosts'],
  ] as const)('refuse upgradeHostComponent(%s) before any authority', async (component, text) => {
    const error = await upgradeHostComponent(transport('win32'), component, {
      version: '2.0.0',
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ code: 'unsupported_platform' });
    expect((error as Error).message).toContain(text);
    expect(mock.acquire).not.toHaveBeenCalled();
    expect(mock.installed).not.toHaveBeenCalled();
  });

  it.each([
    { cancel: true, recover: false },
    { cancel: false, recover: true },
    { cancel: false, recover: false, continue: true },
  ])('refuse puddle updates actions %o before any host contact', async (flags) => {
    mock.open.mockResolvedValue(transport('win32'));
    const error = await runUpdates(
      { cmd: 'updates', operation: 'x', ...flags },
      { info: vi.fn(), warn: vi.fn() },
    ).catch((err: unknown) => err);
    expect(error).toMatchObject({ code: 'unsupported_platform' });
    expect(mock.acquire).not.toHaveBeenCalled();
  });

  it('report managed updates unavailable from puddle updates', async () => {
    mock.open.mockResolvedValue(transport('win32'));
    const logger = { info: vi.fn(), warn: vi.fn() };
    await expect(
      runUpdates({ cmd: 'updates', cancel: false, recover: false }, logger),
    ).resolves.toBe(0);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('managed host updates are not available on Windows hosts'),
    );
    expect(mock.acquire).not.toHaveBeenCalled();
  });
});

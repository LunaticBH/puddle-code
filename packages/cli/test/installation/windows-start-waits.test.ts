import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WINDOWS_DAEMON_READY_MS,
  WINDOWS_START_STALL_MS,
  WINDOWS_SUPERVISOR_WAIT_MS,
} from '@puddle/shared/node/platform';
import type { Transport } from '../../src/lib/transport/transport.js';

/**
 * How long the CLI waits for a Windows daemon it started (docs/engineering/host/windows-native.md,
 * decision 8): starting a programme there was seen to stall for up to
 * 16.2 s, and a supervisor listens only after its entry job reading, so the
 * waits must cover the supervisor's and the daemon's own bounds. POSIX hosts
 * keep their waits. Stand-ins only: this runs on every OS.
 */

const mock = vi.hoisted(() => ({
  inspected: vi.fn(),
  started: vi.fn(),
  windowsStart: vi.fn(),
}));
vi.mock('../../src/lib/auth/readiness.js', () => ({
  waitForInspectedDaemon: mock.inspected,
  waitForStartedDaemon: mock.started,
}));
vi.mock('../../src/lib/host/windows/ops.js', () => ({
  windowsOps: (transport: Transport) =>
    transport.hostPlatform === 'win32' ? { startSelectedDaemon: mock.windowsStart } : null,
}));

import {
  defaultStartWaitMs,
  startInstalledDaemon,
  startInstalledDaemonForInspection,
} from '../../src/lib/installation/host/start.js';
import { START_DAEMON_HELPER_MS } from '../../src/lib/installation/windows/install.js';

afterEach(() => vi.resetAllMocks());

function transport(platform: NodeJS.Platform): Transport {
  return {
    kind: 'local',
    label: 'this machine',
    hostPlatform: platform,
    exec: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
  } as unknown as Transport;
}

describe('waiting for a daemon the CLI started', () => {
  it('waits on Windows for the daemon behind a supervisor slowed by stalled starts', async () => {
    mock.inspected.mockResolvedValue({});
    mock.started.mockResolvedValue({});
    await startInstalledDaemonForInspection(transport('win32'));
    await startInstalledDaemon(transport('win32'));
    expect(mock.windowsStart).toHaveBeenCalledTimes(2);
    expect(mock.inspected).toHaveBeenCalledWith(expect.anything(), WINDOWS_DAEMON_READY_MS);
    expect(mock.started).toHaveBeenCalledWith(expect.anything(), WINDOWS_DAEMON_READY_MS);
    expect(defaultStartWaitMs(transport('win32'))).toBe(WINDOWS_DAEMON_READY_MS);
  });

  it('keeps the twenty second default on a POSIX host', async () => {
    mock.inspected.mockResolvedValue({});
    await startInstalledDaemonForInspection(transport('linux'));
    expect(mock.windowsStart).not.toHaveBeenCalled();
    expect(mock.inspected).toHaveBeenCalledWith(expect.anything(), 20_000);
    expect(defaultStartWaitMs(transport('linux'))).toBe(20_000);
  });

  it('keeps a wait the caller names on either host', async () => {
    mock.inspected.mockResolvedValue({});
    await startInstalledDaemonForInspection(transport('win32'), 500);
    await startInstalledDaemonForInspection(transport('linux'), 500);
    expect(mock.inspected).toHaveBeenNthCalledWith(1, expect.anything(), 500);
    expect(mock.inspected).toHaveBeenNthCalledWith(2, expect.anything(), 500);
  });

  it('lets the start helper outlast its own start, a Task Scheduler call and the supervisor wait', () => {
    // The helper's own start may stall, then one PowerShell call (60 s bound)
    // starts the task or the WMI process, then it waits for the supervisor.
    expect(START_DAEMON_HELPER_MS).toBeGreaterThanOrEqual(
      WINDOWS_START_STALL_MS + 60_000 + WINDOWS_SUPERVISOR_WAIT_MS,
    );
  });
});

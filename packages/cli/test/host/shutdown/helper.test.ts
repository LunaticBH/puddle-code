import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  PROTOCOL_VERSION,
  WINDOWS_SHUTDOWN_FEATURE,
  hostReleaseCapabilities,
} from '@puddle/shared';
import {
  selectedShutdownHelper,
  UnsupportedShutdownHelper,
} from '../../../src/lib/host/shutdown/helper.js';
import type { Transport } from '../../../src/lib/transport/transport.js';
import { servicesResult } from '../../helpers/frontend-shutdown.js';

function transport(application: { major: number; minor: number }, stdout: (cmd: string) => string) {
  const exec = vi.fn(async (command: string) =>
    command.includes('HOST_CAPABILITIES.json')
      ? {
          code: 0,
          stdout: JSON.stringify({ ...hostReleaseCapabilities('0.4.37'), application }),
          stderr: '',
        }
      : { code: 0, stdout: stdout(command), stderr: '' },
  );
  return { exec, transport: { kind: 'ssh', label: 'fixture-host', exec } as unknown as Transport };
}

it('never gives an older selected helper a flag it does not know', async () => {
  const f = transport({ major: 28, minor: 56 }, () => '');
  await expect(selectedShutdownHelper(f.transport).stop(randomUUID())).rejects.toBeInstanceOf(
    UnsupportedShutdownHelper,
  );
  expect(f.exec.mock.calls.map(([command]) => command).join()).not.toMatch(/shutdown|services/);
});

it('reads only a strict, bounded result for the same attempt', async () => {
  const attempt = randomUUID();
  const ok = transport(PROTOCOL_VERSION, () => JSON.stringify(servicesResult(attempt)));
  expect(await selectedShutdownHelper(ok.transport).stop(attempt)).toEqual(servicesResult(attempt));
  expect(ok.exec).toHaveBeenLastCalledWith(
    expect.stringMatching(new RegExp(`--stop-services --attempt ${attempt}$`)),
    // Above the helper's own bounded commands and proofs, so it is never cut short locally.
    { timeoutMs: 360_000 },
  );
  for (const stdout of [
    JSON.stringify(servicesResult(randomUUID())),
    JSON.stringify({ ...servicesResult(attempt), path: '/private' }),
    JSON.stringify(servicesResult(attempt)) + ' '.repeat(4096),
    'The host shut down could not be inspected or completed',
  ]) {
    const f = transport(PROTOCOL_VERSION, () => stdout);
    await expect(selectedShutdownHelper(f.transport).inspect(attempt)).rejects.toThrow();
  }
  const f = transport(PROTOCOL_VERSION, () => '');
  await expect(selectedShutdownHelper(f.transport).inspect('$(id)')).rejects.toThrow();
  expect(f.exec).not.toHaveBeenCalled();
});

/**
 * A local Windows host (P5b): the selected release's helper as argv through the home's
 * operations, never a POSIX command line. `answer` scripts its stdout by argv.
 */
function windowsHost(
  application: { major: number; minor: number } | null,
  answer: (args: readonly string[]) => string,
) {
  const posix = transport(PROTOCOL_VERSION, () => '');
  const runSelectedHelper = vi.fn(async (args: readonly string[], _timeoutMs: number) => ({
    code: 0,
    stdout: answer(args),
    stderr: '',
  }));
  const host = {
    supervisorMarker: vi.fn(async () => 'task' as const),
    readSelectedFile: vi.fn(async (name: string) =>
      application === null || name !== 'HOST_CAPABILITIES.json'
        ? null
        : JSON.stringify({ ...hostReleaseCapabilities('0.4.37'), application }),
    ),
    runSelectedHelper,
  };
  const local = { ...posix.transport, kind: 'local', hostPlatform: 'win32' } as Transport;
  return { exec: posix.exec, host, runSelectedHelper, local };
}

it('runs the Windows helper verbs as argv to the selected release, at its floor', async () => {
  const attempt = randomUUID();
  const result = servicesResult(attempt, {
    supervisor: 'windows_task',
    actions: [
      { name: 'stop-daemon', state: 'finished' },
      { name: 'stop-supervisor', state: 'finished' },
    ],
    connector: 'absent',
  });
  const f = windowsHost(WINDOWS_SHUTDOWN_FEATURE, () => JSON.stringify(result));
  const helper = selectedShutdownHelper(f.local, f.host);
  expect(await helper.inspect(attempt)).toEqual(result);
  expect(await helper.stop(attempt)).toEqual(result);
  expect(await helper.withdraw(attempt)).toEqual(result);
  // The same timeouts as on any other host, and no shell anywhere.
  expect(f.runSelectedHelper.mock.calls).toEqual([
    [['--inspect-shutdown', '--attempt', attempt], 30_000],
    [['--stop-services', '--attempt', attempt], 360_000],
    [['--withdraw-exit', '--attempt', attempt], 30_000],
  ]);
  expect(f.exec).not.toHaveBeenCalled();
  // The same strict, bounded reading of what it printed.
  for (const stdout of [
    JSON.stringify(servicesResult(randomUUID())),
    JSON.stringify({ ...result, path: 'C:\\private' }),
    JSON.stringify(result) + ' '.repeat(4096),
    'The host shut down could not be inspected or completed',
  ]) {
    const g = windowsHost(PROTOCOL_VERSION, () => stdout);
    await expect(selectedShutdownHelper(g.local, g.host).inspect(attempt)).rejects.toThrow();
  }
  const failed = windowsHost(PROTOCOL_VERSION, () => JSON.stringify(result));
  failed.runSelectedHelper.mockResolvedValue({ code: 1, stdout: '', stderr: 'C:\\private' });
  await expect(
    selectedShutdownHelper(failed.local, failed.host).stop(attempt),
  ).rejects.not.toBeInstanceOf(UnsupportedShutdownHelper);
  const id = windowsHost(PROTOCOL_VERSION, () => '');
  await expect(selectedShutdownHelper(id.local, id.host).inspect('$(id)')).rejects.toThrow();
  expect(id.runSelectedHelper).not.toHaveBeenCalled();
});

it('refuses a Windows release below its floor, or with no release, before running anything', async () => {
  for (const application of [{ major: 28, minor: 63 }, { major: 28, minor: 57 }, null]) {
    const f = windowsHost(application, () => JSON.stringify(servicesResult(randomUUID())));
    const helper = selectedShutdownHelper(f.local, f.host);
    for (const run of [helper.inspect, helper.stop, helper.withdraw])
      await expect(run(randomUUID())).rejects.toBeInstanceOf(UnsupportedShutdownHelper);
    expect(f.runSelectedHelper).not.toHaveBeenCalled();
    expect(f.exec).not.toHaveBeenCalled();
  }
});

it('refuses a Windows host over SSH before running any command', async () => {
  const f = windowsHost(PROTOCOL_VERSION, () => JSON.stringify(servicesResult(randomUUID())));
  const ssh = { ...f.local, kind: 'ssh' } as Transport;
  for (const helper of [selectedShutdownHelper(ssh, f.host), selectedShutdownHelper(ssh)])
    for (const run of [helper.inspect, helper.stop, helper.withdraw])
      await expect(run(randomUUID())).rejects.toBeInstanceOf(UnsupportedShutdownHelper);
  expect(f.host.readSelectedFile).not.toHaveBeenCalled();
  expect(f.runSelectedHelper).not.toHaveBeenCalled();
  expect(f.exec).not.toHaveBeenCalled();
});

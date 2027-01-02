import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { WINDOWS_SHUTDOWN_FEATURE } from '@puddle/shared';
import {
  selectedShutdownHelper,
  UnsupportedShutdownHelper,
  windowsShutdownCapable,
} from '../../../src/lib/host/shutdown/helper.js';
import type { Transport } from '../../../src/lib/transport/transport.js';
import { servicesResult } from '../../helpers/frontend-shutdown.js';
import { releaseFiles, type ReleaseFixture } from '../../../../shared/test/helpers/version.js';

/** A POSIX host whose selected release is `release`: this build's unless set. */
function transport(release: ReleaseFixture, stdout: (cmd: string) => string) {
  const files = releaseFiles(release);
  const exec = vi.fn(async (command: string) => {
    for (const name of ['HOST_CAPABILITIES.json', 'FORK_CAPABILITIES.json'] as const)
      if (command.includes(name)) {
        const text = files[name];
        return text === null
          ? { code: 3, stdout: '', stderr: '' }
          : { code: 0, stdout: text, stderr: '' };
      }
    return { code: 0, stdout: stdout(command), stderr: '' };
  });
  return { exec, transport: { kind: 'ssh', label: 'fixture-host', exec } as unknown as Transport };
}

it('never gives an older selected helper a flag it does not know', async () => {
  const f = transport({ fork: 66 }, () => '');
  await expect(selectedShutdownHelper(f.transport).stop(randomUUID())).rejects.toBeInstanceOf(
    UnsupportedShutdownHelper,
  );
  expect(f.exec.mock.calls.map(([command]) => command).join()).not.toMatch(/shutdown|services/);
});

it('reads only a strict, bounded result for the same attempt', async () => {
  const attempt = randomUUID();
  const ok = transport({}, () => JSON.stringify(servicesResult(attempt)));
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
    const f = transport({}, () => stdout);
    await expect(selectedShutdownHelper(f.transport).inspect(attempt)).rejects.toThrow();
  }
  const f = transport({}, () => '');
  await expect(selectedShutdownHelper(f.transport).inspect('$(id)')).rejects.toThrow();
  expect(f.exec).not.toHaveBeenCalled();
});

/**
 * A local Windows host (P5b): the selected release's helper as argv through the home's
 * operations, never a POSIX command line. `answer` scripts its stdout by argv.
 */
function windowsHost(release: ReleaseFixture | null, answer: (args: readonly string[]) => string) {
  const posix = transport({}, () => '');
  const files = release === null ? null : releaseFiles(release);
  const runSelectedHelper = vi.fn(async (args: readonly string[], _timeoutMs: number) => ({
    code: 0,
    stdout: answer(args),
    stderr: '',
  }));
  const host = {
    supervisorMarker: vi.fn(async () => 'task' as const),
    readSelectedFile: vi.fn(async (name: string) =>
      files !== null && (name === 'HOST_CAPABILITIES.json' || name === 'FORK_CAPABILITIES.json')
        ? files[name]
        : null,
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
  const f = windowsHost({ fork: WINDOWS_SHUTDOWN_FEATURE.fork }, () => JSON.stringify(result));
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
    const g = windowsHost({}, () => stdout);
    await expect(selectedShutdownHelper(g.local, g.host).inspect(attempt)).rejects.toThrow();
  }
  const failed = windowsHost({}, () => JSON.stringify(result));
  failed.runSelectedHelper.mockResolvedValue({ code: 1, stdout: '', stderr: 'C:\\private' });
  await expect(
    selectedShutdownHelper(failed.local, failed.host).stop(attempt),
  ).rejects.not.toBeInstanceOf(UnsupportedShutdownHelper);
  const id = windowsHost({}, () => '');
  await expect(selectedShutdownHelper(id.local, id.host).inspect('$(id)')).rejects.toThrow();
  expect(id.runSelectedHelper).not.toHaveBeenCalled();
});

it('refuses a Windows release below its floor, or with no release, before running anything', async () => {
  for (const release of [{ fork: 73 }, { fork: 67 }, null]) {
    const f = windowsHost(release, () => JSON.stringify(servicesResult(randomUUID())));
    const helper = selectedShutdownHelper(f.local, f.host);
    for (const run of [helper.inspect, helper.stop, helper.withdraw])
      await expect(run(randomUUID())).rejects.toBeInstanceOf(UnsupportedShutdownHelper);
    expect(f.runSelectedHelper).not.toHaveBeenCalled();
    expect(f.exec).not.toHaveBeenCalled();
  }
});

it('refuses a Windows host over SSH before running any command', async () => {
  const f = windowsHost({}, () => JSON.stringify(servicesResult(randomUUID())));
  const ssh = { ...f.local, kind: 'ssh' } as Transport;
  for (const helper of [selectedShutdownHelper(ssh, f.host), selectedShutdownHelper(ssh)])
    for (const run of [helper.inspect, helper.stop, helper.withdraw])
      await expect(run(randomUUID())).rejects.toBeInstanceOf(UnsupportedShutdownHelper);
  expect(f.host.readSelectedFile).not.toHaveBeenCalled();
  expect(f.runSelectedHelper).not.toHaveBeenCalled();
  expect(f.exec).not.toHaveBeenCalled();
});

/**
 * Release trees by kind (docs/roadmap/fork-protocol-counter.md 5.3): a pre-merge fork release
 * states its old number and no fork file, this release states its fork counter, and an
 * official or merged release at the same application minor states no fork counter.
 */
const trees: Array<[string, ReleaseFixture, boolean]> = [
  [
    'a pre-merge fork release',
    { version: '0.5.29', application: { major: 28, minor: 109 }, fork: null },
    true,
  ],
  ['this release', {}, true],
  ['an official release', { version: '0.6.4', fork: null }, false],
  [
    'a merged release without the counter',
    { version: '0.6.4', application: { major: 28, minor: 120 }, fork: null },
    false,
  ],
];

it.each(trees)(
  'offers the Windows verbs to %s only when it has them',
  async (_name, release, ok) => {
    const attempt = randomUUID();
    const f = windowsHost(release, () => JSON.stringify(servicesResult(attempt)));
    expect(await windowsShutdownCapable(f.host)).toBe(ok);
    const run = selectedShutdownHelper(f.local, f.host).inspect(attempt);
    if (ok) await expect(run).resolves.toEqual(servicesResult(attempt));
    else await expect(run).rejects.toBeInstanceOf(UnsupportedShutdownHelper);
  },
);

it.each(trees)('gives the POSIX verbs to %s only when it has them', async (_name, release, ok) => {
  const attempt = randomUUID();
  const f = transport(release, () => JSON.stringify(servicesResult(attempt)));
  const run = selectedShutdownHelper(f.transport).inspect(attempt);
  if (ok) await expect(run).resolves.toEqual(servicesResult(attempt));
  else await expect(run).rejects.toBeInstanceOf(UnsupportedShutdownHelper);
});

it('reads a fork file it cannot check as no fork counter', async () => {
  const attempt = randomUUID();
  const files = releaseFiles();
  for (const text of [
    '{',
    JSON.stringify({ ...JSON.parse(files['FORK_CAPABILITIES.json']!), version: '0.0.1' }),
  ]) {
    const f = windowsHost({}, () => JSON.stringify(servicesResult(attempt)));
    f.host.readSelectedFile.mockImplementation(async (name: string) =>
      name === 'FORK_CAPABILITIES.json' ? text : files['HOST_CAPABILITIES.json'],
    );
    expect(await windowsShutdownCapable(f.host)).toBe(false);
  }
});

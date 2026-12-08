import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, hostReleaseCapabilities } from '@puddle/shared';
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

it('refuses a Windows host before running any command', async () => {
  const f = transport(PROTOCOL_VERSION, () => JSON.stringify(servicesResult(randomUUID())));
  const windows = { ...f.transport, kind: 'local', hostPlatform: 'win32' } as Transport;
  const helper = selectedShutdownHelper(windows);
  for (const run of [helper.inspect, helper.stop, helper.withdraw])
    await expect(run(randomUUID())).rejects.toBeInstanceOf(UnsupportedShutdownHelper);
  expect(f.exec).not.toHaveBeenCalled();
});

import { expect, it, vi } from 'vitest';
import { AttachedDaemon } from '../../src/lib/connection/attached-daemon.js';
import type { SshTransport } from '../../src/lib/transport/ssh.js';

function fakeSsh() {
  return {
    label: 'alice@devbox',
    exec: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
    runAttached: vi.fn(),
    readFile: vi.fn(async () => null),
  };
}

it('never restarts a daemon that Shut down stopped', async () => {
  const ssh = fakeSsh();
  const attached = new AttachedDaemon(ssh as unknown as SshTransport);
  expect(attached.suspended).toBe(false);
  attached.suspend();
  expect(attached.suspended).toBe(true);
  await expect(attached.ensureRunning()).rejects.toMatchObject({ code: 'daemon_unreachable' });
  // Only Start Puddle, through a fresh launch, starts it again.
  await expect(attached.ensureRunning()).rejects.toMatchObject({ code: 'daemon_unreachable' });
  expect(ssh.exec).not.toHaveBeenCalled();
  expect(ssh.runAttached).not.toHaveBeenCalled();
});

it('reports a lease with nothing running as stopped', async () => {
  const ssh = fakeSsh();
  const attached = new AttachedDaemon(ssh as unknown as SshTransport);
  await expect(attached.stop()).resolves.toBe(true);
  expect(ssh.exec).not.toHaveBeenCalled();
});

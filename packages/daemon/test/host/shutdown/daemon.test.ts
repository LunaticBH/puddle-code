import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { expect, it, vi } from 'vitest';
import { ipcPath } from '@puddle/shared/node';
import { HostControlClient } from '@puddle/shared/node/host-control';
import { startDaemon } from '../../../src/daemon.js';
import { acquireHostClaim } from '../../../src/security/claims.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';

// The daemon's host control and connector sockets live in /tmp on POSIX.
const dirs = temporaryDirs({ ipcScopes: ['host', 'remote'] });

it('composes Shut down behind host control in a running daemon', async () => {
  // An empty isolated host: no agents, shells, installed services or native stores are touched.
  const home = dirs.make('puddle-shutdown-daemon-');
  const daemon = await startDaemon({ home, port: 0, adapters: [], version: '0.4.37' });
  const client = new HostControlClient(async () => connect(ipcPath(home, 'host')), false);
  try {
    await client.establish();
    // Host inspection reports both counters (fork 121), so Shut down (fork 67) is offered.
    expect(client.version).toEqual({
      version: '0.4.37',
      protocol: { major: 28, minor: 46, fork: 121 },
    });
    expect(client.peer).toEqual({ major: 28, minor: 46, fork: 121 });
    const reviewed = await client.hostShutdown({ action: 'review' });
    if (reviewed.kind !== 'review')
      throw new Error(`Expected a review: ${JSON.stringify(reviewed)}`);
    expect(reviewed.review).toMatchObject({
      availability: 'ready',
      owners: [],
      daemon_work: { kernels: 0, programmes: 0, compilations: 0, terminals: 0 },
      // No installer marker and no connector socket in a fresh home.
      supervisor: 'unknown',
      connector: 'absent',
    });
    const attempt_id = randomUUID();
    const accepted = await client.hostShutdown({
      action: 'stop-sessions',
      review_id: reviewed.review.review_id,
      fingerprint: reviewed.review.fingerprint,
      attempt_id,
      consented: [],
    });
    expect(accepted).toMatchObject({ kind: 'attempt', attempt: { attempt_id } });
    await expect
      .poll(async () => {
        const status = await client.hostShutdown({ action: 'status', attempt_id });
        return status.kind === 'attempt' ? status.attempt.phase : status.code;
      })
      .toBe('sessions_stopped');
    expect(await client.hostShutdown({ action: 'review' })).toMatchObject({
      kind: 'review',
      review: { refusal: 'shutdown_in_progress', pending_attempt_id: attempt_id },
    });
    expect(await client.hostShutdown({ action: 'abandon', attempt_id })).toMatchObject({
      kind: 'attempt',
    });
    expect(await client.hostShutdown({ action: 'review' })).toMatchObject({
      kind: 'review',
      review: { availability: 'ready' },
    });
  } finally {
    try {
      client.close();
      await daemon.stop();
    } finally {
      dirs.removeAll();
    }
  }
});

it('exits a daemon no service manager supervises through its own close, after replying', async () => {
  // An isolated home with an installer nohup marker naming this process. Nothing is signalled:
  // the exit runs the same close as SIGTERM, here without ending the test process.
  const home = dirs.make('puddle-shutdown-daemon-');
  writeFileSync(join(home, 'supervisor'), 'nohup', { mode: 0o600 });
  writeFileSync(join(home, 'puddled.pid'), String(process.pid), { mode: 0o600 });
  let closed: Promise<void> | null = null;
  const exit = vi.fn(() => {
    closed = daemon.stop();
  });
  const daemon = await startDaemon({ home, port: 0, adapters: [], version: '0.4.37', exit });
  const client = new HostControlClient(async () => connect(ipcPath(home, 'host')), false);
  try {
    await client.establish();
    // Host inspection reports both counters (fork 121), so Shut down (fork 67) is offered.
    expect(client.version).toEqual({
      version: '0.4.37',
      protocol: { major: 28, minor: 46, fork: 121 },
    });
    expect(client.peer).toEqual({ major: 28, minor: 46, fork: 121 });
    const reviewed = await client.hostShutdown({ action: 'review' });
    if (reviewed.kind !== 'review') throw new Error('Expected a review');
    expect(reviewed.review.supervisor).toBe('nohup');
    const attempt_id = randomUUID();
    await client.hostShutdown({
      action: 'stop-sessions',
      review_id: reviewed.review.review_id,
      fingerprint: reviewed.review.fingerprint,
      attempt_id,
      consented: [],
    });
    await expect
      .poll(async () => {
        const status = await client.hostShutdown({ action: 'status', attempt_id });
        return status.kind === 'attempt' ? status.attempt.phase : status.code;
      })
      .toBe('sessions_stopped');
    // Before services-stopping the daemon refuses to exit.
    expect(await client.hostShutdown({ action: 'exit-daemon', attempt_id })).toEqual({
      kind: 'error',
      code: 'rejected',
    });
    await client.hostShutdown({ action: 'services-stopping', attempt_id });
    expect(await client.hostShutdown({ action: 'exit-daemon', attempt_id })).toMatchObject({
      kind: 'attempt',
      attempt: { attempt_id, phase: 'sessions_stopped' },
    });
    await vi.waitFor(() => expect(exit).toHaveBeenCalledOnce());
    await closed;
    // The proof the helper reads: the controller claim is free once the close finished.
    acquireHostClaim(home, 'daemon-controller').release();
  } finally {
    try {
      client.close();
      await daemon.stop();
    } finally {
      dirs.removeAll();
    }
  }
});

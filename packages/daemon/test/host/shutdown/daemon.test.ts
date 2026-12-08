import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { expect, it } from 'vitest';
import { ipcPath } from '@puddle/shared/node';
import { HostControlClient } from '@puddle/shared/node/host-control';
import { startDaemon } from '../../../src/daemon.js';

it('composes Shut down behind host control in a running daemon', async () => {
  // An empty isolated host: no agents, shells, installed services or native stores are touched.
  const home = mkdtempSync(join(tmpdir(), 'puddle-shutdown-daemon-'));
  const daemon = await startDaemon({ home, port: 0, adapters: [], version: '0.4.37' });
  const client = new HostControlClient(async () => connect(ipcPath(home, 'host')), false);
  try {
    await client.establish();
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
    client.close();
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { type FrontendShutdownReview } from '@puddle/shared';
import { startHostControl } from '../../../../daemon/src/security/control.js';
import type { Transport } from '../../../src/lib/transport/transport.js';
import { frontendShutdownFixture, servicesResult } from '../../helpers/frontend-shutdown.js';

/**
 * Start Puddle after a completed Shut down on a local Windows home (P5b), at the CLI seam,
 * on every OS. The new frontend's `ensureDaemon` (what `/frontend/refresh` launches) finds
 * no daemon and asks the home's operations for one `--start-daemon` run, which on Windows
 * reaches `startSelectedWindowsDaemon` (daemon `host/startup/windows.ts`). That function's
 * one supervisor start and its refusal while a supervisor still answers `stopping` are
 * tested in daemon `test/host/startup/windows.test.ts`, and a start that is refused or loses
 * its reply is never repeated (`test/connection/selected-start.test.ts`). The home's
 * operations are a stand-in: no helper, supervisor, task or process is reached.
 */

const ops = vi.hoisted(() => ({
  starts: 0,
  start: null as null | (() => Promise<void>),
}));
vi.mock('../../../src/lib/host/windows/ops.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/host/windows/ops.js')>();
  return {
    ...actual,
    windowsOps: (transport: Transport) =>
      transport.hostPlatform !== 'win32'
        ? null
        : {
            hasPersistentInstallation: async () => true,
            hostPipe: async () => 'absent',
            renameSquattedPipes: async () => {
              throw new Error('No pipe is renamed after a Shut down');
            },
            startSelectedDaemon: async () => {
              ops.starts++;
              await ops.start?.();
            },
          },
  };
});

import { ensureDaemon } from '../../../src/lib/connection/frontend.js';

import { versionFixture } from '../../../../shared/test/helpers/version.js';
afterEach(() => {
  ops.starts = 0;
  ops.start = null;
});

const allowed = () => true;
const live = () => new AbortController().signal;

function request(review: FrontendShutdownReview) {
  return {
    review_id: review.review_id,
    fingerprint: review.fingerprint,
    attempt_id: randomUUID(),
    consented: review.owners.filter((owner) => owner.working).map((owner) => owner.session_id),
  };
}

it('starts a stopped Windows home once through its selected helper, after Shut down', async () => {
  const f = await frontendShutdownFixture({ hostPlatform: 'win32', windowsMarker: 'detached' });
  f.helper.inspect = (attempt) =>
    servicesResult(attempt, {
      supervisor: 'windows_detached',
      journal: 'absent',
      actions: [
        { name: 'stop-daemon', state: 'planned' },
        { name: 'stop-supervisor', state: 'planned' },
      ],
      connector: 'absent',
      daemon: 'running',
    });
  f.helper.stop = (attempt) =>
    servicesResult(attempt, {
      supervisor: 'windows_detached',
      actions: [
        { name: 'stop-daemon', state: 'finished' },
        { name: 'stop-supervisor', state: 'finished' },
      ],
      connector: 'absent',
      daemon: 'stopped',
    });
  const review = await f.engine.review(allowed, live());
  const body = request(review);
  await f.engine.start(body, allowed, live());
  await f.engine.settled();
  expect(f.engine.progress(body.attempt_id)?.phase).toBe('stopped');
  expect((await f.engine.status(false)).stopped_on_request).toBe(true);
  // The supervisor's exit took the daemon's host control with it.
  await f.stopControl();

  // The daemon's HTTP API, which inspection reads with the granted credential.
  const http = createServer((req, res) => {
    const token = req.headers.authorization?.slice('Bearer '.length) ?? '';
    if (!f.registry.valid(token)) {
      res.writeHead(401).end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end('[]');
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  f.cleanup(async () => {
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });
  const port = (http.address() as { port: number }).port;
  // The refreshed frontend's launch: one start, as the supervisor would make it serve again.
  ops.start = async () => {
    f.cleanup(
      await startHostControl(f.home, f.registry, () => ({
        port,
        version: versionFixture({ version: '0.4.37' }),
      })),
    );
  };
  const endpoint = await ensureDaemon(f.transport, { startTimeoutMs: 10_000 });
  f.cleanup(() => endpoint.authority.close());
  expect(ops.starts).toBe(1);
  expect(endpoint.bootstrapped).toBe(true);
  expect(endpoint.authority.state).toBe('ready');
  // Windows keeps no connector journal: the supervisor starts its connector from its marker.
  expect(endpoint).not.toHaveProperty('connectorRestore');
  expect(f.exec).not.toHaveBeenCalled();
  expect(f.transport.readFile).not.toHaveBeenCalled();
});

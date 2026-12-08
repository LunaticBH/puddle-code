import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import {
  PROTOCOL_VERSION,
  frontendShutdownProgressSchema,
  frontendShutdownReviewSchema,
  hostReleaseCapabilities,
  type FrontendShutdownProgress,
} from '@puddle/shared';
import { acquireHostClaim } from '../../daemon/src/security/claims.js';
import { buildHostUpdateEntry } from '../../daemon/test/helpers/host-update-entry.js';
import { shellQuote } from '../src/lib/transport/ssh.js';
import { env, fixture, root, until } from './helpers.js';

/** The fixture daemon with independent runtimes: only their launcher fences a Shut down. */
const INDEPENDENT = { PUDDLE_E2E_INDEPENDENT: '1' };

/**
 * P4 against a real puddled and a real frontend: a home whose installer chose nohup, with the
 * pinned helper built as it ships. The first daemon is the harness's own child. Shut down stops
 * it by its own exit, the helper's start brings a detached daemon back as install.sh does, and
 * a second Shut down stops that one too. No service manager exists here and no process is
 * signalled by a recorded PID: the frontend is stopped by its handle.
 */
async function installNohup(home: string) {
  const release = join(home, 'bin/versions/0.4.0~ABC123');
  await buildHostUpdateEntry(release);
  writeFileSync(
    join(release, 'HOST_CAPABILITIES.json'),
    JSON.stringify({ ...hostReleaseCapabilities('0.4.0'), application: PROTOCOL_VERSION }),
  );
  // The selected daemon is the fixture daemon, exec'd so the recorded pid is its own.
  const daemon = resolve(root, 'packages/cli/e2e/fixtures/daemon.mjs');
  writeFileSync(
    join(release, 'puddled'),
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(daemon)}\n`,
    { mode: 0o700 },
  );
  symlinkSync(release, join(home, 'bin/current'));
  writeFileSync(join(home, 'supervisor'), 'nohup', { mode: 0o600 });
}

it('shuts down a nohup daemon by its own exit, starts it detached and shuts it down again', async () => {
  let home = '';
  const f = await fixture({
    daemonEnv: INDEPENDENT,
    prepare: (created) => {
      home = created;
      return installNohup(home);
    },
  });
  try {
    // As install.sh records it: the daemon's own pid.
    writeFileSync(join(home, 'puddled.pid'), `${f.daemon.pid}\n`, { mode: 0o600 });
    expect(await f.state()).toMatchObject({ daemon_stop: 'detached', stopped_on_request: false });

    const shutDown = async () => {
      const review = frontendShutdownReviewSchema.parse(
        await (await f.req('/frontend/shutdown')).json(),
      );
      expect(review).toMatchObject({ availability: 'ready', daemon_stop: 'detached' });
      const attempt = randomUUID();
      const accepted = await f.req('/frontend/shutdown', {
        method: 'POST',
        body: JSON.stringify({
          review_id: review.review_id,
          fingerprint: review.fingerprint,
          attempt_id: attempt,
          consented: review.owners.filter((owner) => owner.working).map((o) => o.session_id),
        }),
      });
      expect(accepted.status).toBe(202);
      const progress = await until(
        async (): Promise<FrontendShutdownProgress | null> => {
          const response = await f.req(`/frontend/shutdown?attempt=${attempt}`);
          return response.ok ? frontendShutdownProgressSchema.parse(await response.json()) : null;
        },
        (value) => !!value && ['stopped', 'incomplete', 'refused'].includes(value.phase),
        90_000,
      );
      return { review, attempt, progress: progress! };
    };

    // 1. The harness's own daemon exits on request, and the helper proves it.
    const first = await shutDown();
    // No runtime is installed in this home, so nothing runs: the sessions step is empty.
    expect(first.review.owners).toEqual([]);
    expect(first.progress).toEqual({
      attempt_id: first.attempt,
      phase: 'stopped',
      stopped: [{ what: 'daemon' }],
      not_stopped: [],
    });
    expect([...first.progress.stopped, ...first.progress.not_stopped]).not.toContainEqual(
      expect.objectContaining({ what: 'connector' }),
    );
    await until(
      () => f.daemon.exitCode,
      (code) => code !== null,
    );
    expect(f.daemon.exitCode).toBe(0);
    const journal = JSON.parse(
      readFileSync(join(home, 'shutdown/attempts', `${first.attempt}.json`), 'utf8'),
    ) as { daemon: unknown; actions: unknown };
    expect(journal.daemon).toBeNull();
    expect(journal.actions).toEqual([{ action: 'stop-daemon', state: 'finished' }]);
    expect(await f.state()).toMatchObject({ stopped_on_request: true, daemon_stop: 'detached' });

    // 2. The helper's start, as the frontend runs it, starts the selected daemon detached.
    const current = join(home, 'bin/current');
    const started = await promisify(execFile)(
      join(current, 'bin/node'),
      [join(current, 'daemon/host-update.mjs'), '--home', home, '--start-daemon'],
      { env: { ...env(home), ...INDEPENDENT }, timeout: 60_000 },
    );
    expect(JSON.parse(started.stdout)).toEqual({ connector_restore: 'none' });
    const recorded = Number(readFileSync(join(home, 'puddled.pid'), 'utf8'));
    expect(recorded).not.toBe(f.daemon.pid);
    await until(
      () => {
        try {
          return (JSON.parse(readFileSync(join(home, 'runtime.json'), 'utf8')) as { pid: number })
            .pid;
        } catch {
          return null;
        }
      },
      (pid) => pid === recorded,
    );
    // The frontend's probe finds the new daemon and leaves its stopped state.
    await until(
      async () => (await (await f.req('/frontend/status?probe=1')).json()) as object,
      (status) => (status as { stopped_on_request: boolean }).stopped_on_request === false,
      30_000,
    );

    // 3. A second Shut down stops the daemon the helper started. Nothing here signals it.
    const second = await shutDown();
    expect(second.progress).toMatchObject({ phase: 'stopped' });
    expect(second.progress.stopped).toContainEqual({ what: 'daemon' });
    // The released controller claim is the proof: nothing of this home still holds it.
    acquireHostClaim(home, 'daemon-controller').release();
  } finally {
    await f.close();
  }
}, 240_000);

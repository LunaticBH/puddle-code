import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { controlResponseSchema } from '@puddle/shared';
import {
  initialisePrivateHome,
  ipcChallenge,
  ipcPath,
  ipcProof,
  jsonLines,
} from '@puddle/shared/node';
import { DAEMON_ALREADY_ACTIVE_EXIT } from '@puddle/shared/node/platform';
import {
  alreadyActiveExit,
  HostControlServedError,
  startHostControl,
  type HostControlOptions,
} from '../../src/security/control.js';
import { LeaseRegistry } from '../../src/security/leases.js';

import { versionFixture } from '../../../shared/test/helpers/version.js';
/**
 * Fork 72 on the daemon's side of host control, on every OS with an
 * injected platform: a challenged request is answered with the home's proof,
 * an unchallenged one exactly as before, and only a Windows daemon given a
 * handler accepts `shutdown`.
 */

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(options: HostControlOptions, ready = true) {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-control-proof-'));
  const home = join(parent, '.puddle');
  initialisePrivateHome(home);
  cleanup.push(() => rmSync(parent, { recursive: true, force: true }));
  if (process.platform !== 'win32')
    cleanup.push(() => rmSync(dirname(ipcPath(home, 'host')), { recursive: true, force: true }));
  const registry = new LeaseRegistry();
  cleanup.push(() => registry.dispose());
  const info = () =>
    ready ? { port: 7434, version: versionFixture({ version: 'fixture' }) } : null;
  cleanup.push(
    await startHostControl(home, registry, info, undefined, undefined, undefined, options),
  );
  return { home, registry, info };
}

/** One request on a connection of its own; its raw answer line and the connection's end. */
async function exchange(home: string, request: object) {
  const socket: Socket = connect(ipcPath(home, 'host'));
  cleanup.push(() => {
    socket.destroy();
  });
  const line = new Promise<string>((resolve, reject) => {
    const stop = jsonLines(
      socket,
      (value) => {
        stop();
        resolve(JSON.stringify(value));
      },
      () => reject(new Error('Invalid response')),
    );
    socket.once('error', reject);
  });
  socket.write(JSON.stringify(request) + '\n');
  return JSON.parse(await line) as Record<string, unknown>;
}

describe('proven host control', () => {
  it('answers a challenged open with the home proof, and an unchallenged one without', async () => {
    const f = await fixture({ platform: 'win32' });
    const challenge = ipcChallenge();
    const proven = controlResponseSchema.parse(await exchange(f.home, { t: 'open', challenge }));
    expect(proven).toMatchObject({ t: 'authority', proof: ipcProof(f.home, 'host', challenge) });
    const plain = await exchange(f.home, { t: 'open' });
    expect(Object.keys(plain).sort()).toEqual(
      ['generation', 'port', 't', 'token', 'validForMs', 'version'].sort(),
    );
  });

  it('proves itself when it is not ready yet', async () => {
    const f = await fixture({ platform: 'win32' }, false);
    const challenge = ipcChallenge();
    expect(await exchange(f.home, { t: 'open', challenge })).toEqual({
      t: 'error',
      code: 'unavailable',
      proof: ipcProof(f.home, 'host', challenge),
    });
    expect(await exchange(f.home, { t: 'open' })).toEqual({ t: 'error', code: 'unavailable' });
  });

  it('stops a Windows daemon on shutdown after acknowledging it', async () => {
    let requested = 0;
    const f = await fixture({ platform: 'win32', onShutdown: () => requested++ });
    const challenge = ipcChallenge();
    expect(await exchange(f.home, { t: 'shutdown', challenge })).toEqual({
      t: 'shutting_down',
      proof: ipcProof(f.home, 'host', challenge),
    });
    expect(requested).toBe(1);
  });

  it('answers shutdown invalid_control off Windows or without a handler', async () => {
    let requested = 0;
    for (const options of [
      { platform: 'linux', onShutdown: () => requested++ },
      { platform: 'darwin', onShutdown: () => requested++ },
      { platform: 'win32' },
    ] satisfies HostControlOptions[]) {
      const f = await fixture(options);
      expect(await exchange(f.home, { t: 'shutdown' })).toEqual({
        t: 'error',
        code: 'invalid_control',
      });
      const challenge = ipcChallenge();
      expect(await exchange(f.home, { t: 'shutdown', challenge })).toEqual({
        t: 'error',
        code: 'invalid_control',
        proof: ipcProof(f.home, 'host', challenge),
      });
    }
    expect(requested).toBe(0);
  });

  it('reports a served host pipe as HostControlServedError, and exit 75 only on Windows', async () => {
    const f = await fixture({});
    const second = await startHostControl(f.home, f.registry, f.info).then(
      (close) => {
        cleanup.push(close);
        return null;
      },
      (error: unknown) => error,
    );
    expect(second).toBeInstanceOf(HostControlServedError);
    expect(alreadyActiveExit(second, 'win32')).toBe(DAEMON_ALREADY_ACTIVE_EXIT);
    expect(DAEMON_ALREADY_ACTIVE_EXIT).toBe(75);
    expect(alreadyActiveExit(second, 'linux')).toBeUndefined();
    expect(alreadyActiveExit(second, 'darwin')).toBeUndefined();
    expect(alreadyActiveExit(new Error('Puddle control socket is already active'), 'win32')).toBe(
      undefined,
    );
  });
});

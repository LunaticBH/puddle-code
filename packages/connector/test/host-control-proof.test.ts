import { mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Server, Socket } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '@puddle/shared';
import { initialisePrivateHome, ipcPath, jsonLines, listenPrivate } from '@puddle/shared/node';
import { RemoteMaintenance } from '../src/updates/maintenance.js';

/**
 * The connector's host control clients require the home's proof on Windows
 * (application 28.62): a squatter on the host pipe receives the `open` with
 * its challenge and nothing more. Windows only, since the pipe is real; the
 * home lies under the run's profile, as the private home check requires.
 */

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it.runIf(process.platform === 'win32')(
  'refuses a remote maintenance request to a squatter on the host pipe',
  async () => {
    const parent = mkdtempSync(join(homedir(), 'puddle-connector-proof-'));
    cleanup.push(() => rmSync(parent, { recursive: true, force: true }));
    const home = join(parent, '.puddle');
    initialisePrivateHome(home);
    const received: unknown[] = [];
    const sockets = new Set<Socket>();
    const server: Server = await listenPrivate(ipcPath(home, 'host'), (socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      jsonLines(
        socket,
        (value) => {
          received.push(value);
          socket.write(
            JSON.stringify({
              t: 'authority',
              generation: '00000000-0000-4000-8000-000000000000',
              token: `cn_${'a'.repeat(64)}`,
              validForMs: 45_000,
              port: 1,
              version: { version: 'squatter', protocol: PROTOCOL_VERSION },
            }) + '\n',
          );
        },
        () => socket.destroy(),
      );
    });
    cleanup.push(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const maintenance = new RemoteMaintenance(
      home,
      'default',
      {
        device: '00000000-0000-4000-8000-000000000001',
        peer: 'p'.repeat(32),
        account: 'account',
        host: '00000000-0000-4000-8000-000000000002',
        grant: '00000000-0000-4000-8000-000000000003',
      },
      () => true,
    );
    cleanup.push(() => maintenance.dispose());
    await expect(
      maintenance.request(
        '00000000-0000-4000-8000-000000000004',
        { action: 'status' },
        new AbortController().signal,
      ),
    ).rejects.toThrow("not served by this home's daemon");
    expect(received).toEqual([
      expect.objectContaining({ t: 'open', challenge: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    ]);
  },
);

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@puddle/shared';
import { initialisePrivateHome, ipcPath } from '@puddle/shared/node';
import { startHostControl } from '../../../daemon/src/security/control.js';
import { LeaseRegistry } from '../../../daemon/src/security/leases.js';
import {
  ensureDaemon,
  refuseWindowsDaemonUpgrade,
  renameForeignHostPipe,
} from '../../src/lib/connection/frontend.js';
import { windowsOps } from '../../src/lib/host/windows/ops.js';
import type { Transport } from '../../src/lib/transport/transport.js';
import { CliError, silentLogger } from '../../src/lib/types.js';

/**
 * `puddle launch` reaching a Windows host's daemon (stage 4 plan, S4-10).
 * A daemon this client could use only after an upgrade is refused before
 * the approval prompt, since upgrading a Windows daemon is S4-12's. A host
 * pipe that answers without the home's proof is renamed away from under the
 * install lock, as the installer does, and a silent one is not. The Windows
 * cases use a temporary home with the real host control and pipes; no
 * daemon, supervisor or task is started (the selected start finds no
 * release and is only observed).
 */

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

const older = { version: '0.4.37', protocol: { major: PROTOCOL_VERSION.major - 1, minor: 3 } };
const inspection = (version: typeof older) => ({
  t: 'inspection' as const,
  port: 7434,
  version,
  liveSessions: 0,
});
const named = { kind: 'local', label: 'this machine' } as Transport;

describe('a Windows daemon this client could use only after an upgrade', () => {
  it('is refused with an explicit message naming its protocol', () => {
    let error: unknown;
    try {
      refuseWindowsDaemonUpgrade(named, inspection(older));
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({
      code: 'unsupported_platform',
      message: expect.stringContaining('upgrading a Windows daemon is not available yet'),
    });
    expect((error as Error).message).toContain(`protocol ${older.protocol.major}.3`);
  });

  it('is not refused when the daemon speaks this client’s protocol major', () => {
    expect(() =>
      refuseWindowsDaemonUpgrade(
        named,
        inspection({ version: '9.9.9', protocol: { ...PROTOCOL_VERSION } }),
      ),
    ).not.toThrow();
  });
});

describe.runIf(process.platform === 'win32')('ensureDaemon on a Windows home', () => {
  function home(): string {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-win-launch-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
    const at = join(dir, 'home');
    // As the product creates a home: private before anything is put in it.
    initialisePrivateHome(at);
    vi.stubEnv('PUDDLE_HOME', at);
    return at;
  }

  /** This machine's local transport, which windowsOps gives the in-process operations. */
  function local(): Transport {
    return {
      kind: 'local',
      label: 'this machine',
      hostPlatform: 'win32',
      exec: () => Promise.reject(new Error('no POSIX host command may run on a Windows host')),
      readFile: async () => null,
      copyTo: () => Promise.reject(new Error('nothing is delivered')),
      dispose() {},
    };
  }

  function serve(path: string, onData: (socket: import('node:net').Socket) => void): Server {
    const server = createServer((socket) => {
      socket.on('error', () => {});
      socket.on('data', () => onData(socket));
    });
    cleanups.push(() => new Promise<void>((done) => server.close(() => done())));
    return server;
  }

  it('refuses an older daemon before asking to upgrade it', async () => {
    const at = home();
    const registry = new LeaseRegistry();
    cleanups.push(() => registry.dispose());
    const http = createHttpServer((_req, res) => res.end('[]'));
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
    cleanups.push(() => new Promise<void>((done) => http.close(() => done())));
    const port = (http.address() as { port: number }).port;
    cleanups.push(await startHostControl(at, registry, () => ({ port, version: older })));
    const confirmDaemonUpgrade = vi.fn(async () => true);
    await expect(ensureDaemon(local(), { confirmDaemonUpgrade })).rejects.toMatchObject({
      code: 'unsupported_platform',
    });
    expect(confirmDaemonUpgrade).not.toHaveBeenCalled();
  });

  it('renames the home’s pipes away from a host pipe that answers with a wrong proof', async () => {
    const at = home();
    // A persistent installation (presence.ts's markers) with no release selected.
    mkdirSync(join(at, 'runtimes'));
    const squatted = ipcPath(at, 'host');
    const nonce = readFileSync(join(at, 'ipc-nonce'), 'utf8');
    let answers = 0;
    const squatter = serve(squatted, (socket) => {
      answers++;
      socket.write(JSON.stringify({ t: 'error', code: 'x', proof: '0'.repeat(64) }) + '\n');
    });
    await new Promise<void>((done) => squatter.listen(squatted, () => done()));
    await expect(ensureDaemon(local(), { startTimeoutMs: 500 })).rejects.toMatchObject({
      code: 'daemon_start_timeout',
    });
    expect(readFileSync(join(at, 'ipc-nonce'), 'utf8')).not.toBe(nonce);
    expect(ipcPath(at, 'host')).not.toBe(squatted);
    expect(answers).toBeGreaterThan(0);
  });

  // Only the rename decision runs here: a silent holder of the host pipe
  // already holds acquireAuthority's establish open on every OS, which is
  // the shared host control's behaviour and outside this stage.
  it('never renames the pipes for a holder that does not answer', async () => {
    const at = home();
    const held = ipcPath(at, 'host');
    const nonce = readFileSync(join(at, 'ipc-nonce'), 'utf8');
    const silent = serve(held, () => {});
    await new Promise<void>((done) => silent.listen(held, () => done()));
    const ops = windowsOps(local())!;
    const rename = vi.spyOn(ops, 'renameSquattedPipes');
    await expect(renameForeignHostPipe(ops, silentLogger)).resolves.toBe(false);
    expect(rename).not.toHaveBeenCalled();
    expect(readFileSync(join(at, 'ipc-nonce'), 'utf8')).toBe(nonce);
    expect(ipcPath(at, 'host')).toBe(held);
  }, 20_000);
});

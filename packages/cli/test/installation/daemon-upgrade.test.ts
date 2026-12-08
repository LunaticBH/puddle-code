import { reviewedHostUpdate } from '../../../shared/test/helpers/host-update.js';
import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@puddle/shared';
import { ipcPath } from '@puddle/shared/node';
import { startHostControl } from '../../../daemon/src/security/control.js';
import { LeaseRegistry } from '../../../daemon/src/security/leases.js';
import { inspectHostLocally } from '../../src/lib/auth/host-inspection.js';
import { LocalTransport } from '../../src/lib/transport/local.js';
import type { Transport } from '../../src/lib/transport/transport.js';
import type { ConfirmDaemonUpgrade } from '../../src/lib/connection/handshake.js';

const install = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock('../../src/lib/installation/bootstrap.js', () => ({
  installDaemon: install,
  installedVersion: async () => '0.2.3',
}));
const hostUpgrade = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/installation/host/upgrade.js', () => ({
  upgradeHostComponent: hostUpgrade,
}));
// These cases model the upgrade of a POSIX host's daemon, so on a Windows
// machine this machine's transport is given a POSIX platform. A Windows
// host's daemon is refused before the prompt until upgrading it exists
// (stage 4 plan, S4-10; covered by test/connection/windows-launch.test.ts).
vi.mock('../../src/lib/transport/local.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/transport/local.js')>();
  class PosixLocalTransport extends real.LocalTransport {
    constructor(opts: ConstructorParameters<typeof real.LocalTransport>[0] = {}) {
      super(process.platform === 'win32' ? { platform: 'linux', ...opts } : opts);
    }
  }
  return { ...real, LocalTransport: PosixLocalTransport };
});
import { ensureDaemon } from '../../src/lib/connection/frontend.js';
import { startLocal } from '../../src/lib/connection/start.js';

let home: string;
let major: number;
let minor: number;
let server: Server;
let stopControl: () => Promise<void>;
let registry: LeaseRegistry;
let rejectInspection: boolean;
const savedHome = process.env.PUDDLE_HOME;
const cleanup: Array<() => void | Promise<void>> = [];
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'puddle-upgrade-'));
  process.env.PUDDLE_HOME = home;
  major = PROTOCOL_VERSION.major - 1;
  minor = 0;
  hostUpgrade.mockReset().mockImplementation(async () => {
    major = PROTOCOL_VERSION.major;
    return { from: '0.2.3', to: '0.2.4' };
  });
  rejectInspection = false;
  registry = new LeaseRegistry();
  const version = () => ({
    version: major === PROTOCOL_VERSION.major ? '0.2.4' : '0.2.3',
    protocol: { major, minor: major === PROTOCOL_VERSION.major ? PROTOCOL_VERSION.minor : minor },
  });
  server = createServer((req, res) => {
    const token = req.headers.authorization?.slice('Bearer '.length) ?? '';
    if (!registry.valid(token) || (rejectInspection && req.url === '/api/sessions')) {
      res.writeHead(401).end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    // Deliberately omit unrelated fields which older session schemas may not carry.
    res.end(
      JSON.stringify(
        req.url === '/api/version'
          ? version()
          : [{ status: 'running' }, { status: 'waiting_input' }, { status: 'exited' }],
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  stopControl = await startHostControl(home, registry, () => ({ port, version: version() }));
  install.mockReset().mockImplementation(async () => {
    major = PROTOCOL_VERSION.major;
  });
});
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
  await stopControl();
  registry.dispose();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (savedHome === undefined) delete process.env.PUDDLE_HOME;
  else process.env.PUDDLE_HOME = savedHome;
});

function transport(kind: 'local' | 'ssh'): Transport {
  if (kind === 'local') return new LocalTransport();
  return {
    kind: 'ssh',
    label: 'devbox',
    async exec(command) {
      if (command.includes('HOST_CAPABILITIES.json')) return { code: 3, stdout: '', stderr: '' };
      return {
        code: 0,
        stderr: '',
        stdout: command.endsWith('--inspect') ? JSON.stringify(await inspectHostLocally(home)) : '',
      };
    },
    openChannel() {
      return connect(ipcPath(home, 'host'));
    },
    async readFile() {
      return null;
    },
    async copyTo() {},
    dispose() {},
  };
}

it.each(['local', 'ssh'] as const)(
  'negotiates a modern older host through %s control before installing',
  async (kind) => {
    let approve!: (answer: boolean) => void;
    const confirmDaemonUpgrade = vi.fn<ConfirmDaemonUpgrade>(
      () =>
        new Promise<boolean>((resolve) => {
          approve = resolve;
        }),
    );
    const pending = ensureDaemon(transport(kind), { confirmDaemonUpgrade });
    await vi.waitFor(() => expect(confirmDaemonUpgrade).toHaveBeenCalledOnce());
    expect(confirmDaemonUpgrade.mock.calls[0]?.[0]).toMatchObject({
      liveSessions: 2,
      daemon: { protocol: { major: PROTOCOL_VERSION.major - 1 } },
    });
    expect(install).not.toHaveBeenCalled();
    approve(true);
    const endpoint = await pending;
    cleanup.push(() => endpoint.authority.close());
    expect(endpoint.authority.version?.protocol.major).toBe(PROTOCOL_VERSION.major);
    expect(endpoint.authority.credential()).toMatch(/^cn_/);
    expect(hostUpgrade).toHaveBeenCalledOnce();
    expect(install).not.toHaveBeenCalled();
  },
);

it('opens the frontend after one approved update and no second handshake upgrade', async () => {
  writeFileSync(join(home, 'index.html'), '<!doctype html><title>test</title>');
  const confirmDaemonUpgrade = vi.fn(async () => true);
  const frontend = await startLocal({ assetsDir: home, confirmDaemonUpgrade });
  cleanup.push(() => frontend.stop());
  expect((await fetch(frontend.origin)).status).toBe(200);
  expect(frontend.daemon.protocol.major).toBe(PROTOCOL_VERSION.major);
  expect(confirmDaemonUpgrade).toHaveBeenCalledOnce();
  expect(hostUpgrade).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
});

it.each(['declined', 'missing', 'no-upgrade', 'newer', 'compatible'] as const)(
  'leaves the daemon alone when %s',
  async (mode) => {
    if (mode === 'newer') major = PROTOCOL_VERSION.major + 1;
    if (mode === 'compatible') major = PROTOCOL_VERSION.major;
    const confirmDaemonUpgrade = vi.fn(async () => false);
    const pending = ensureDaemon(new LocalTransport(), {
      noUpgrade: mode === 'no-upgrade',
      confirmDaemonUpgrade: mode === 'missing' ? undefined : confirmDaemonUpgrade,
    });
    if (mode === 'compatible') {
      const endpoint = await pending;
      endpoint.authority.close();
    } else {
      await expect(pending).rejects.toMatchObject({
        code: mode === 'newer' ? 'cli_outdated' : 'upgrade_failed',
      });
    }
    expect(install).not.toHaveBeenCalled();
    expect(confirmDaemonUpgrade).toHaveBeenCalledTimes(mode === 'declined' ? 1 : 0);
  },
);

it('does not bootstrap blindly when inspection of a known mismatch fails', async () => {
  rejectInspection = true;
  const confirmDaemonUpgrade = vi.fn(async () => true);
  await expect(ensureDaemon(new LocalTransport(), { confirmDaemonUpgrade })).rejects.toThrow(
    'inspection rejected',
  );
  expect(confirmDaemonUpgrade).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
});

it('reports an incompatible replacement without prompting or installing again', async () => {
  hostUpgrade.mockImplementation(async () => ({ from: '0.2.3', to: '0.2.4' }));
  const confirmDaemonUpgrade = vi.fn(async () => true);
  await expect(ensureDaemon(new LocalTransport(), { confirmDaemonUpgrade })).rejects.toMatchObject({
    code: 'upgrade_failed',
  });
  expect(confirmDaemonUpgrade).toHaveBeenCalledOnce();
  expect(hostUpgrade).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
});

it.each([0, 1])('rechecks a host changed during the prompt (major offset %i)', async (offset) => {
  const confirmDaemonUpgrade = vi.fn(async () => {
    major = PROTOCOL_VERSION.major + offset;
    return true;
  });
  const pending = ensureDaemon(new LocalTransport(), { confirmDaemonUpgrade });
  if (offset === 0) {
    const endpoint = await pending;
    endpoint.authority.close();
  } else {
    await expect(pending).rejects.toMatchObject({ code: 'cli_outdated' });
  }
  expect(confirmDaemonUpgrade).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
});

it.each([true, false])(
  'carries a separate exact impact decision through local launch (%s)',
  async (approved) => {
    minor = 20;
    const request = reviewedHostUpdate();
    const confirmDaemonUpgrade = vi.fn(async () => true);
    const confirmInterruption = vi.fn(async () => approved);
    hostUpgrade.mockImplementation(async (_transport, _component, options) => {
      expect(confirmDaemonUpgrade).toHaveBeenCalledOnce();
      if (!(await options.confirmInterruption?.(request)))
        throw new Error('Exact interruption declined');
      major = PROTOCOL_VERSION.major;
      return { from: '0.2.3', to: '0.2.4', operation: request.operation };
    });
    const pending = startLocal({ assetsDir: home, confirmDaemonUpgrade, confirmInterruption });
    if (approved) {
      const frontend = await pending;
      cleanup.push(() => frontend.stop());
      expect(frontend.daemon.protocol.major).toBe(PROTOCOL_VERSION.major);
    } else {
      await expect(pending).rejects.toThrow('Exact interruption declined');
      expect(major).toBe(PROTOCOL_VERSION.major - 1);
    }
    expect(confirmInterruption).toHaveBeenCalledExactlyOnceWith(request);
    expect(install).not.toHaveBeenCalled();
  },
);

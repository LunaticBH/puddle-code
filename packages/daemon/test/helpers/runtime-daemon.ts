import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeSupervisorSchema } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { startDaemon } from '../../src/daemon.js';
import { alreadyActiveExit } from '../../src/security/control.js';
import { readRuntimeJson } from '../../src/runtime/ownership/storage.js';
import type { RuntimeLaunchConfiguration } from '../../src/runtime/lifecycle/launcher.js';
import {
  runtimeTestAdapter,
  runtimeHistoryTestAdapter,
  runtimePresetTestAdapter,
  runtimeTerminalTestAdapter,
} from './runtime-test-adapter.js';
import { runtimeMigrationTestAdapter } from './runtime-migration-adapter.js';
import { runtimeContinueTestAdapter } from './runtime-continue-adapter.js';
import { startIdleProbe } from './idle-probe.js';

// Only the isolated test home and sanitised fixture environment are used.
const home = process.argv[3]!;
const bundle = dirname(fileURLToPath(import.meta.url));
/**
 * Windows has no launchd for the fake supervisor below to stand in for (and
 * no uid for it), so there the fixture takes the daemon's real lifetime
 * selection (stage 2 plan, S2-9): a resident supervisor the test started in
 * this home gives `windows` owners; without one, the `detached` owner this
 * selection gives is started by the local spawn below instead of WMI, so it
 * stays a child of whatever job the test ran the daemon in.
 */
const windowsLifetime: Pick<RuntimeLaunchConfiguration, 'platform' | 'dispatchDetached'> = {
  platform: 'win32',
  dispatchDetached: async (_home, record) => {
    const child = spawn(
      record.node_path,
      [record.entry_path, '--home', home, '--runtime', record.identity.runtime_id],
      { env: process.env, stdio: 'ignore', detached: true, windowsHide: true },
    );
    await once(child, 'spawn');
    atomicPrivateJson(
      join(home, 'runtimes', record.identity.runtime_id, 'test-supervisor-pid.json'),
      { pid: child.pid },
    );
    child.unref();
  },
};
const runtime: RuntimeLaunchConfiguration | false | undefined = existsSync(
  join(home, 'test-enable-runtime-launcher'),
)
  ? {
      ...(process.platform === 'win32' ? windowsLifetime : { kind: 'launchd' as const }),
      ...(existsSync(join(home, 'test-installed-runtime-launcher'))
        ? { installed: true as const }
        : {
            nodePath: process.execPath,
            entryPath: join(bundle, 'provider-owner.mjs'),
            releasePath: bundle,
            build: 'runtime-test',
          }),
      // Deterministic independent lifetime, not evidence of native supervisor behaviour.
      run: async (command) => {
        const directory = dirname(command.args[2]!);
        const record = runtimeSupervisorSchema.parse(
          readRuntimeJson(join(directory, 'supervisor.json')),
        );
        if (existsSync(join(home, 'test-hold-runtime-dispatch'))) {
          atomicPrivateJson(join(home, 'test-runtime-dispatch-pending.json'), {
            runtime_id: record.identity.runtime_id,
          });
          const deadline = Date.now() + 10_000;
          while (existsSync(join(home, 'test-hold-runtime-dispatch')) && Date.now() < deadline)
            await delay(25);
        }
        const child = spawn(
          record.node_path,
          [record.entry_path, '--home', home, '--runtime', record.identity.runtime_id],
          {
            env: process.env,
            stdio: 'ignore',
            detached: true,
            windowsHide: true,
          },
        );
        await once(child, 'spawn');
        atomicPrivateJson(join(directory, 'test-supervisor-pid.json'), { pid: child.pid });
        child.unref();
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    }
  : existsSync(join(home, 'test-default-runtime-launcher'))
    ? undefined
    : false;
const daemon = await startDaemon({
  home,
  port: 0,
  adapters: [
    // The two share the id 'runtime-test': one declares the history search skill (M12a).
    existsSync(join(home, 'test-history-skill-adapter'))
      ? runtimeHistoryTestAdapter
      : existsSync(join(home, 'test-idle-probe'))
        ? // The idle cost harness's chats call peers, which needs a signed-in account.
          { ...runtimeTestAdapter, checkLoggedIn: async () => true }
        : runtimeTestAdapter,
    runtimePresetTestAdapter,
    runtimeTerminalTestAdapter,
    runtimeMigrationTestAdapter,
    runtimeContinueTestAdapter,
  ],
  runtime,
  // Windows: the host-control `shutdown` request, as puddled's entry point accepts it.
  onShutdown: (error) => process.exit(error === undefined ? 0 : 1),
}).catch((error: unknown) => {
  // Windows: another daemon serves this home, as puddled's entry point reports it.
  const status = alreadyActiveExit(error);
  if (status === undefined) throw error;
  process.exit(status);
});
const lease = daemon.authority.create();
const ready = (token: string) =>
  atomicPrivateJson(join(home, 'test-daemon-ready.json'), {
    port: daemon.port,
    token,
    pid: process.pid,
  });
ready(lease.token);
// The idle cost harness (peer agents X23) reads this daemon's own figures and
// asks for a fresh lease only when it calls the daemon, so no renewal timer runs.
startIdleProbe(home, 'daemon', (request) => {
  if (request.lease) ready(daemon.authority.create().token);
});
// Suites that drive one daemon for longer than a lease keep theirs alive,
// reading each rotated token from the ready file.
if (existsSync(join(home, 'test-renew-daemon-lease')))
  setInterval(() => {
    const renewed = daemon.authority.renew(lease.generation, []);
    if (renewed?.token) ready(renewed.token);
  }, 5_000).unref();
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void daemon.stop().then(() => process.exit(0));
};
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, stop);
// SIGTERM terminates a Windows process outright, so the fixture there also
// stops gracefully on a `stop` line on its stdin.
if (process.platform === 'win32') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    input += chunk;
    if (input.split(/\r?\n/).includes('stop')) stop();
  });
}

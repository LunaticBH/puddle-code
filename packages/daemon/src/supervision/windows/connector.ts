import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { closeSync, existsSync } from 'node:fs';
import { connect } from 'node:net';
import { win32 } from 'node:path';
import { ipcPath } from '@puddle/shared/node';
import {
  childProcessTree,
  connectorSupervisedMarker,
  daemonEnvironment,
  listWindowsProcesses,
  openRotated,
  setEnv,
  windowsInstallLayout,
  type SelectedGeneration,
  type WindowsProcessSource,
} from '@puddle/shared/node/platform';
import { selectedDaemonRelease } from './daemon.js';
import { ServiceRefusal, type SupervisedChild } from './service.js';

/**
 * The connector as the resident Windows supervisor's child (stage 4 plan,
 * S4-7), what `puddle-connector.service` and `dev.puddle.connector` are on
 * the other hosts. It runs only while the home's connector-supervised marker
 * (`remote\supervised`) exists and the selected release ships
 * `daemon\connector.mjs`; S4-13 writes and removes the marker. As systemd's
 * `Restart=on-failure`, a clean exit is not restarted. It is never started
 * beside another connector manager serving the home's `remote` pipe
 * (`puddle remote run`, say): the supervisor looks again later. A stop
 * closes its IPC channel, then ends it and what it started by its handle.
 */

/** How long to wait before looking again while another connector serves the home. */
export const CONNECTOR_RECHECK_MS = 30_000;

export function connectorExitIsClean(code: number | null): string | null {
  return code === 0 ? 'it stopped cleanly' : null;
}

export interface WindowsConnectorOptions {
  home: string;
  log(line: string): void;
  env?: NodeJS.ProcessEnv;
  spawn?: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  processes?: WindowsProcessSource;
  select?: (home: string) => SelectedGeneration;
  output?: (file: string) => number;
}

/** The marker rule: the connector runs only while remote access is supervised. */
export function connectorWanted(home: string): boolean {
  return existsSync(connectorSupervisedMarker(home));
}

/**
 * Whether something serves the home's `remote` pipe (another connector
 * manager). Only a definite ENOENT says no: anything else, a pipe this
 * process may not open or a pipe name that cannot be made included, is
 * taken as served.
 */
export function connectorManagerPresent(home: string, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    let socket: ReturnType<typeof connect>;
    try {
      socket = connect(ipcPath(home, 'remote'));
    } catch {
      resolve(true);
      return;
    }
    const settle = (present: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(present);
    };
    const timer = setTimeout(() => settle(true), timeoutMs);
    socket.once('connect', () => settle(true));
    socket.once('error', (error: NodeJS.ErrnoException) => settle(error.code !== 'ENOENT'));
  });
}

export function windowsConnectorSpawner(
  options: WindowsConnectorOptions,
): () => Promise<SupervisedChild> {
  const { home } = options;
  const layout = windowsInstallLayout(home);
  return async () => {
    const release = selectedDaemonRelease(home, options.select);
    const entry = win32.join(win32.dirname(release.entry), 'connector.mjs');
    if (!existsSync(entry)) throw new ServiceRefusal(`${entry} is missing`);
    const env = daemonEnvironment(options.env ?? process.env, home);
    // The connector is always told its home, as the POSIX units tell it.
    setEnv(env, 'PUDDLE_HOME', layout.home, 'win32');
    const out = (options.output ?? ((file) => openRotated(file)))(
      win32.join(layout.logs, 'connector.out.log'),
    );
    const startedAt = Date.now();
    let child: ChildProcess;
    try {
      child = (options.spawn ?? nodeSpawn)(release.node, [entry], {
        cwd: layout.home,
        windowsHide: true,
        stdio: ['ignore', out, out, 'ipc'],
        env,
      });
    } finally {
      closeSync(out);
    }
    const tree = childProcessTree(child, startedAt);
    let started = false;
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      // Before 'spawn' an error means it never ran. After it, an error (a
      // failed kill or IPC write, say) says nothing of an exit: only 'exit' does.
      child.on('error', (error) => {
        if (!started) resolve(null);
        else options.log(`the connector (pid ${child.pid}): ${error.message}`);
      });
    });
    const spawned = await new Promise<Error | null>((resolve) => {
      child.once('error', (error) => resolve(error));
      child.once('spawn', () => {
        started = true;
        resolve(null);
      });
    });
    if (spawned !== null || child.pid === undefined) {
      throw new ServiceRefusal(`spawn failed: ${spawned?.message ?? 'no pid'}`, true);
    }
    const pid = child.pid;
    let createdAtMs: number | null = null;
    try {
      const entry = (await (options.processes ?? listWindowsProcesses)({ fresh: true })).find(
        (item) => item.pid === pid,
      );
      createdAtMs = entry?.createdAtMs ?? null;
    } catch {
      // Unknown; the answer says so.
    }
    return {
      pid,
      createdAtMs,
      exited,
      // The connector stops when its IPC channel closes (S4-13 makes that so on win32).
      requestStop: async () => {
        if (child.connected) child.disconnect();
      },
      // With what it started, as stopping its POSIX unit ends the unit's control group.
      kill: () => tree.kill({ platform: 'win32' }),
    };
  };
}

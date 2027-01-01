import WebSocket from 'ws';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, expect } from 'vitest';
import {
  type Account,
  runtimeLaunchSchema,
  runtimeStateSchema,
  sessionSchema,
  type Session,
  type WsServerMessage,
} from '@puddle/shared';
import { secret } from '@puddle/shared/node';
import { findExecutable, listWindowsProcesses, system32Path } from '@puddle/shared/node/platform';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { resolvePaths } from '../../src/paths.js';
import { readRuntimeJson, runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import { runtimeDatabase } from './runtime-database.js';
import { bundleDir, launchOwner, retainRuntimeHome } from './runtime-fixture.js';
import { jobHost, removeJobHost, supervisorEnvironment } from './windows-supervisor-fixture.js';
import { sh } from './git-fixtures.js';
import { waitFor } from './daemon-fixtures.js';

// The job host is compiled once per test file, on Windows only.
afterAll(() => removeJobHost());

/** Whether the process has ended. Any error other than ESRCH is rethrown. */
export const ended = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    throw error;
  }
};

export interface MigrationDaemonOptions {
  /** Fixture adapter the two accounts run, registered in `runtime-daemon.ts`. */
  agentType?: string;
  /**
   * Prepares the test home and returns the daemon's PATH, before the daemon
   * starts. On Windows build it with `windowsDaemonPath`.
   */
  path?: (home: string) => string;
  /** Runs once both accounts exist, before the daemon starts. */
  beforeDaemon?: (accounts: { source: Account; target: Account }) => void;
}

const WINDOWS = process.platform === 'win32';

/**
 * A Windows daemon's PATH: `first`, then Node's own folder, System32 and the
 * folder of `git.exe`, which the daemon runs for every session's worktree.
 */
export function windowsDaemonPath(...first: string[]): string {
  const git = findExecutable('git.exe', { platform: 'win32' });
  if (!git) throw new Error('git is not on Path');
  return [...first, dirname(process.execPath), dirname(system32Path('cmd.exe')), dirname(git)].join(
    ';',
  );
}

interface Tracked {
  daemon?: { child: ChildProcess; errors: () => string };
  sockets: WebSocket[];
}

/**
 * Windows: the test daemon under the job host, in a job that allows breakaway
 * and does not kill on close, as `runtime/windows-daemon.test.ts` runs it. A
 * `detached` owner the daemon starts stays in that job, which its ConPTY
 * helper can show is safe, where the job this test run is in cannot be. The
 * environment is the supervisor fixture's, with nothing of this run's agent
 * session, and `path` as its PATH. It stops on a `stop` line on its stdin.
 */
function launchWindowsDaemon(home: string, id: string, path: string) {
  const child = spawn(
    jobHost(),
    [
      'breakaway-ok',
      process.execPath,
      join(bundleDir, 'daemon-owner.mjs'),
      '--home',
      home,
      '--runtime',
      id,
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...supervisorEnvironment(), PATH: path },
    },
  );
  let errors = '';
  const keep = (chunk: Buffer) => (errors = (errors + String(chunk)).slice(-8192));
  child.stderr!.on('data', keep);
  child.stdout!.on('data', keep);
  return { child, errors: () => errors };
}

/**
 * Windows only, when a graceful stop did not end `pid` in time: ends it only
 * while the process table shows that pid running a command line that names
 * `marker` (this test's home or runtime), never by the pid alone.
 */
async function stopProven(pid: number, marker: string): Promise<void> {
  const table = await listWindowsProcesses({ fresh: true });
  if (table.some((entry) => entry.pid === pid && entry.commandLine?.includes(marker))) {
    try {
      process.kill(pid);
    } catch {
      /* It ended meanwhile. */
    }
  }
}

/** Waits until `pid` has ended, at most `ms`. Observation only. */
async function endedWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!ended(pid)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/** Starts a real daemon process and one agent session with a live independent owner. */
async function start(
  f: ReturnType<typeof runtimeDatabase>,
  tracked: Tracked,
  options: MigrationDaemonOptions,
) {
  let ready: { port: number; token: string } | undefined;
  const fetchJson = async (path: string, method = 'GET', body?: object) => {
    const response = await fetch(`http://127.0.0.1:${ready!.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${ready!.token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(25_000),
    });
    return { status: response.status, ok: response.ok, value: (await response.json()) as unknown };
  };
  const request = async (path: string, body: object = {}) => {
    const { ok, value } = await fetchJson(path, 'POST', body);
    expect(ok, JSON.stringify(value)).toBe(true);
    return value;
  };
  const state = (id: string) =>
    runtimeStateSchema.parse(readRuntimeJson(join(runtimeDirectory(f.home, id), 'state.json')));
  f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
    f.sessions.setStatus(f.session.id, 'exited'),
  );
  await f.reconciler.close();
  f.controller.release();
  sh(f.home, 'init', '-b', 'main');
  writeFileSync(join(f.home, 'test-enable-runtime-launcher'), '');
  const accounts = new AccountStore(f.db);
  const agentType = options.agentType ?? 'runtime-migration-test';
  const createAccount = (label: string) => {
    // Windows: where Puddle makes an account's folder, since a Windows switch
    // first proves both accounts can hold a junction and probes only folders
    // Puddle made. Elsewhere a folder outside the profiles directory, so the
    // POSIX switch keeps running with accounts whose folders sit elsewhere.
    let directory: string;
    if (WINDOWS) {
      directory = resolvePaths(f.home).accountConfigDir(f.profile.id, agentType, label);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    } else {
      directory = join(f.home, label);
      mkdirSync(directory, { mode: 0o700 });
    }
    const account = accounts.create({
      profile_id: f.profile.id,
      agent_type: agentType,
      label,
      config_dir: directory,
      skip_permissions_default: false,
    });
    accounts.setLoggedIn(account.id, true);
    return accounts.get(account.id);
  };
  const source = createAccount('source');
  const target = createAccount('target');
  options.beforeDaemon?.({ source, target });
  // Prepared once: a restarted daemon runs with the same PATH.
  const path = WINDOWS ? (options.path?.(f.home) ?? windowsDaemonPath()) : options.path?.(f.home);
  const readyFile = join(f.home, 'test-daemon-ready.json');
  const launchDaemon = async () => {
    const launched = WINDOWS
      ? launchWindowsDaemon(f.home, f.binding.runtime_id, path!)
      : launchOwner(f.home, f.binding.runtime_id, 'daemon-owner.mjs', path);
    tracked.daemon = launched;
    await waitFor(() => {
      if (launched.child.exitCode !== null) throw new Error(launched.errors());
      try {
        ready = readRuntimeJson(readyFile) as typeof ready;
        return true;
      } catch {
        return false;
      }
    });
    return launched;
  };
  let daemon = await launchDaemon();
  /**
   * Ends the daemon as a crash or power loss would, with no shutdown of its
   * own, then starts a new one on the same home once `between` ran. POSIX
   * sends SIGKILL. Windows terminates the daemon's own pid only while the
   * process table shows it running with this home, and its job host then
   * ends. Owners the daemon started are not touched.
   */
  const crashAndRestart = async (between?: () => void) => {
    const exit = once(daemon.child, 'exit');
    if (WINDOWS) {
      const { pid } = readRuntimeJson(readyFile) as { pid: number };
      await stopProven(pid, f.home);
      if (!(await endedWithin(pid, 20_000))) throw new Error(`Daemon ${pid} did not end`);
    } else daemon.child.kill('SIGKILL');
    await exit;
    rmSync(readyFile, { force: true });
    between?.();
    daemon = await launchDaemon();
    return daemon;
  };
  const session: Session = sessionSchema.parse(
    await request('/api/sessions', {
      project_id: f.project.id,
      account_id: source.id,
      separate_branch: false,
      separate_worktree: false,
    }),
  );
  /** Types into the session's agent terminal through the daemon's WebSocket. */
  const type = async (data: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${ready!.port}/ws`);
    tracked.sockets.push(ws);
    const messages: WsServerMessage[] = [];
    ws.on('message', (raw) => messages.push(JSON.parse(String(raw)) as WsServerMessage));
    await once(ws, 'open');
    const send = (message: object) => ws.send(JSON.stringify(message));
    send({ t: 'auth', token: ready!.token, resource: secret() });
    await waitFor(() => messages.some((m) => m.t === 'authenticated'), 10_000);
    send({ t: 'attach', session: session.id, term: 'agent', cols: 90, rows: 25 });
    await waitFor(() => messages.some((m) => m.t === 'replay'), 10_000);
    send({ t: 'stdin', session: session.id, term: 'agent', data });
  };
  return {
    f,
    fetchJson,
    request,
    state,
    source,
    target,
    session,
    type,
    crashAndRestart,
    /** The running daemon, a new one after `crashAndRestart`. */
    get daemon() {
      return daemon;
    },
  };
}

export type MigrationDaemon = Awaited<ReturnType<typeof start>>;

/** Runs `body` against a live owner, then confirms every owner and the daemon ended. */
export async function liveMigration(
  body: (h: MigrationDaemon) => Promise<void>,
  options: MigrationDaemonOptions = {},
) {
  const f = runtimeDatabase('interactive');
  const tracked: Tracked = { sockets: [] };
  try {
    await body(await start(f, tracked, options));
  } finally {
    const { daemon } = tracked;
    for (const ws of tracked.sockets) ws.terminate();
    const cleanupErrors: unknown[] = [];
    for (const owner of f.runtimes.releaseReferences()) {
      try {
        const directory = runtimeDirectory(f.home, owner.runtime_id);
        const path = join(directory, 'test-supervisor-pid.json');
        if (!existsSync(path)) continue; // The fixture's initial binding was never dispatched.
        const { pid } = readRuntimeJson(path) as { pid: number };
        if (WINDOWS) {
          // A signal would end it outright: ask it over its proven pipe first.
          if (!ended(pid)) {
            const launch = runtimeLaunchSchema.parse(
              readRuntimeJson(join(directory, 'launch.json')),
            );
            await RuntimeClient.requestShutdown(f.home, launch).catch(() => {});
          }
          if (!(await endedWithin(pid, 20_000))) {
            await stopProven(pid, owner.runtime_id);
            cleanupErrors.push(new Error(`Owner ${owner.runtime_id} did not stop when asked`));
          }
          continue;
        }
        if (!ended(pid)) process.kill(pid, 'SIGTERM');
        await waitFor(() => ended(pid));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') cleanupErrors.push(error);
      }
    }
    if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) {
      const exit = once(daemon.child, 'exit');
      if (WINDOWS) {
        daemon.child.stdin?.end('stop\n');
        const timer = setTimeout(() => {
          void (async () => {
            try {
              const { pid } = readRuntimeJson(join(f.home, 'test-daemon-ready.json')) as {
                pid: number;
              };
              await stopProven(pid, f.home);
            } finally {
              daemon.child.kill();
            }
          })();
        }, 20_000);
        try {
          await exit;
        } finally {
          clearTimeout(timer);
        }
      } else {
        daemon.child.kill('SIGTERM');
        await exit;
      }
    }
    await f.reconciler.close();
    f.db.close();
    if (cleanupErrors.length) {
      retainRuntimeHome(f.home);
      // eslint-disable-next-line no-unsafe-finally -- Keep fixture data when process cleanup is unconfirmed.
      throw new AggregateError(cleanupErrors, `Migration fixture cleanup unconfirmed: ${f.home}`);
    }
  }
}

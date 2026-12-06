import WebSocket from 'ws';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import {
  runtimeStateSchema,
  sessionSchema,
  type Session,
  type WsServerMessage,
} from '@puddle/shared';
import { secret } from '@puddle/shared/node';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { readRuntimeJson, runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { runtimeDatabase } from './runtime-database.js';
import { launchOwner, retainRuntimeHome } from './runtime-fixture.js';
import { sh } from './git-fixtures.js';
import { waitFor } from './daemon-fixtures.js';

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
  /** Prepares the test home and returns the daemon's PATH, before the daemon starts. */
  path?: (home: string) => string;
}

interface Tracked {
  daemon?: ReturnType<typeof launchOwner>;
  sockets: WebSocket[];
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
  const createAccount = (label: string) => {
    const directory = join(f.home, label);
    mkdirSync(directory, { mode: 0o700 });
    const account = accounts.create({
      profile_id: f.profile.id,
      agent_type: options.agentType ?? 'runtime-migration-test',
      label,
      config_dir: directory,
      skip_permissions_default: false,
    });
    accounts.setLoggedIn(account.id, true);
    return accounts.get(account.id);
  };
  const source = createAccount('source');
  const target = createAccount('target');
  const daemon = launchOwner(
    f.home,
    f.binding.runtime_id,
    'daemon-owner.mjs',
    options.path?.(f.home),
  );
  tracked.daemon = daemon;
  await waitFor(() => {
    if (daemon.child.exitCode !== null) throw new Error(daemon.errors());
    try {
      ready = readRuntimeJson(join(f.home, 'test-daemon-ready.json')) as typeof ready;
      return true;
    } catch {
      return false;
    }
  });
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
  return { f, fetchJson, request, state, source, target, session, type, daemon };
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
        const path = join(runtimeDirectory(f.home, owner.runtime_id), 'test-supervisor-pid.json');
        if (!existsSync(path)) continue; // The fixture's initial binding was never dispatched.
        const { pid } = readRuntimeJson(path) as { pid: number };
        if (!ended(pid)) process.kill(pid, 'SIGTERM');
        await waitFor(() => ended(pid));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') cleanupErrors.push(error);
      }
    }
    if (daemon && daemon.child.exitCode === null && daemon.child.signalCode === null) {
      const exit = once(daemon.child, 'exit');
      daemon.child.kill('SIGTERM');
      await exit;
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

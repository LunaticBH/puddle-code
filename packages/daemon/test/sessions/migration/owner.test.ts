import WebSocket from 'ws';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  migrationPreflightSchema,
  runtimeStateSchema,
  sessionSchema,
  type Session,
  type WsServerMessage,
} from '@puddle/shared';
import { secret } from '@puddle/shared/node';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { readRuntimeJson, runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { launchOwner, retainRuntimeHome, terminal } from '../../helpers/runtime-fixture.js';
import { sh } from '../../helpers/git-fixtures.js';
import { waitFor } from '../../helpers/daemon-fixtures.js';

const ended = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    throw error;
  }
};

interface Tracked {
  daemon?: ReturnType<typeof launchOwner>;
  sockets: WebSocket[];
}

/** Starts a real daemon process and one agent session with a live independent owner. */
async function start(f: ReturnType<typeof runtimeDatabase>, tracked: Tracked) {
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
      agent_type: 'runtime-migration-test',
      label,
      config_dir: directory,
      skip_permissions_default: false,
    });
    accounts.setLoggedIn(account.id, true);
    return accounts.get(account.id);
  };
  const source = createAccount('source');
  const target = createAccount('target');
  const daemon = launchOwner(f.home, f.binding.runtime_id, 'daemon-owner.mjs');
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
  return { f, fetchJson, request, state, source, target, session, type };
}

/** Runs `body` against a live owner, then confirms every owner and the daemon ended. */
async function liveMigration(body: (h: Awaited<ReturnType<typeof start>>) => Promise<void>) {
  const f = runtimeDatabase('interactive');
  const tracked: Tracked = { sockets: [] };
  try {
    await body(await start(f, tracked));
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

it('migrates a live independent provider only after its owner, shell and sidecar exit, preserving its exact transcript', async () => {
  await liveMigration(async ({ f, request, state, source, target, session }) => {
    const original = f.runtimes.ownerOf(session.id)!;
    const oldShell = terminal(state(original.runtime_id)).pid!;
    const oldOwner = (
      readRuntimeJson(
        join(runtimeDirectory(f.home, original.runtime_id), 'test-supervisor-pid.json'),
      ) as { pid: number }
    ).pid;
    const oldSidecar = (
      readRuntimeJson(join(source.config_dir, `${session.id}.signals.json`)) as { pid: number }
    ).pid;
    const migrated = sessionSchema.parse(
      await request(`/api/sessions/${session.id}/migrate`, { account_id: target.id }),
    );
    expect(migrated).toMatchObject({
      id: session.id,
      account_id: target.id,
      agent_session_ref: session.id,
      conversation_id: session.conversation_id,
      worktree_path: session.worktree_path,
      branch: session.branch,
    });
    expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
    await waitFor(() => [oldOwner, oldShell, oldSidecar].every(ended));
    const replacement = f.runtimes.ownerOf(session.id)!;
    expect(replacement.runtime_id).not.toBe(original.runtime_id);
    expect(replacement.account_id).toBe(target.id);
    expect(terminal(state(replacement.runtime_id)).pid).not.toBe(oldShell);
    expect(readRuntimeJson(join(target.config_dir, `${session.id}.migration.json`))).toEqual({
      ref: session.id,
      resumed: true,
    });
    expect(readRuntimeJson(join(target.config_dir, `${session.id}.conversation.json`))).toEqual({
      ref: session.id,
      transcript: 'preserved',
    });
    expect(
      readRuntimeJson(join(runtimeDirectory(f.home, replacement.runtime_id), 'launch.json')),
    ).toMatchObject({
      provider: { config_dir: target.config_dir, resume_ref: session.id },
    });
    expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toHaveLength(1);
    await request(`/api/sessions/${session.id}/kill`);
  });
}, 60_000);

it('accepts the route preflight in the stop review of a live owner and refuses it once a long-lived job starts', async () => {
  await liveMigration(async ({ f, fetchJson, request, source, target, session, type }) => {
    const original = f.runtimes.ownerOf(session.id)!;
    const preflight = async () => {
      const { ok, value } = await fetchJson(`/api/sessions/${session.id}/migrate/preflight`);
      expect(ok, JSON.stringify(value)).toBe(true);
      return migrationPreflightSchema.parse(value);
    };
    const migrate = (fingerprint: string) =>
      fetchJson(`/api/sessions/${session.id}/migrate`, 'POST', {
        account_id: target.id,
        expected_preflight: fingerprint,
      });
    let sleeper: number | undefined;
    try {
      const reviewed = await preflight();
      expect(reviewed).toMatchObject({ reason: null, processes: [] });
      await type('sleep 6013 &\n');
      // Past the daemon's five-second threshold, so the job is in the fingerprint.
      let current = await preflight();
      const deadline = Date.now() + 20_000;
      for (;;) {
        const job = current.processes?.find(({ command }) => command === 'sleep 6013');
        sleeper = job?.pid ?? sleeper;
        if (job && (job.elapsed_seconds ?? 0) >= 6) break;
        if (Date.now() > deadline) throw new Error(JSON.stringify(current));
        await new Promise((resolve) => setTimeout(resolve, 250));
        current = await preflight();
      }
      expect(current.fingerprint).not.toBe(reviewed.fingerprint);
      const stale = await migrate(reviewed.fingerprint);
      expect(stale.status, JSON.stringify(stale.value)).toBe(409);
      expect((stale.value as { error: { code: string } }).error.code).toBe(
        'migration_review_changed',
      );
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('running');
      expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(original.runtime_id);
      expect(f.sessions.get(session.id).account_id).toBe(source.id);
      expect(ended(sleeper!)).toBe(false);

      // Reviewed again with the job listed, the same session switches.
      let confirmed = await preflight();
      for (let again = await preflight(); again.fingerprint !== confirmed.fingerprint;) {
        confirmed = again;
        again = await preflight();
      }
      const switched = await migrate(confirmed.fingerprint);
      expect(switched.status, JSON.stringify(switched.value)).toBe(200);
      expect(sessionSchema.parse(switched.value).account_id).toBe(target.id);
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
      expect(f.runtimes.ownerOf(session.id)?.runtime_id).not.toBe(original.runtime_id);
      await request(`/api/sessions/${session.id}/kill`);
    } finally {
      if (sleeper && !ended(sleeper)) process.kill(sleeper, 'SIGKILL');
    }
  });
}, 90_000);

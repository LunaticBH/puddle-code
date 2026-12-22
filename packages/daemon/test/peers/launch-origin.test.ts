import { randomUUID } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import { RUNTIME_PROTOCOL_VERSION, type RuntimeIdentity } from '@puddle/shared';
import type { CompilationCommandRunner } from '../../src/compilation/process.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { huddleSpawnCreateInput } from '../../src/huddle/operations/spawns/service.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import {
  acquireRuntimeController,
  readRuntimeJson,
  runtimeDirectory,
} from '../../src/runtime/ownership/storage.js';
import { RuntimeConnections } from '../../src/runtime/transport/connections.js';
import type { SessionService } from '../../src/sessions/service.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';
import { runtimeDatabase } from '../helpers/runtime-database.js';
import { bundleDir } from '../helpers/runtime-fixture.js';

/**
 * The remote-lease origin of a launch or resume (peer agents X10, roadmap 3.3
 * rule 9 and 3.21). It is recorded beside the runtime binding, in
 * `runtime_launch_origins`, never in the launch record. The create and Resume
 * routes name it from the lease, the session service and the launcher carry
 * it to the binding, and a launch nobody asked for keeps the placement's.
 */
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

function database() {
  const f = runtimeDatabase('interactive');
  f.runtimes.finish(f.binding.runtime_id, 'exited', () => {});
  closers.push(async () => {
    await f.reconciler.close();
    f.db.close();
  });
  /** A binding of `sessionId` with the given origin, after ending the live one. */
  const prepare = (sessionId: string, origin?: 'remote' | 'local') => {
    const live = f.runtimes.ownerOf(sessionId);
    if (live) f.runtimes.finish(live.runtime_id, 'exited', () => {});
    const identity: RuntimeIdentity = {
      ...f.launch.identity,
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      session_id: sessionId,
      canonical_worktree_path: (
        f.db
          .prepare('SELECT canonical_worktree_path FROM sessions WHERE id = ?')
          .get(sessionId) as {
          canonical_worktree_path: string;
        }
      ).canonical_worktree_path,
    };
    return f.runtimes.prepare({
      identity,
      build: 'runtime-test',
      protocol: RUNTIME_PROTOCOL_VERSION,
      releasePath: f.directory,
      ...(origin ? { origin } : {}),
    }).runtime_id;
  };
  return { f, prepare };
}

it('records a remote launch beside the binding, keeps it for an unasked launch and clears it on a local one', () => {
  const { f, prepare } = database();
  const other = f.sessions.create({ ...f.session, id: randomUUID() }).id;
  const remote = prepare(f.session.id, 'remote');
  expect(f.runtimes.remoteLaunch(remote)).toBe(true);
  // Boot auto-resume, a migration or a restart: the placement's previous origin.
  const unasked = prepare(f.session.id);
  expect(f.runtimes.remoteLaunch(unasked)).toBe(true);
  // Another placement's history is never read.
  expect(f.runtimes.remoteLaunch(prepare(other))).toBe(false);
  const local = prepare(f.session.id, 'local');
  expect(f.runtimes.remoteLaunch(local)).toBe(false);
  expect(f.runtimes.remoteLaunch(prepare(f.session.id))).toBe(false);
  // The fixture's first runtime, prepared with no origin and no earlier runtime, is local.
  expect(f.runtimes.remoteLaunch(f.binding.runtime_id)).toBe(false);
  // Only the remote ones have a row, and the binding row itself has no new column.
  expect(
    (
      f.db.prepare('SELECT runtime_id FROM runtime_launch_origins').all() as Array<{
        runtime_id: string;
      }>
    )
      .map((row) => row.runtime_id)
      .sort(),
  ).toEqual([remote, unasked].sort());
  expect(Object.keys(f.runtimes.get(remote)!)).not.toContain('origin');
  // The table holds remote rows only, for bindings that exist.
  expect(() =>
    f.db.prepare("INSERT INTO runtime_launch_origins VALUES (?, 'local', 'x')").run(local),
  ).toThrow(/CHECK/);
  expect(() =>
    f.db.prepare("INSERT INTO runtime_launch_origins VALUES (?, 'remote', 'x')").run(randomUUID()),
  ).toThrow(/FOREIGN KEY/);
});

it('carries the origin from the launcher to the binding and never into launch.json', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = runtimeDatabase('interactive');
  f.runtimes.finish(f.binding.runtime_id, 'exited', () => {});
  f.controller.release();
  const connections = new RuntimeConnections(
    f.home,
    f.runtimes,
    {
      connected: (id, client) => f.reconciler.attach(id, client),
      missing: (id) => f.reconciler.retire(id),
    },
    acquireRuntimeController(f.home),
  );
  const launcher = new RuntimeLauncher(
    { ...f, connections, projects: new ProjectStore(f.db), environment: { HOME: f.home } },
    {
      kind: 'launchd',
      nodePath: process.execPath,
      entryPath: join(bundleDir, 'puddler.mjs'),
      releasePath: bundleDir,
      build: 'runtime-test',
      run,
    },
  );
  closers.push(async () => {
    await launcher.close();
    await f.reconciler.close();
    await connections.close();
    f.db.close();
  });
  // Preparation commits and then reports an error, so nothing is dispatched.
  const prepare = f.runtimes.prepare.bind(f.runtimes);
  const inputs: Array<Parameters<typeof prepare>[0]> = [];
  vi.spyOn(f.runtimes, 'prepare').mockImplementation((input) => {
    inputs.push(input);
    prepare(input);
    throw new Error('Preparation reply failed');
  });
  await expect(
    launcher.launch(f.session.id, () => f.launch.main, { origin: 'remote' }),
  ).rejects.toThrow('Preparation reply failed');
  expect(run).not.toHaveBeenCalled();
  const owner = f.runtimes.ownerOf(f.session.id)!;
  expect(inputs[0]?.origin).toBe('remote');
  expect(f.runtimes.remoteLaunch(owner.runtime_id)).toBe(true);
  const record = readRuntimeJson(join(runtimeDirectory(f.home, owner.runtime_id), 'launch.json'));
  expect(JSON.stringify(record)).not.toMatch(/origin|remote/i);
});

function service() {
  const origins: Array<'remote' | 'local' | undefined> = [];
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_sessionId, command, opts = {}) => {
    command(undefined as never);
    opts.beforeIntent?.();
    origins.push(opts.origin);
  });
  const f = fixture({
    adapter: { ...fakeAdapter(), migrateSession: async () => {} },
    runtimeLauncher: {
      launch,
      accountEnvSupported: () => true,
      launchOptionsSupported: () => true,
      freshRefsSupported: () => true,
    } as unknown as RuntimeLauncher,
  });
  closers.push(() => {
    f.service.beginShutdown();
    f.onboarding.dispose();
  });
  const create = (options?: { origin?: 'remote' | 'local' }) =>
    f.service.create(
      huddleSpawnCreateInput({
        projectId: f.ids.project,
        worktree: realpathSync(f.repoPath),
        accountId: f.ids.account,
        agent: 'fake',
        mode: 'interactive',
        title: 'Origin',
      }),
      'interactive',
      undefined,
      undefined,
      options,
    );
  const stopped = (id: string) => {
    const ref = `ref-${id}`;
    f.stores.sessions.setAgentSessionRef(id, ref);
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, `conv-${ref}`), '');
    f.stores.sessions.setStatus(id, 'exited');
  };
  return { f, origins, create, stopped };
}

it('passes the origin of a create and of a Resume to the launcher, and none for an unasked launch', async () => {
  const { f, origins, create, stopped } = service();
  const remote = await create({ origin: 'remote' });
  const local = await create({ origin: 'local' });
  const unasked = await create();
  expect(origins).toEqual(['remote', 'local', undefined]);
  origins.length = 0;
  for (const id of [remote.id, local.id, unasked.id]) stopped(id);
  await f.service.resume(remote.id, { byOwner: true, origin: 'local' });
  await f.service.resume(local.id, { byOwner: true, origin: 'remote' });
  await f.service.resume(unasked.id);
  expect(origins).toEqual(['local', 'remote', undefined]);
});

it('names the origin from the lease on the create and Resume routes', async () => {
  const create = vi.fn(async () => ({}) as never);
  const resume = vi.fn(async () => ({}) as never);
  const routes = sessionRoutes({
    service: { create, resume } as unknown as SessionService,
    scanner: {} as unknown as PortScanner,
    transcripts: {} as unknown as Pick<TranscriptService, 'page'>,
  });
  const app = (remote: boolean) => {
    const hono = new Hono();
    hono.use(async (c, next) => {
      if (remote) c.set('remoteProfile' as never, 'aaaaaaaaaa' as never);
      await next();
    });
    hono.route('/api/sessions', routes);
    return hono;
  };
  const id = randomUUID();
  const body = JSON.stringify({ project_id: 'aaaaaaaaaa', agent_type: 'fake' });
  for (const remote of [true, false]) {
    const origin = remote ? 'remote' : 'local';
    const resumed = await app(remote).request(`/api/sessions/${id}/resume`, { method: 'POST' });
    expect(resumed.status).toBe(200);
    expect(resume).toHaveBeenLastCalledWith(id, { continuePending: true, byOwner: true, origin });
    const created = await app(remote).request('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(created.status).toBe(201);
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ project_id: 'aaaaaaaaaa' }),
      undefined,
      undefined,
      undefined,
      { origin },
    );
  }
});

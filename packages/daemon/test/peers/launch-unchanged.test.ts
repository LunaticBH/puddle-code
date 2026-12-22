import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runtimeLaunchSchema, type RuntimeLaunch } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import type { CompilationCommandRunner } from '../../src/compilation/process.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { PEER_HELPER_ASSET } from '../../src/peers/helper/assets.js';
import { writePeerRoute } from '../../src/peers/route-file.js';
import { RuntimeAgent } from '../../src/runtime/execution/agent.js';
import { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { acquireRuntimeController, runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { RuntimeConnections } from '../../src/runtime/transport/connections.js';
import { peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';
import { bundleDir, prepare } from '../helpers/runtime-fixture.js';
import { runtimeTestAdapter } from '../helpers/runtime-test-adapter.js';

/**
 * A peer grant changes no launch (peer agents X10, roadmap 3.3). The grant
 * lives in a route file beside the runtime and in the store's memory only: the
 * launch record, the binding and the agent's prepared environment are the same
 * with peer control off as while a live grant exists.
 */
const worlds: PeerGrantWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

// The launch record's shape for this fixture, fixed by hand, as in
// history/launch-unchanged.test.ts.
const LAUNCH_KEYS = [
  'boot_id',
  'capture_env',
  'environment',
  'format',
  'identity',
  'lifetime',
  'main',
  'provider',
  'secret',
  'shell_hooks',
];
const ENVIRONMENT_KEYS = ['HOME', 'PATH'];
const MAIN_ENV_KEYS = ['HOME', 'PATH', 'PS1'];

const withoutPerLaunch = (launch: RuntimeLaunch) => {
  const { identity: _identity, secret: _secret, boot_id: _boot, ...rest } = launch;
  return rest;
};

it('changes neither the launch record nor the binding of a runtime when its grant is minted and rotated', async () => {
  const w = peerGrantWorld();
  worlds.push(w);
  const runtime = w.launch(w.root);
  const launchPath = join(runtimeDirectory(w.home, runtime), 'launch.json');
  const before = readFileSync(launchPath);
  const binding = w.runtimes.get(runtime);
  const route = await w.attach(runtime);
  expect(route?.scope).toBe('caller');
  w.grants.attached(runtime);
  await w.grants.settled();
  expect(readFileSync(launchPath).equals(before)).toBe(true);
  expect(w.runtimes.get(runtime)).toEqual(binding);
  const text = before.toString('utf8');
  for (const secret of w.secrets) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/peer-route|PEER/i);
});

it('prepares the agent with the same variables with a route file beside the runtime as without', async () => {
  const runtime = prepare('interactive');
  // A second runtime in the same home: helper assets are pinned once per runtime.
  const second = {
    home: runtime.home,
    launch: {
      ...runtime.launch,
      identity: {
        ...runtime.launch.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
      },
    },
  };
  const environment = async (target: typeof second) => {
    const agent = new RuntimeAgent(target.home, target.launch, runtimeTestAdapter, {
      writeInput: vi.fn(),
      lifecycle: vi.fn(),
      collision: vi.fn(),
      state: vi.fn(),
    });
    try {
      return (await agent.prepare()).env;
    } finally {
      await agent.close();
    }
  };
  const plain = await environment(runtime);
  const token = `pp_${'a'.repeat(64)}`;
  const reply = `ppr_${'b'.repeat(64)}`;
  // The folder a runtime's launch makes; the grant only ever writes into it.
  mkdirSync(runtimeDirectory(second.home, second.launch.identity.runtime_id), {
    recursive: true,
    mode: 0o700,
  });
  expect(
    await writePeerRoute(
      second.home,
      second.launch.identity.runtime_id,
      {
        version: 1,
        url: 'http://127.0.0.1:40500',
        token,
        reply,
        scope: 'caller',
      },
      { current: () => true },
    ),
  ).toBe('written');
  const granted = await environment(second);
  expect(Object.keys(granted).sort()).toEqual(Object.keys(plain).sort());
  const values = JSON.stringify(granted);
  expect(values).not.toContain(token);
  expect(values).not.toContain(reply);
  expect(Object.keys(granted).filter((key) => key.toUpperCase().includes('PEER_ROUTE'))).toEqual(
    [],
  );
});

// Windows: skipped, as launcher.test.ts and history/launch-unchanged.test.ts
// skip every launch that reaches its injected dispatch: the fixture launches
// through the launchd kind, which has no Windows path. The two checks above
// run on every system.
it.skipIf(process.platform === 'win32')(
  'writes the same, fixed launch record with peer control off as with it on, and the launched runtime minting its own grant leaves that record unchanged',
  async () => {
    const records: RuntimeLaunch[] = [];
    let failure: unknown = undefined;
    const w = peerGrantWorld();
    worlds.push(w);
    w.controller.release();
    const connections = new RuntimeConnections(
      w.home,
      w.runtimes,
      {
        connected: (id, client) => w.reconciler.attach(id, client),
        missing: (id) => w.reconciler.retire(id),
      },
      acquireRuntimeController(w.home),
    );
    const provider = {
      id: 'runtime-test',
      config_dir: w.home,
      mode: 'interactive' as const,
      skip_permissions: false,
    };
    /**
     * One launch through the real launcher. Its injected dispatch reads the
     * record the launcher wrote, runs `dispatched` while the runtime's binding
     * is live, then closes the launcher so the unconfirmed launch ends at once
     * instead of waiting out its deadline (as launcher.test.ts does).
     */
    const launchOnce = async (
      dispatched: (runtimeId: string, launchPath: string) => Promise<void>,
    ): Promise<void> => {
      const run = vi.fn<CompilationCommandRunner>(async (command) => {
        const launchPath = join(dirname(command.args[2]!), 'launch.json');
        const launch = runtimeLaunchSchema.parse(JSON.parse(readFileSync(launchPath, 'utf8')));
        records.push(launch);
        try {
          await dispatched(launch.identity.runtime_id, launchPath);
        } catch (error) {
          // The launcher treats a throwing dispatch as uncertain: keep the failure for the test.
          failure ??= error;
        }
        void launcher.close();
        return { exitCode: 0, stdout: '', stderr: '' };
      });
      const launcher = new RuntimeLauncher(
        {
          ...w,
          connections,
          projects: new ProjectStore(w.db),
          environment: { HOME: w.home, PATH: '/usr/bin:/bin' },
        },
        {
          kind: 'launchd',
          nodePath: process.execPath,
          entryPath: join(bundleDir, 'puddler.mjs'),
          releasePath: bundleDir,
          build: 'runtime-test',
          run,
        },
      );
      // A further placement of the fixture's project, account and worktree.
      const placement = w.sessions.create({ ...w.session, id: randomUUID() }).id;
      try {
        await expect(
          launcher.launch(placement, () => w.record.main, { provider }),
        ).rejects.toMatchObject({ code: 'runtime_launch_unconfirmed' });
        expect(run).toHaveBeenCalledOnce();
      } finally {
        await launcher.close();
      }
      if (failure !== undefined) throw failure;
    };
    try {
      w.profiles.patchSettings(w.profile.id, { peerControl: false });
      await launchOnce(async (runtimeId) => {
        w.grants.attached(runtimeId);
        await w.grants.settled();
        expect(w.route(runtimeId)).toBeNull();
      });
      expect(w.grants.size().grants).toBe(0);
      w.profiles.patchSettings(w.profile.id, { peerControl: true });
      let token: string | undefined;
      await launchOnce(async (runtimeId, launchPath) => {
        const before = readFileSync(launchPath);
        // No owner starts here, so pin the peer helper the way an owner's start does
        // (rule 5). The pinned-helper record is the owner's, never the launch record.
        atomicPrivateJson(join(dirname(launchPath), 'assets.json'), {
          format: 1,
          node_path: realpathSync(process.execPath),
          files: { [PEER_HELPER_ASSET]: 'a'.repeat(64) },
        });
        // The launched runtime itself attaches and mints, then rotates.
        const route = await w.attach(runtimeId);
        expect(route?.scope).toBe('caller');
        expect(w.grants.lookup(route!.token)?.runtimeId).toBe(runtimeId);
        const rotated = await w.attach(runtimeId);
        expect(rotated!.token).not.toBe(route!.token);
        token = rotated!.token;
        expect(readFileSync(launchPath).equals(before)).toBe(true);
        expect(before.toString('utf8')).not.toContain(route!.token);
      });
      expect(token).toBeDefined();
      expect(records).toHaveLength(2);
      expect(withoutPerLaunch(records[1]!)).toEqual(withoutPerLaunch(records[0]!));
      for (const record of records) {
        expect(Object.keys(record).sort()).toEqual(LAUNCH_KEYS);
        expect(Object.keys(record.environment ?? {}).sort()).toEqual(ENVIRONMENT_KEYS);
        expect(Object.keys(record.main.env ?? {}).sort()).toEqual(MAIN_ENV_KEYS);
        expect(JSON.stringify(record)).not.toContain(token!);
      }
    } finally {
      await connections.close();
    }
  },
);

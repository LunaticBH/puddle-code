import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostInspection } from '@puddle/shared';
import {
  acquireWindowsInstallLock,
  readSelector,
  windowsInstallLayout,
  type SupervisorServiceAnswer,
} from '@puddle/shared/node/platform';
import { installWindowsDaemon, selectedBy } from '../../src/lib/installation/windows/install.js';
import {
  upgradeWindowsDaemon,
  windowsUpgradeSteps,
  type WindowsUpgradeOptions,
  type WindowsUpgradeSeams,
} from '../../src/lib/installation/windows/upgrade-steps.js';
import { CliError, silentLogger } from '../../src/lib/types.js';
import { fakeWindowsSmoke, noWindowsTasks, windowsArchive } from '../helpers/windows-archive.js';

import { versionFixture } from '../../../shared/test/helpers/version.js';
/**
 * The quiescent Windows daemon upgrade (stage 4 plan, S4-12) with its real
 * steps in temporary homes: the S4-9 installer puts release 1.0.0 in place,
 * then the upgrade stages 2.0.0 under the real install lock, writes its
 * receipt and moves the junction selectors. The daemon, its supervisor and
 * the host pipe are a fake world held by the test, so nothing is started:
 * `start` and `stop-daemon` only flip its state. The supervision seam keeps
 * Task Scheduler out, and an injected PowerShell runner fails the test if
 * anything asks. Windows only, since the lock and the junctions exist only
 * there.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const env = { ...process.env, PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' };
const proof = 'b'.repeat(64);

/** The daemon, its supervisor and their owners, as the upgrade's seams see them. */
interface World {
  running: boolean;
  version: string;
  liveSessions: number;
  owners: number;
  stopOutcome: 'accepted' | 'refused';
  starts: number;
  stops: number;
  startWorks: boolean;
}

function answer(world: World, outcome?: 'accepted' | 'refused'): SupervisorServiceAnswer {
  const service = {
    state: world.running ? 'running' : 'stopped',
    pid: world.running ? 10 : null,
    created_at_ms: world.running ? 1 : null,
    restarts: 0,
    given_up: false,
  } as const;
  return {
    kind: 'proven',
    reply: {
      t: 'supervisor',
      v: 2,
      proof,
      pid: 9,
      created_at_ms: 1,
      stopping: false,
      contained: false,
      runtimes: Array.from({ length: world.owners }, (_, index) => ({
        runtime_id: `00000000-0000-4000-8000-00000000000${index}`,
        pid: 100 + index,
        created_at_ms: 1,
        state: 'running' as const,
      })),
      ...(outcome !== undefined ? { outcome } : {}),
      daemon: service,
      connector: { ...service, state: 'stopped', pid: null, created_at_ms: null },
    },
  };
}

function seams(world: World): WindowsUpgradeSeams {
  return {
    pe: () => 'x64',
    smoke: fakeWindowsSmoke,
    hostArch: async () => 'x64',
    tasks: noWindowsTasks,
    lockAttempts: 2,
    readyMs: 300,
    stopMs: 300,
    probeHost: async () => (world.running ? 'proven' : 'absent'),
    inspect: async () =>
      world.running
        ? ({
            t: 'inspection',
            port: 7434,
            version: versionFixture({ version: world.version }),
            liveSessions: world.liveSessions,
          } as HostInspection)
        : null,
    supervisorV2: async (_home, t) => {
      if (t === 'stop-daemon') {
        world.stops++;
        if (world.stopOutcome === 'refused') return answer(world, 'refused');
        world.running = false;
        return answer(world, 'accepted');
      }
      return answer(world);
    },
    startDaemon: async (_home, selected) => {
      world.starts++;
      if (!world.startWorks) throw new Error('lost reply');
      world.running = true;
      world.version = /\\versions\\([^~\\]+)~/.exec(selected.path)?.[1] ?? '';
    },
  };
}

async function installed(
  options: { databaseSchema?: number; owners?: number; liveSessions?: number } = {},
) {
  const home = join(temp('puddle-win-upgrade-home-'), 'home');
  const a = await windowsArchive(temp('puddle-win-archive-'), '1.0.0', { databaseSchema: 40 });
  await installWindowsDaemon({
    home,
    tarball: a.zip,
    noStart: true,
    logger: silentLogger,
    env,
    seams: {
      pe: () => 'x64',
      smoke: fakeWindowsSmoke,
      hostArch: async () => 'x64',
      tasks: noWindowsTasks,
    },
  });
  const world: World = {
    running: true,
    version: '1.0.0',
    liveSessions: options.liveSessions ?? 0,
    owners: options.owners ?? 0,
    stopOutcome: 'accepted',
    starts: 0,
    stops: 0,
    startWorks: true,
  };
  return { home, world, before: snapshot(home) };
}

function snapshot(home: string) {
  return {
    current: readSelector(home, 'current').name,
    runtime: readSelector(home, 'runtime-current').name,
    generations: readdirSync(join(home, 'bin', 'versions')).sort(),
  };
}

async function candidate(
  version = '2.0.0',
  options: { databaseSchema?: number; manifestRuntime?: string } = {},
) {
  return windowsArchive(temp('puddle-win-archive-'), version, {
    databaseSchema: 40,
    ...options,
  });
}

function upgrade(
  home: string,
  world: World,
  zip: string,
  extra: Partial<WindowsUpgradeOptions> = {},
) {
  return upgradeWindowsDaemon({
    home,
    tarball: zip,
    logger: silentLogger,
    env,
    seams: seams(world),
    ...extra,
  });
}

async function refused(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(CliError);
  return error as CliError;
}

const staging = (home: string) => {
  try {
    return readdirSync(join(home, 'cache', 'install'));
  } catch {
    return [];
  }
};

/** A database file whose header names `version`, as SQLite writes it. */
function database(home: string, version: number): void {
  const header = Buffer.alloc(100);
  header.write('SQLite format 3\0', 0, 'latin1');
  header.writeUInt32BE(version, 60);
  writeFileSync(join(home, 'puddle.db'), header);
}

describe.runIf(process.platform === 'win32')('a quiescent Windows daemon upgrade', () => {
  it('moves both selectors to a fresh generation, keeps the old one and starts once', async () => {
    const { home, world, before } = await installed();
    const b = await candidate();
    await expect(upgrade(home, world, b.zip)).resolves.toMatchObject({
      outcome: 'upgraded',
      from: '1.0.0',
      to: '2.0.0',
    });
    const after = snapshot(home);
    expect(after.current).toMatch(/^2\.0\.0~/);
    expect(after.runtime).toBe(after.current);
    expect(after.generations).toEqual([...before.generations, after.current].sort());
    expect(existsSync(join(home, 'bin', 'versions', before.current, 'VERSION'))).toBe(true);
    expect(existsSync(join(home, 'bin', 'versions', after.current, '.puddle-stage.json'))).toBe(
      true,
    );
    expect(world).toMatchObject({ running: true, version: '2.0.0', starts: 1, stops: 1 });
    expect(staging(home)).toEqual([]);
    expect(readdirSync(home)).not.toContain('updates');
  });

  it('keeps the runtime default when the release keeps an older runtime that is selected', async () => {
    const { home, world, before } = await installed();
    const b = await candidate('2.0.0', { manifestRuntime: '1.0.0' });
    await upgrade(home, world, b.zip);
    const after = snapshot(home);
    expect(after.current).toMatch(/^2\.0\.0~/);
    expect(after.runtime).toBe(before.runtime);
  });

  it.each([
    ['a running owner', { owners: 1 }],
    ['a live session', { liveSessions: 1 }],
  ])('refuses %s and changes nothing', async (_name, options) => {
    const { home, world, before } = await installed(options);
    const b = await candidate();
    const error = await refused(upgrade(home, world, b.zip));
    expect(error.code).toBe('upgrade_failed');
    expect(error.message).toMatch(/needs a host with no live work/);
    expect(snapshot(home)).toEqual(before);
    expect(staging(home)).toEqual([]);
    expect(world).toMatchObject({ running: true, starts: 0, stops: 0 });
  });

  it('refuses a candidate below the database schema before the stop, removing its stage', async () => {
    const { home, world, before } = await installed();
    database(home, 41);
    const b = await candidate();
    const error = await refused(upgrade(home, world, b.zip));
    expect(error.message).toContain('database is at schema 41');
    expect(snapshot(home)).toEqual(before);
    expect(staging(home)).toEqual([]);
    expect(world).toMatchObject({ running: true, starts: 0, stops: 0 });
  });

  it('never takes a refused stop as quiescence', async () => {
    const { home, world, before } = await installed();
    world.stopOutcome = 'refused';
    const b = await candidate();
    const error = await refused(upgrade(home, world, b.zip));
    expect(error.message).toContain('still runs after being stopped');
    expect(snapshot(home)).toEqual(before);
    expect(world).toMatchObject({ starts: 0, stops: 1 });
  });

  it('selects and starts once, and leaves an uncertain start to inspection', async () => {
    const { home, world, before } = await installed();
    world.startWorks = false;
    const b = await candidate();
    const error = await refused(upgrade(home, world, b.zip));
    expect(error.code).toBe('daemon_start_timeout');
    expect(error.hint).toContain(`bin\\versions\\${before.current}`);
    expect(snapshot(home).current).toMatch(/^2\.0\.0~/);
    expect(world).toMatchObject({ running: false, starts: 1, stops: 1 });
  });

  it('refuses while another installation holds the lock, before staging', async () => {
    const { home, world, before } = await installed();
    const lock = acquireWindowsInstallLock(home);
    try {
      const b = await candidate();
      const error = await refused(upgrade(home, world, b.zip));
      expect(error.code).toBe('already_running');
    } finally {
      lock.release();
    }
    expect(snapshot(home)).toEqual(before);
    expect(world).toMatchObject({ starts: 0, stops: 0 });
  });

  it.each([
    ['a removal record', ['installation', 'removal', 'services.json']],
    ['a pending restoration', ['installation', 'removal', 'restore.json']],
    ['a host update record', ['updates', 'operations.json']],
  ])('refuses %s before anything else', async (_name, record) => {
    const { home, world, before } = await installed();
    mkdirSync(join(home, ...record.slice(0, -1)), { recursive: true });
    writeFileSync(join(home, ...record), '{}');
    const b = await candidate();
    await refused(upgrade(home, world, b.zip));
    expect(snapshot(home)).toEqual(before);
    expect(world).toMatchObject({ starts: 0, stops: 0 });
  });

  it('refuses an installation that did not finish', async () => {
    const { home, world } = await installed();
    rmSync(join(home, 'supervisor'));
    const b = await candidate();
    const error = await refused(upgrade(home, world, b.zip));
    expect(error.message).toContain('did not finish');
  });

  it('releases the install lock when its fence recheck refuses', async () => {
    const { home, world } = await installed();
    const steps = windowsUpgradeSteps({ home, version: '2.0.0', env, seams: seams(world) });
    mkdirSync(join(home, 'updates'), { recursive: true });
    writeFileSync(join(home, 'updates', 'operations.json'), '{}');
    expect(() => steps.lock()).toThrow(/host update record/);
    // Free again at once: a long-lived caller must not keep it.
    acquireWindowsInstallLock(home, { attempts: 1 }).release();
  });

  it('rejects the start, rather than throwing, when the daemon selector cannot be read', async () => {
    const { home, world } = await installed();
    const steps = windowsUpgradeSteps({ home, version: '2.0.0', env, seams: seams(world) });
    rmdirSync(windowsInstallLayout(home).current);
    let started: Promise<void> | undefined;
    expect(() => {
      started = steps.start();
    }).not.toThrow();
    await expect(started).rejects.toThrow(/selects no release/);
    expect(world.starts).toBe(0);
  });

  it('keeps a generation when a selector cannot be read as absent or invalid', async () => {
    const { home, before } = await installed();
    const layout = windowsInstallLayout(home);
    // A fixed-version tree, as an earlier Windows port selected it: the
    // selector reads as legacy, not as naming nothing.
    const legacy = join(layout.versions, '0.9.0');
    mkdirSync(legacy);
    rmdirSync(layout.runtimeCurrent);
    rmdirSync(layout.current);
    symlinkSync(legacy, layout.current, 'junction');
    const other = join(layout.versions, before.current);
    expect(selectedBy(layout, other)).toBe(true);
    // Settled absent selectors name nothing, so an unnamed tree may go.
    rmdirSync(layout.current);
    expect(selectedBy(layout, other)).toBe(false);
  });
});

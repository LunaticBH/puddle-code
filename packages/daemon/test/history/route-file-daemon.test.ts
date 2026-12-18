import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { withRemovalRuntimes } from '../../src/host/removal/controller.js';
import { HISTORY_ROUTE_FILE, historyRouteSchema } from '../../src/history/route-file.js';
import { readRuntimeJson } from '../../src/runtime/ownership/storage.js';
import { runtimeDatabase } from '../helpers/runtime-database.js';
import { launchOwner, stopFixtureProcess, waitForOwner } from '../helpers/runtime-fixture.js';

/**
 * The route file through real daemon starts (memory and history M12a, brief
 * section 15): a fixture owner on an isolated home, adopted by the fixture
 * daemon, whose adapter for `runtime-test` declares the skill when the home
 * holds `test-history-skill-adapter`. Every process started here is stopped here.
 */
type Fixture = ReturnType<typeof runtimeDatabase>;

async function until(check: () => boolean, message: string, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function startFixtureDaemon(f: Fixture) {
  rmSync(join(f.home, 'test-daemon-ready.json'), { force: true });
  const daemon = launchOwner(f.home, f.binding.runtime_id, 'daemon-owner.mjs');
  let port = 0;
  await until(() => {
    if (daemon.child.exitCode !== null) throw new Error(`Daemon exited: ${daemon.errors()}`);
    try {
      port = (readRuntimeJson(join(f.home, 'test-daemon-ready.json')) as { port: number }).port;
      return true;
    } catch {
      return false;
    }
  }, 'Daemon did not become ready');
  return { daemon, port };
}

async function stopDaemon(daemon: ReturnType<typeof launchOwner>) {
  const stopped = once(daemon.child, 'exit');
  // SIGTERM on POSIX; a `stop` line on its stdin on Windows.
  await stopFixtureProcess(daemon.child);
  expect((await stopped)[0]).toBe(0);
}

async function withOwner(test: (f: Fixture, route: string, launch: Buffer) => Promise<void>) {
  const f = runtimeDatabase('interactive');
  const owner = launchOwner(f.home, f.binding.runtime_id, 'provider-owner.mjs');
  try {
    await waitForOwner(owner, f.directory);
    // The daemon takes the controller claim; the test holds no other.
    f.controller.release();
    writeFileSync(join(f.home, 'test-history-skill-adapter'), '');
    const launch = readFileSync(join(f.directory, 'launch.json'));
    await test(f, join(f.directory, HISTORY_ROUTE_FILE), launch);
    expect(owner.child.exitCode).toBeNull();
  } finally {
    if (owner.child.exitCode === null) await stopFixtureProcess(owner.child);
    await f.reconciler.close();
    f.db.close();
  }
}

const readRoute = (path: string) =>
  historyRouteSchema.parse(JSON.parse(readFileSync(path, 'utf8')));

it(
  'writes the route after the daemon listens, keeps it through a stop, rotates it on the next start and leaves it to offline removal',
  () =>
    withOwner(async (f, path, launch) => {
      const first = await startFixtureDaemon(f);
      await vi.waitFor(() => expect(readRoute(path).url).toBe(`http://127.0.0.1:${first.port}`), {
        timeout: 5_000,
        interval: 25,
      });
      const written = readFileSync(path);
      // The grant never touches the launch record.
      expect(readFileSync(join(f.directory, 'launch.json')).equals(launch)).toBe(true);
      await stopDaemon(first.daemon);
      expect(readFileSync(path).equals(written)).toBe(true);

      const second = await startFixtureDaemon(f);
      await vi.waitFor(
        () => {
          const route = readRoute(path);
          expect(route.url).toBe(`http://127.0.0.1:${second.port}`);
          expect(route.token).not.toBe(JSON.parse(written.toString('utf8')).token);
        },
        { timeout: 5_000, interval: 25 },
      );
      const rotated = readFileSync(path);
      expect(readFileSync(join(f.directory, 'launch.json')).equals(launch)).toBe(true);
      await stopDaemon(second.daemon);

      // The offline removal phase adopts the same owner and mints nothing.
      // Windows: skipped. The removal guard requires the private home ACL a
      // Puddle-created home has, which this temporary home lacks, so the
      // offline phase refuses before adopting anything (as the Linux-only
      // host/removal/runtimes-process.test.ts does). It passes no grant store
      // on every system.
      if (process.platform !== 'win32') {
        await withRemovalRuntimes(f.home, async (offline) => {
          expect((await offline.review(() => true)).owners.length).toBeGreaterThan(0);
        });
        expect(readFileSync(path).equals(rotated)).toBe(true);
      }
    }),
  120_000,
);

it(
  'writes no route when the profile turned the setting off before the daemon started',
  () =>
    withOwner(async (f, path) => {
      f.profiles.patchSettings(f.profile.id, { historySkill: false });
      // A route file an earlier daemon left, with a synthetic dead token. A
      // check that finds the setting off removes it, and one that finds it on
      // replaces it, so its removal is positive evidence that the daemon
      // adopted the owner, ran the check and refused the grant. The first case
      // shows the same fixture writes a route when the setting is on.
      const stale = historyRouteSchema.parse({
        version: 1,
        url: 'http://127.0.0.1:9',
        token: `ph_${'0'.repeat(64)}`,
        reply: `phr_${'0'.repeat(64)}`,
      });
      writeFileSync(path, `${JSON.stringify(stale)}\n`, { mode: 0o600 });
      const { daemon } = await startFixtureDaemon(f);
      await vi.waitFor(() => expect(existsSync(path)).toBe(false), {
        timeout: 5_000,
        interval: 25,
      });
      await stopDaemon(daemon);
      expect(existsSync(path)).toBe(false);
    }),
  120_000,
);

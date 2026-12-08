import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { SupervisorResponseV2 } from '@puddle/shared';
import { findExecutable, supervisorServiceRequest } from '@puddle/shared/node/platform';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import { bundleDir } from '../../helpers/runtime-fixture.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { sh } from '../../helpers/git-fixtures.js';
import { waitUntil } from '../../helpers/process-trees.js';
import { buildWindowsHostUpdateEntry } from '../../helpers/host-update-entry.js';
import { compilePuddleHidden, HIDDEN_IMAGE } from '../../../scripts/build-puddle-hidden.mjs';
import {
  removeJobHost,
  stopSupervisors,
  supervisorEnvironment,
  supervisorLog,
} from '../../helpers/windows-supervisor-fixture.js';

/**
 * `host-update.mjs --start-daemon` on a Windows home (stage 4 plan, S4-8),
 * run from a release laid out as an installer lays it, in a temporary home,
 * with the supervision test seam `PUDDLE_TEST_WINDOWS_SUPERVISION=session`:
 * Task Scheduler and WMI are refused without being asked, so the start falls
 * through to a detached supervisor. No scheduled task is registered and
 * nothing goes through WMI.
 *
 * The release holds this run's node.exe as `bin\node.exe`, the real
 * host-update.mjs built for Windows, a `windows-supervisor.mjs` that runs the
 * runtime fixture's bundled supervisor, and a `puddled.mjs` that runs its
 * test daemon (as in supervised-daemon-windows.test.ts). The first start
 * finds no supervisor and starts one, which starts the daemon; a start while
 * it runs is refused; after `stop-daemon` the next start sends one
 * `start-daemon` to the resident supervisor. One opt-in case
 * (`PUDDLE_TEST_WINDOWS_WMI=1`, mode `wmi`) starts it through real WMI instead.
 */
describe.runIf(process.platform === 'win32')('--start-daemon on a Windows home', () => {
  const homes: string[] = [];

  afterEach(async () => {
    // A supervisor's shutdown stops its daemon; this test starts no owner.
    await stopSupervisors(homes.splice(0));
  });
  afterAll(() => removeJobHost());

  async function release() {
    const f = runtimeDatabase();
    f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
      f.sessions.setStatus(f.session.id, 'exited'),
    );
    sh(f.home, 'init', '-b', 'main');
    mkdirSync(join(f.home, 'source'));
    f.controller.release();
    const generation = join(f.home, 'bin', 'versions', '0.0.0-test~s48');
    const { entry, node } = await buildWindowsHostUpdateEntry(generation);
    writeFileSync(
      join(generation, 'daemon', 'puddled.mjs'),
      [
        "process.argv.splice(2, process.argv.length, '--home', process.env.PUDDLE_HOME, '--runtime', 'daemon');",
        `await import(${JSON.stringify(pathToFileURL(join(bundleDir, 'daemon-owner.mjs')).href)});`,
        '',
      ].join('\n'),
    );
    // The supervisor reads --home from its own arguments.
    writeFileSync(
      join(generation, 'daemon', 'windows-supervisor.mjs'),
      `await import(${JSON.stringify(pathToFileURL(join(bundleDir, 'supervisor.mjs')).href)});\n`,
    );
    symlinkSync(generation, join(f.home, 'bin', 'current'), 'junction');
    writeFileSync(join(f.home, 'supervisor'), 'detached', { mode: 0o600 });
    homes.push(f.home);
    return { home: f.home, entry, node };
  }

  function environment(mode: 'session' | 'wmi' = 'session'): NodeJS.ProcessEnv {
    const env = supervisorEnvironment();
    const git = findExecutable('git.exe', { platform: 'win32' });
    if (!git) throw new Error('git is not on Path');
    return {
      ...env,
      PATH: `${env.PATH};${dirname(git)}`,
      PUDDLE_TEST_WINDOWS_SUPERVISION: mode,
    };
  }

  async function startDaemon(
    r: Awaited<ReturnType<typeof release>>,
    mode: 'session' | 'wmi' = 'session',
  ) {
    return promisify(execFile)(r.node, [r.entry, '--home', r.home, '--start-daemon'], {
      env: environment(mode),
      windowsHide: true,
      timeout: 120_000,
    });
  }

  async function services(home: string): Promise<SupervisorResponseV2> {
    const answer = await supervisorServiceRequest(home, 'daemon', { timeoutMs: 30_000 });
    if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor')
      throw new Error(`supervisor daemon: ${JSON.stringify(answer)} ${supervisorLog(home)}`);
    return answer.reply;
  }

  function daemonLog(home: string): string {
    try {
      return readFileSync(join(home, 'logs', 'puddled.out.log'), 'utf8').slice(-4096);
    } catch {
      return '(no daemon log)';
    }
  }

  /** Until the supervised daemon with a pid other than `previous` serves and is ready. */
  async function daemonReady(home: string, previous?: number): Promise<number> {
    let pid = 0;
    await waitUntil(
      async () => {
        const daemon = (await services(home)).daemon;
        if (daemon.state !== 'running' || daemon.pid === null || daemon.pid === previous)
          return false;
        try {
          const ready = readRuntimeJson(join(home, 'test-daemon-ready.json')) as { pid: number };
          pid = ready.pid;
        } catch {
          return false;
        }
        return pid === daemon.pid;
      },
      90_000,
      'the supervised daemon',
    ).catch((error: Error) => {
      throw new Error(`${error.message}: ${supervisorLog(home)} ${daemonLog(home)}`);
    });
    return pid;
  }

  it('starts the supervisor, refuses a running daemon and restarts a stopped one once', async () => {
    const r = await release();
    // No supervisor: the start falls through the refused task and WMI to a detached one.
    await startDaemon(r).catch((error: { stderr?: string }) => {
      throw new Error(`first start: ${error.stderr ?? String(error)} ${supervisorLog(r.home)}`);
    });
    const first = await daemonReady(r.home);
    expect(supervisorLog(r.home)).toContain('puddled');

    // A daemon that runs is not positively stopped: nothing is started beside it.
    await expect(startDaemon(r)).rejects.toMatchObject({
      code: 1,
      stderr: 'The selected daemon could not be started\n',
    });
    expect((await services(r.home)).daemon).toMatchObject({ state: 'running', pid: first });

    const stopped = await supervisorServiceRequest(r.home, 'stop-daemon', { timeoutMs: 60_000 });
    expect(stopped, supervisorLog(r.home)).toMatchObject({
      kind: 'proven',
      reply: { outcome: 'accepted', daemon: { state: 'stopped' } },
    });
    // The resident supervisor reports it stopped: one start-daemon starts it again.
    const supervisorPid = (await services(r.home)).pid;
    await startDaemon(r);
    const second = await daemonReady(r.home, first);
    expect(second).not.toBe(first);
    expect((await services(r.home)).pid).toBe(supervisorPid);
  }, 300_000);

  // Opt-in, never run by the gates: WMI creates the supervisor through the
  // release's real puddle-hidden.exe, outside this run's jobs. Task Scheduler
  // is still refused without being asked. The supervisor is stopped through
  // its pipe afterwards, like every other one here.
  it.skipIf(process.env.PUDDLE_TEST_WINDOWS_WMI !== '1')(
    'starts the supervisor through WMI and puddle-hidden.exe (opt-in)',
    async () => {
      const r = await release();
      compilePuddleHidden(join(r.home, 'bin', 'current', 'bin', HIDDEN_IMAGE));
      await startDaemon(r, 'wmi').catch((error: { stderr?: string }) => {
        throw new Error(`wmi start: ${error.stderr ?? String(error)} ${supervisorLog(r.home)}`);
      });
      await daemonReady(r.home);
      expect(supervisorLog(r.home)).toContain('puddled');
    },
    300_000,
  );

  it('refuses the worker modes and removal actions with their fixed messages', async () => {
    const r = await release();
    const run = (args: string[]) =>
      promisify(execFile)(r.node, [r.entry, ...args], {
        env: environment(),
        windowsHide: true,
        timeout: 60_000,
      });
    await expect(
      run(['--home', r.home, '--operation', '00000000-0000-4000-8000-000000000000']),
    ).rejects.toMatchObject({
      code: 1,
      stderr: 'Managed host update workers are not available on Windows hosts\n',
    });
    await expect(run(['--home', r.home, '--prepare-purge', 'x'])).rejects.toMatchObject({
      code: 1,
      stderr: 'Purging a removed host is not available on Windows hosts; its data is kept\n',
    });
    expect((await run(['--version'])).stdout).toBe('puddle host updater 0.4.0\n');
  }, 120_000);
});

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  frontendShutdownProgressSchema,
  frontendShutdownReviewSchema,
  frontendStatusSchema,
  type FrontendShutdownProgress,
  type FrontendShutdownReview,
} from '@puddle/shared';
import {
  findExecutable,
  isPidAlive,
  listWindowsProcesses,
  stopWindowsSupervisor,
  supervisorRequest,
  supervisorServiceRequest,
  supervisorTaskName,
} from '@puddle/shared/node/platform';
import { acquireHostClaim, HostClaimBusy } from '../../daemon/src/security/claims.js';
import { probeHostPipe } from '../src/lib/installation/windows/pipes.js';
import { findFreePort } from '../src/lib/transport/net.js';
import {
  endJobHostRun,
  builtCliProcesses,
  endProcesses,
  finishJobHostRun,
  jobHostLeftovers,
  recordedFrontends,
  startUnderJobHost,
  type JobHostRun,
} from './helpers/windows-runs.js';
// The stage 2 test job host (packages/daemon/test/helpers/job-host.cs), compiled here.
import { compileConptyHelper } from '../../daemon/scripts/build-conpty-helper.mjs';

/**
 * Shut down on this Windows machine end to end (shutdown plan P5c), on the harness of
 * windows-local.test.ts: the built CLI and the development zip, a temporary home with a
 * sanitised environment, and the supervision seam `PUDDLE_TEST_WINDOWS_SUPERVISION=session`,
 * which refuses Task Scheduler and WMI without asking them. The installer therefore writes the
 * marker `detached` and starts a detached hidden supervisor, so the review says
 * `windows_start: launch`. Every CLI runs hidden under the stage 2 job host in a job that
 * allows breakaway.
 *
 * The run launches a frontend, creates one terminal session, shuts Puddle down through
 * `/frontend/shutdown`, checks what the helper's journal, the pipes, the controller claim and
 * the process table say, starts Puddle again through `/frontend/refresh` and shuts it down a
 * second time. Each Shut down must end the daemon by its own close: the supervisor's log may
 * not say it ended the daemon by its handle. A passing run stops nothing by a pid: the
 * frontend through `puddle kill` (its launcher pipe), everything else through Shut down.
 *
 * Teardown always runs in full, and from its start no test step starts another command. Only
 * after a failure does a supervisor still answer. Teardown then asks its `stop-runtime` verb
 * for each running owner (the supervisor ends one that outlives its grace by the handle it
 * holds). Whatever happened, it then asks for the daemon's stop and calls the repository's
 * `stopWindowsSupervisor`, which asks the supervisor to shut down and, after its grace, ends it
 * by pid only when its command line names this scratch home. A command still running is ended
 * with its whole tree: the job host by the handle the test holds, its CLI and their
 * descendants by pid and creation time from one process table. The launcher record is read
 * again after that: a frontend a refresh brought up late is stopped through Puddle as well.
 * Last, it lists what is left: anything naming the scratch directory, anything still below a
 * job host the test started, every frontend a launcher record named when its command line
 * names this build's CLI, and any process of this build's CLI started since the suite began (a
 * detached refresh and its frontend, whose parents have exited). It ends each by pid and
 * creation time. When anything was left, it stops through Puddle and lists once more, since an
 * ended frontend may have started a supervisor late. Then it asserts both lists were empty, so
 * a failed run leaves nothing behind and still fails.
 *
 * Besides the processes Shut down concerns, the test runs hidden and read-only: Windows
 * PowerShell for the process table (a `Win32_Process` CIM read, the shared worker of
 * `listWindowsProcesses`) and for `Get-ScheduledTask`, and `git init` in the scratch
 * repository with the sanitised environment.
 */
const windows = process.platform === 'win32';
const root = resolve(__dirname, '../../..');
const cli = join(root, 'packages', 'cli', 'dist', 'index.js');

function developmentZip(): string | undefined {
  const named = process.env.PUDDLE_TEST_WINDOWS_ZIP;
  if (named) return named;
  const dir = join(root, 'dist-release');
  if (!existsSync(dir)) return undefined;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const zip = readdirSync(dir).find((name) =>
    new RegExp(`^puddled-v.+-win32-${arch}\\.zip$`).test(name),
  );
  return zip === undefined ? undefined : join(dir, zip);
}

interface WindowsJournal {
  format: number;
  connector: unknown;
  daemon: unknown;
  windows: {
    marker: string;
    supervisor: { pid: number; created_at_ms: number };
    daemon: { pid: number; created_at_ms: number };
    connector_supervised: boolean;
  };
  actions: { action: string; state: string }[];
}

describe.runIf(windows)('Shut down on this Windows machine', () => {
  let scratch: string;
  let home: string;
  let jobHost: string;
  let zip: string;
  const runs: JobHostRun[] = [];
  /** Set when teardown begins: no test step starts a command after it. */
  let aborted = false;
  /** Before anything of this suite started: what runs this build's CLI since then is its own. */
  let suiteStartedAtMs = Date.now();

  beforeAll(() => {
    suiteStartedAtMs = Date.now();
    const found = developmentZip();
    if (found === undefined || !existsSync(cli))
      throw new Error(
        'build the CLI (pnpm build) and the development zip (node scripts/build-tarball.mjs ' +
          '--development-node <node.exe>) first, or name a zip in PUDDLE_TEST_WINDOWS_ZIP',
      );
    zip = found;
    // The on-disk spelling of the temporary directory: the supervision seam
    // compares the home with os.tmpdir() in that spelling.
    scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-win-shutdown-')));
    home = join(scratch, 'home');
    mkdirSync(join(scratch, 'profile', 'AppData', 'Roaming'), { recursive: true });
    mkdirSync(join(scratch, 'profile', 'AppData', 'Local'), { recursive: true });
    jobHost = compileConptyHelper(join(scratch, 'job', 'job-host.exe'), {
      source: join(root, 'packages', 'daemon', 'test', 'helpers', 'job-host.cs'),
    }) as string;
  }, 120_000);

  // Teardown's bounded waits add up to about 480 s at worst, only after a failure. One pass
  // through Puddle takes at most about 121 s: `kill --all` 30 s, the supervisor status 5 s,
  // `stop-runtime` 20 s per running owner (one here), `stop-daemon` 30 s and
  // stopWindowsSupervisor 36 s (its 30 s grace, 5 s after ending it, a 1 s status). There are at
  // most three passes (a frontend a refresh brought up late, then anything left), plus the task
  // query 30 s, up to 10 s per command still running (a handful) and the process table reads.
  afterAll(async () => {
    aborted = true;
    if (home === undefined) return;
    await teardown();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 540_000);

  /** Nothing of this run's agent session or profile: the home, a fake profile and git. */
  function environment(): NodeJS.ProcessEnv {
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const git = findExecutable('git.exe', { platform: 'win32' });
    const path = [dirname(process.execPath), join(system, 'System32')];
    if (git) path.push(dirname(git));
    const profile = join(scratch, 'profile');
    return {
      SystemRoot: system,
      windir: system,
      ComSpec: join(system, 'System32', 'cmd.exe'),
      PATH: path.join(';'),
      PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
      TEMP: process.env.TEMP ?? tmpdir(),
      TMP: process.env.TMP ?? tmpdir(),
      USERPROFILE: profile,
      HOME: profile,
      APPDATA: join(profile, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(profile, 'AppData', 'Local'),
      PUDDLE_HOME: home,
      PUDDLE_TEST_WINDOWS_SUPERVISION: 'session',
    };
  }

  /** One hidden `puddle` command of a test step under the job host; none once teardown began. */
  function puddle(...args: string[]): JobHostRun {
    if (aborted) throw new Error(`teardown has begun: puddle ${args.join(' ')} is not started`);
    return start(args);
  }

  function start(args: string[]): JobHostRun {
    const run = startUnderJobHost(jobHost, process.execPath, [cli, ...args], environment());
    runs.push(run);
    return run;
  }

  /** A command that ends by itself, with its exit code and output (its tree ended after 180 s). */
  function command(...args: string[]): Promise<{ code: number | null; output: string }> {
    return finishJobHostRun(puddle(...args), 180_000);
  }

  async function until<T>(
    read: () => T | Promise<T>,
    accept: (value: T) => boolean,
    // A function reads the output when the wait ends, not when it starts.
    what: string | (() => string),
    ms = 180_000,
  ): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (accept(value)) return value;
      if (Date.now() > deadline)
        throw new Error(`${typeof what === 'function' ? what() : what} did not happen in time`);
      await new Promise((done) => setTimeout(done, 200));
    }
  }

  function invitation(text: string): { origin: string; invitation: string } | null {
    const match = /open: (http:\/\/[^/\s]+)\/#invite=(iv_[a-f0-9]{64})/.exec(text);
    return match === null ? null : { origin: match[1]!, invitation: match[2]! };
  }

  /** A browser credential from an invitation, then an authenticated request helper. */
  async function browser(origin: string, value: string) {
    const exchanged = await fetch(`${origin}/frontend/bootstrap`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ invitation: value }),
    });
    expect(exchanged.status).toBe(200);
    const credential = ((await exchanged.json()) as { credential: string }).credential;
    return (path: string, init: RequestInit = {}) =>
      fetch(origin + path, {
        ...init,
        headers: {
          origin,
          authorization: `Bearer ${credential}`,
          'content-type': 'application/json',
          ...init.headers,
        },
      });
  }

  function log(name: string): string {
    try {
      return readFileSync(join(home, 'logs', name), 'utf8').slice(-4096);
    } catch {
      return `(no ${name})`;
    }
  }

  function record(): { pid: number; origin?: string; status: string } | null {
    try {
      return JSON.parse(readFileSync(join(home, 'cockpits', 'local.json'), 'utf8')) as {
        pid: number;
        origin?: string;
        status: string;
      };
    } catch {
      return null;
    }
  }

  /** Whether no process of this home holds the daemon-controller claim. */
  function controllerFree(): boolean {
    try {
      acquireHostClaim(home, 'daemon-controller').release();
      return true;
    } catch (error) {
      if (error instanceof HostClaimBusy) return false;
      throw error;
    }
  }

  /** Whether the process this pid and creation time named has gone. */
  async function ended(target: { pid: number; created_at_ms: number }): Promise<boolean> {
    const table = await listWindowsProcesses({ fresh: true });
    return !table.some(
      (entry) => entry.pid === target.pid && entry.createdAtMs === target.created_at_ms,
    );
  }

  /** The whole of a log (it rotates only past 10 MiB), or nothing when it is absent. */
  function fullLog(name: string): string {
    try {
      return readFileSync(join(home, 'logs', name), 'utf8');
    } catch {
      return '';
    }
  }

  /** What is left of this run, stopped through Puddle first and only then by proven identity. */
  async function teardown(): Promise<void> {
    // Every frontend a launcher record named during teardown, and the pids `kill --all` was
    // already run for. A refresh still starting a frontend writes a newer record later.
    const records: { pid: number }[] = [];
    const killed = new Set<number>();
    const remember = () => {
      const recorded = record();
      if (recorded !== null && !records.some((entry) => entry.pid === recorded.pid))
        records.push(recorded);
      return recorded;
    };
    const stopThroughPuddle = async () => {
      const recorded = remember();
      if (recorded !== null && !killed.has(recorded.pid) && isPidAlive(recorded.pid, 'win32')) {
        killed.add(recorded.pid);
        await finishJobHostRun(start(['kill', '--all']), 30_000);
      }
      // Only when a step above failed does a supervisor still answer here.
      const status = await supervisorRequest(home, 'runtimes', { timeoutMs: 5000 });
      if (status.kind === 'proven' && status.reply.t === 'supervisor') {
        for (const runtime of status.reply.runtimes ?? []) {
          if (runtime.state === 'running' || runtime.state === 'starting')
            await supervisorRequest(home, 'stop-runtime', {
              runtimeId: runtime.runtime_id,
              timeoutMs: 20_000,
            }).catch(() => {});
        }
      }
      // Whatever the gate above found: a supervisor that did not answer in time may still run.
      await supervisorServiceRequest(home, 'stop-daemon', { timeoutMs: 30_000 }).catch(() => {});
      await stopWindowsSupervisor(home, { graceMs: 30_000 }).catch(() => {});
    };
    const started: JobHostRun[] = [];
    const endRuns = async () => {
      const now = runs.splice(0);
      started.push(...now);
      for (const run of now) await endJobHostRun(run);
    };
    // What is left: anything naming the scratch directory, anything still below a job host the
    // test started, every frontend a launcher record named, and any process of this build's CLI
    // started since the suite began (a detached refresh and the frontend it starts, whose
    // parents have exited, are below no job host and name no scratch path).
    const leftovers = async () => {
      remember();
      const table = await listWindowsProcesses({ fresh: true });
      return jobHostLeftovers(table, scratch, started, [
        ...recordedFrontends(table, records, cli),
        ...builtCliProcesses(table, cli, suiteStartedAtMs),
      ]);
    };

    await stopThroughPuddle();
    await endRuns();
    // The session seam must never have registered this home's logon task.
    // Read-only: Get-ScheduledTask lists, it never creates or changes one.
    const taskName = supervisorTaskName(home);
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const tasks = await promisify(execFile)(
      join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '@(Get-ScheduledTask -TaskName $env:PUDDLE_TASK_NAME -ErrorAction SilentlyContinue).Count',
      ],
      {
        windowsHide: true,
        timeout: 30_000,
        env: { ...environment(), PUDDLE_TASK_NAME: taskName },
      },
    ).then(
      ({ stdout }) => stdout.trim(),
      (error: unknown) => `(the task query failed: ${String(error)})`,
    );
    // A frontend a refresh was still bringing up may have written its record since: stop it
    // through Puddle too, before anything is ended by identity.
    const newer = remember();
    if (newer !== null && !killed.has(newer.pid) && isPidAlive(newer.pid, 'win32'))
      await stopThroughPuddle();
    await endRuns();
    const left = await leftovers();
    await endProcesses(left);
    // Once more when anything was left: a frontend ended just now may have started a supervisor
    // and a daemon after the stops above.
    const again: typeof left = [];
    if (left.length > 0) {
      await stopThroughPuddle();
      await endRuns();
      const seen = new Set(left.map((entry) => `${entry.pid}@${entry.createdAtMs}`));
      again.push(
        ...(await leftovers()).filter((entry) => !seen.has(`${entry.pid}@${entry.createdAtMs}`)),
      );
      await endProcesses(again);
    }
    // Anything a test step started while teardown ran, once more.
    await endRuns();
    expect(
      [...left, ...again].map((entry) => `${entry.name} ${entry.pid} ${entry.commandLine ?? ''}`),
    ).toEqual([]);
    expect(tasks, `a scheduled task named ${taskName}`).toBe('0');
  }

  it('shuts Puddle down, starts it through the refresh and shuts it down again', async () => {
    const port = await findFreePort();

    // Install the zip with a foreground launch, then stop that frontend over its pipe.
    const first = puddle(
      'launch',
      '--tarball',
      zip,
      '--foreground',
      '--no-browser',
      '--port',
      String(port),
    );
    await until(
      () => invitation(first.output()),
      (value) => value !== null,
      () =>
        `the first launch (${first.output()} ${log('supervisor.log')} ${log('puddled.out.log')})`,
    );
    expect(readFileSync(join(home, 'supervisor'), 'utf8').trim()).toBe('detached');
    expect((await command('kill')).code).toBe(0);
    expect(await first.exited).toBe(0);

    // A background frontend with no tarball, as the owner runs it: its refresh starts nothing
    // but the selected release.
    const background = await command('launch', '--no-browser', '--port', String(port));
    expect(background.code, background.output).toBe(0);
    const opened = invitation(background.output);
    expect(opened?.origin).toBe(`http://localhost:${port}`);
    const api = await browser(opened!.origin, opened!.invitation);
    const before = record()!;
    expect(before.status).toBe('ready');
    // The frontend by pid and creation time, read while the record names it.
    const frontend = (await listWindowsProcesses({ fresh: true })).find(
      (entry) => entry.pid === before.pid,
    );
    expect(frontend?.createdAtMs).toEqual(expect.any(Number));

    const status = async () =>
      frontendStatusSchema.parse(await (await api('/frontend/status')).json());
    expect(await status()).toMatchObject({ daemon_stop: 'windows', stopped_on_request: false });

    // One terminal session: a runtime owner with cmd.exe in ConPTY.
    const post = async (path: string, body: object) => {
      const response = await api(path, { method: 'POST', body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return (await response.json()) as Record<string, string>;
    };
    const repository = join(scratch, 'repo');
    mkdirSync(repository);
    const git = findExecutable('git.exe', { platform: 'win32' })!;
    // The sanitised environment: the real user's git configuration is never read.
    await promisify(execFile)(git, ['init', '-b', 'main', repository], {
      windowsHide: true,
      env: environment(),
    });
    const profile = await post('/api/profiles', { name: 'test' });
    const repo = await post('/api/repos', { path: repository });
    const project = await post('/api/projects', {
      name: 'fixture',
      profile_id: profile.id!,
      repo_id: repo.id!,
    });
    const session = await post('/api/sessions', { project_id: project.id!, kind: 'terminal' });
    const owner = await until(
      async () => {
        const answer = await supervisorRequest(home, 'runtimes', { timeoutMs: 10_000 });
        if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor') return undefined;
        return answer.reply.runtimes?.find((runtime) => runtime.state === 'running');
      },
      (value) => value !== undefined && value.pid !== null && value.created_at_ms !== null,
      `the terminal owner (${log('supervisor.log')})`,
      60_000,
    );
    /** The owner by pid and creation time, never by a pid alone. */
    const ownerProcess = { pid: owner!.pid!, created_at_ms: owner!.created_at_ms! };

    const shutDown = async (live: { pid: number; created_at_ms: number } | null) => {
      // A session that is still settling (its shell starting) can change the review between
      // reading it and confirming. The daemon then answers `shutdown_changed` and stops nothing,
      // and the dialog reads the review again. The test does the same, at most three times, and
      // proves each time that the owner was left running.
      let review!: FrontendShutdownReview;
      let attempt = '';
      for (let reading = 1; ; reading++) {
        const response = await api('/frontend/shutdown');
        expect(response.status, await response.clone().text()).toBe(200);
        review = frontendShutdownReviewSchema.parse(await response.json());
        expect(review).toMatchObject({
          availability: 'ready',
          daemon_stop: 'windows',
          windows_start: 'launch',
          // The daemon's own review stays as older CLIs parse it.
          supervisor: 'unknown',
          connector: 'absent',
        });
        attempt = randomUUID();
        const accepted = await api('/frontend/shutdown', {
          method: 'POST',
          body: JSON.stringify({
            review_id: review.review_id,
            fingerprint: review.fingerprint,
            attempt_id: attempt,
            consented: review.owners.filter((o) => o.working).map((o) => o.session_id),
          }),
        });
        const text = await accepted.clone().text();
        if (accepted.status === 202) break;
        expect(accepted.status, text).toBe(409);
        expect(text, text).toContain('shutdown_changed');
        expect(reading, `the review kept changing: ${text}`).toBeLessThan(3);
        if (live !== null) expect(await ended(live)).toBe(false);
        expect(existsSync(join(home, 'shutdown', 'attempts', `${attempt}.json`))).toBe(false);
      }
      const progress = await until(
        async (): Promise<FrontendShutdownProgress | null> => {
          const answer = await api(`/frontend/shutdown?attempt=${attempt}`).catch(() => null);
          return answer?.ok ? frontendShutdownProgressSchema.parse(await answer.json()) : null;
        },
        (value) => !!value && ['stopped', 'incomplete', 'refused'].includes(value.phase),
        `the shut down (${log('supervisor.log')} ${log('puddled.out.log')})`,
        240_000,
      );
      const journal = JSON.parse(
        readFileSync(join(home, 'shutdown', 'attempts', `${attempt}.json`), 'utf8'),
      ) as WindowsJournal;
      return { review, attempt, progress: progress!, journal };
    };

    /**
     * Everything a finished Windows Shut down proves, read again from outside. `stops`: how many
     * Shut downs this home has had, each of which the daemon must have ended by its own close.
     */
    const proveStopped = async (journal: WindowsJournal, stops: number) => {
      // Format 2, each action finished, and each one once.
      expect(journal.format).toBe(2);
      expect(journal.daemon).toBeNull();
      expect(journal.connector).toBeNull();
      expect(journal.windows.marker).toBe('detached');
      expect(journal.windows.connector_supervised).toBe(false);
      expect(journal.actions).toEqual([
        { action: 'stop-daemon', state: 'finished' },
        { action: 'stop-supervisor', state: 'finished' },
      ]);
      expect(await supervisorRequest(home, 'status', { timeoutMs: 5000 })).toEqual({
        kind: 'absent',
      });
      expect(await probeHostPipe(home)).toBe('absent');
      expect(controllerFree()).toBe(true);
      expect(await ended(journal.windows.supervisor)).toBe(true);
      expect(await ended(journal.windows.daemon)).toBe(true);
      // The daemon ended by its own close, never by the supervisor's handle
      // (packages/daemon/src/supervision/windows/service.ts logs that as "did not stop in time").
      const supervisorLog = fullLog('supervisor.log');
      expect(supervisorLog, supervisorLog.slice(-4096)).not.toMatch(
        /puddled \(pid \d+\) (did not stop in time|still runs after being ended)/,
      );
      const daemonLog = fullLog('puddled.out.log');
      const closes = daemonLog.split(
        'shutdown requested over host control (independent runtimes remain running)',
      ).length;
      expect(closes - 1, daemonLog.slice(-4096)).toBe(stops);
    };

    // 1. Shut down: the terminal's owner, the daemon and the supervisor.
    const firstStop = await shutDown(ownerProcess);
    expect(firstStop.review.owners.map((o) => [o.session_id, o.kind])).toEqual([
      [session.id!, 'terminal'],
    ]);
    expect(firstStop.progress).toEqual({
      attempt_id: firstStop.attempt,
      phase: 'stopped',
      stopped: [{ what: 'session', session_id: session.id! }, { what: 'daemon' }],
      not_stopped: [],
    });
    await proveStopped(firstStop.journal, 1);
    expect(await ended(ownerProcess)).toBe(true);
    // The frontend stays up and says why the daemon is not there.
    expect(await status()).toMatchObject({ stopped_on_request: true, daemon_stop: 'windows' });

    // 2. Start Puddle: the refresh replaces the frontend, whose launch starts the supervisor.
    const refreshed = await api('/frontend/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshId: randomUUID() }),
    });
    expect(refreshed.status).toBe(202);
    await until(
      () => record(),
      (value) => value !== null && value.pid !== before.pid && value.status === 'ready',
      `the refreshed frontend (${log('supervisor.log')})`,
    );
    expect(await ended({ pid: before.pid, created_at_ms: frontend!.createdAtMs! })).toBe(true);
    // The browser credential is kept across the refresh.
    const again = await until(
      () => status().catch(() => null),
      (value) => value?.upstream === 'ready',
      'the daemon after the start',
    );
    expect(again).toMatchObject({ stopped_on_request: false, daemon_stop: 'windows' });
    const supervisor = await supervisorServiceRequest(home, 'daemon', { timeoutMs: 10_000 });
    expect(supervisor).toMatchObject({ kind: 'proven', reply: { daemon: { state: 'running' } } });
    // The session stays stopped, and resumable from the sidebar.
    const listed = (await (await api(`/api/sessions/${session.id!}`)).json()) as {
      status: string;
    };
    expect(listed.status).not.toBe('running');

    // 3. A second Shut down stops the supervisor the start brought back.
    const secondStop = await shutDown(null);
    expect(secondStop.review.owners).toEqual([]);
    expect(secondStop.progress).toMatchObject({ phase: 'stopped', not_stopped: [] });
    expect(secondStop.progress.stopped).toEqual([{ what: 'daemon' }]);
    // A new supervisor: not the first one's pid and creation time.
    expect(secondStop.journal.windows.supervisor).not.toEqual(firstStop.journal.windows.supervisor);
    await proveStopped(secondStop.journal, 2);

    // The frontend is stopped over its launcher pipe; nothing of Puddle remains.
    const killed = await command('kill');
    expect(killed.code, killed.output).toBe(0);
    expect((await command('list')).output).toContain('no frontends are running');
  }, 600_000);
});

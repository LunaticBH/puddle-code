import { execFile, spawn, type ChildProcess } from 'node:child_process';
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
 * second time. A passing run stops nothing by a pid: the frontend through `puddle kill` (its
 * launcher pipe), everything else through Shut down. Only after a failure does teardown find a
 * supervisor still answering. It then asks that supervisor's `stop-runtime` verb (the
 * supervisor ends a runtime that outlives its grace by the handle it holds) and calls the
 * repository's `stopWindowsSupervisor`, which asks the supervisor to shut down and, after its
 * grace, ends it by pid only when its command line names this scratch home.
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

interface Run {
  child: ChildProcess;
  output(): string;
  exited: Promise<number | null>;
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
  const runs: Run[] = [];

  beforeAll(() => {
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

  afterAll(async () => {
    if (home === undefined) return;
    await teardown();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 180_000);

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

  /** One hidden `puddle` command under the job host. */
  function puddle(...args: string[]): Run {
    const child = spawn(jobHost, ['breakaway-ok', process.execPath, cli, ...args], {
      env: environment(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<number | null>((done) => {
      child.once('exit', (code) => done(code));
      child.once('error', () => done(null));
    });
    const run = { child, output: () => output, exited };
    runs.push(run);
    return run;
  }

  /** A command that ends by itself, with its exit code and output. */
  async function command(...args: string[]): Promise<{ code: number | null; output: string }> {
    const run = puddle(...args);
    const code = await Promise.race([
      run.exited,
      new Promise<null>((done) => setTimeout(() => done(null), 180_000)),
    ]);
    if (code === null && run.child.exitCode === null) run.child.kill();
    return { code, output: run.output() };
  }

  async function until<T>(
    read: () => T | Promise<T>,
    accept: (value: T) => boolean,
    what: string,
    ms = 180_000,
  ): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (accept(value)) return value;
      if (Date.now() > deadline) throw new Error(`${what} did not happen in time`);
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

  /** What is left of this run, with no pid signalled: a failed run's supervisor and daemon. */
  async function teardown(): Promise<void> {
    const recorded = record();
    if (recorded !== null && isPidAlive(recorded.pid, 'win32')) await command('kill', '--all');
    for (const run of runs.splice(0)) {
      if (run.child.exitCode === null && run.child.signalCode === null) {
        run.child.kill();
        await run.exited;
      }
    }
    // Only when a step above failed does a supervisor still answer here.
    const status = await supervisorRequest(home, 'runtimes', { timeoutMs: 5000 });
    if (status.kind === 'proven' && status.reply.t === 'supervisor') {
      for (const runtime of status.reply.runtimes ?? []) {
        if (runtime.state === 'running' || runtime.state === 'starting')
          await supervisorRequest(home, 'stop-runtime', {
            runtimeId: runtime.runtime_id,
            timeoutMs: 60_000,
          });
      }
      await supervisorServiceRequest(home, 'stop-daemon', { timeoutMs: 60_000 }).catch(() => {});
      await stopWindowsSupervisor(home).catch(() => {});
    }
    // The session seam must never have registered this home's logon task.
    // Read-only: Get-ScheduledTask lists, it never creates or changes one.
    const taskName = supervisorTaskName(home);
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const { stdout: tasks } = await promisify(execFile)(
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
        env: { ...environment(), PUDDLE_TASK_NAME: taskName },
      },
    );
    // Anything that still names this run's directory: a frontend, owner, helper or console.
    const needle = scratch.toLowerCase();
    const left = (await listWindowsProcesses({ fresh: true })).filter(
      (entry) => entry.pid !== process.pid && entry.commandLine?.toLowerCase().includes(needle),
    );
    expect(left.map((entry) => `${entry.name} ${entry.pid}`)).toEqual([]);
    expect(tasks.trim(), `a scheduled task named ${taskName}`).toBe('0');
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
      (value) => value !== undefined && value.pid !== null,
      `the terminal owner (${log('supervisor.log')})`,
      60_000,
    );

    const shutDown = async (live: number | null) => {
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
        if (live !== null) expect(isPidAlive(live, 'win32')).toBe(true);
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

    /** Everything a finished Windows Shut down proves, read again from outside. */
    const proveStopped = async (journal: WindowsJournal) => {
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
    };

    // 1. Shut down: the terminal's owner, the daemon and the supervisor.
    const firstStop = await shutDown(owner!.pid!);
    expect(firstStop.review.owners.map((o) => [o.session_id, o.kind])).toEqual([
      [session.id!, 'terminal'],
    ]);
    expect(firstStop.progress).toEqual({
      attempt_id: firstStop.attempt,
      phase: 'stopped',
      stopped: [{ what: 'session', session_id: session.id! }, { what: 'daemon' }],
      not_stopped: [],
    });
    await proveStopped(firstStop.journal);
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(false);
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
    expect(isPidAlive(before.pid, 'win32')).toBe(false);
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
    expect(secondStop.journal.windows.supervisor.pid).not.toBe(
      firstStop.journal.windows.supervisor.pid,
    );
    await proveStopped(secondStop.journal);

    // The frontend is stopped over its launcher pipe; nothing of Puddle remains.
    const killed = await command('kill');
    expect(killed.code, killed.output).toBe(0);
    expect((await command('list')).output).toContain('no frontends are running');
  }, 600_000);
});

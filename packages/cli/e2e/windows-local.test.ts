import { execFile, spawn, type ChildProcess } from 'node:child_process';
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
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findExecutable,
  isPidAlive,
  listWindowsProcesses,
  stopWindowsSupervisor,
  supervisorRequest,
  supervisorServiceRequest,
  supervisorTaskName,
} from '@puddle/shared/node/platform';
import { findFreePort } from '../src/lib/transport/net.js';
// The stage 2 test job host (packages/daemon/test/helpers/job-host.cs), compiled here.
import { compileConptyHelper } from '../../daemon/scripts/build-conpty-helper.mjs';

/**
 * `puddle launch` on this Windows machine end to end (stage 4 plan, S4-10),
 * with the built CLI (`pnpm build`) and the S4-6 development zip
 * (`node scripts/build-tarball.mjs --development-node <node.exe>`, or the
 * zip `PUDDLE_TEST_WINDOWS_ZIP` names), in a temporary home with a
 * sanitised environment. The supervision seam
 * `PUDDLE_TEST_WINDOWS_SUPERVISION=session` refuses Task Scheduler and WMI
 * without asking them, so the installer starts a detached supervisor: no
 * scheduled task is registered and nothing goes through WMI. Every CLI runs
 * hidden under the stage 2 job host in a job that allows breakaway, so that
 * supervisor may start owners (a supervisor in a job it cannot leave reports
 * itself `contained` and refuses them). Every process the test starts is
 * stopped by it, and the home is removed.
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

describe.runIf(windows)('puddle launch on this Windows machine', () => {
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
    scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-win-local-')));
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
  }, 120_000);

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

  async function daemonService() {
    const answer = await supervisorServiceRequest(home, 'daemon', { timeoutMs: 30_000 });
    if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor')
      throw new Error(`supervisor daemon: ${JSON.stringify(answer)} ${log('supervisor.log')}`);
    return answer.reply;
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

  /** Every owner, the daemon and the supervisor, then any process still naming the home. */
  async function teardown(): Promise<void> {
    const recorded = record();
    if (recorded !== null && isPidAlive(recorded.pid, 'win32')) await command('kill', '--all');
    for (const run of runs.splice(0)) {
      if (run.child.exitCode === null && run.child.signalCode === null) {
        run.child.kill();
        await run.exited;
      }
    }
    const status = await supervisorRequest(home, 'runtimes', { timeoutMs: 5000 });
    if (status.kind === 'proven' && status.reply.t === 'supervisor') {
      for (const runtime of status.reply.runtimes ?? []) {
        if (runtime.state === 'running' || runtime.state === 'starting')
          await supervisorRequest(home, 'stop-runtime', {
            runtimeId: runtime.runtime_id,
            timeoutMs: 60_000,
          });
      }
    }
    await supervisorServiceRequest(home, 'stop-daemon', { timeoutMs: 60_000 }).catch(() => {});
    await stopWindowsSupervisor(home).catch(() => {});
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
    // Anything that still names this run's directory (a frontend, owner or helper).
    const needle = scratch.toLowerCase();
    const left = (await listWindowsProcesses({ fresh: true })).filter(
      (entry) => entry.pid !== process.pid && entry.commandLine?.toLowerCase().includes(needle),
    );
    for (const entry of left) {
      try {
        process.kill(entry.pid);
      } catch {
        // It exited meanwhile.
      }
    }
    expect(left.map((entry) => `${entry.name} ${entry.pid}`)).toEqual([]);
    expect(tasks.trim(), `a scheduled task named ${taskName}`).toBe('0');
  }

  it('installs, serves, backgrounds, lists, refreshes, logs and kills', async () => {
    const port = await findFreePort();

    // A first foreground launch installs the zip and starts its daemon.
    const first = puddle(
      'launch',
      '--tarball',
      zip,
      '--foreground',
      '--no-browser',
      '--port',
      String(port),
    );
    const opened = await until(
      () => invitation(first.output()),
      (value) => value !== null,
      `the first launch (${first.output()} ${log('supervisor.log')} ${log('puddled.out.log')})`,
    );
    expect(opened!.origin).toBe(`http://localhost:${port}`);
    const request = await browser(opened!.origin, opened!.invitation);
    const version = await request('/api/version');
    expect(version.status).toBe(200);
    const versionBody = (await version.json()) as { version: string };
    expect(basename(zip)).toContain(`puddled-v${versionBody.version}-win32-`);
    expect(readFileSync(join(home, 'supervisor'), 'utf8').trim()).toBe('detached');
    const daemon = await daemonService();
    expect(daemon.daemon.state).toBe('running');
    expect(daemon.contained).toBe(false);

    // list shows it; kill stops it over the launcher pipe, gracefully.
    expect((await command('list')).output).toMatch(/local\s+running/);
    const killed = await command('kill');
    expect(killed.code).toBe(0);
    expect(await first.exited).toBe(0);
    expect(first.output()).toContain('stop requested over the launcher pipe');
    expect(record()).toBeNull();

    // A second launch reuses the running daemon: nothing is installed again.
    const second = puddle('launch', '--foreground', '--no-browser', '--port', String(port));
    await until(
      () => invitation(second.output()),
      (value) => value !== null,
      'the second launch',
    );
    expect(second.output()).not.toContain('installing');
    expect((await daemonService()).daemon.pid).toBe(daemon.daemon.pid);
    expect((await command('kill')).code).toBe(0);
    expect(await second.exited).toBe(0);

    // In the background: the launcher returns an invitation from the frontend's launcher pipe.
    const background = await command('launch', '--no-browser', '--port', String(port));
    expect(background.code, background.output).toBe(0);
    const backgroundOpened = invitation(background.output);
    expect(backgroundOpened?.origin).toBe(`http://localhost:${port}`);
    const listed = await command('list');
    expect(listed.output).toMatch(/local\s+running/);
    const before = record()!;
    expect(before.status).toBe('ready');

    // refresh replaces the frontend on the same port.
    const refreshed = await command('refresh', '--no-browser');
    expect(refreshed.code, refreshed.output).toBe(0);
    const after = record()!;
    expect(after.pid).not.toBe(before.pid);
    expect(after.origin).toBe(before.origin);
    expect(isPidAlive(before.pid, 'win32')).toBe(false);
    const fresh = invitation(refreshed.output);
    expect(fresh).not.toBeNull();
    const api = await browser(fresh!.origin, fresh!.invitation);

    // logs reads the supervisor's and the daemon's logs in process.
    const logs = await command('logs');
    expect(logs.code, logs.output).toBe(0);
    expect(logs.output).toContain(`==> ${join(home, 'logs', 'puddled.out.log')} <==`);
    expect(logs.output).toContain(`==> ${join(home, 'logs', 'supervisor.log')} <==`);

    // status reads the daemon through host authority.
    const status = await command('status');
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain(`puddled ${versionBody.version}`);

    // A terminal owner survives its daemon stopping and starting again.
    const post = async (path: string, body: object) => {
      const response = await api(path, { method: 'POST', body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return (await response.json()) as Record<string, string>;
    };
    const repository = join(scratch, 'repo');
    mkdirSync(repository);
    const git = findExecutable('git.exe', { platform: 'win32' })!;
    await promisify(execFile)(git, ['init', '-b', 'main', repository], { windowsHide: true });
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
    const stopped = await supervisorServiceRequest(home, 'stop-daemon', { timeoutMs: 60_000 });
    expect(stopped).toMatchObject({ kind: 'proven', reply: { daemon: { state: 'stopped' } } });
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(true);
    const started = await supervisorServiceRequest(home, 'start-daemon', { timeoutMs: 60_000 });
    expect(started).toMatchObject({ kind: 'proven', reply: { outcome: 'accepted' } });
    await until(
      async () => {
        const response = await api(`/api/sessions/${session.id!}`).catch(() => null);
        return response?.ok ? ((await response.json()) as { status: string }).status : null;
      },
      (value) => value === 'running',
      `the session after the daemon restart (${log('puddled.out.log')})`,
      90_000,
    );
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(true);

    // ... and its daemon being killed: no drain, checkpoint or controller
    // release. The supervisor records the crash, restarts the daemon after
    // its first backoff, and the new daemon adopts the owner whose
    // controller vanished.
    const graceful = await daemonService();
    expect(graceful.daemon.state).toBe('running');
    const crashed = graceful.daemon.pid!;
    process.kill(crashed); // TerminateProcess: the daemon gets no say.
    const restarted = await until(
      daemonService,
      (reply) =>
        reply.daemon.state === 'running' &&
        reply.daemon.pid !== null &&
        reply.daemon.pid !== crashed,
      `the daemon restart after a crash (${log('supervisor.log')})`,
      90_000,
    );
    expect(isPidAlive(crashed, 'win32')).toBe(false);
    expect(log('supervisor.log')).toMatch(/restarting puddled in 1 s/);
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(true);
    await until(
      async () => {
        const response = await api(`/api/sessions/${session.id!}`).catch(() => null);
        return response?.ok ? ((await response.json()) as { status: string }).status : null;
      },
      (value) => value === 'running',
      `the session after the daemon crash (${log('puddled.out.log')})`,
      90_000,
    );
    // Still the same owner, now reporting to the restarted daemon.
    expect((await daemonService()).daemon.pid).toBe(restarted.daemon.pid);
    const adopted = await supervisorRequest(home, 'runtimes', { timeoutMs: 10_000 });
    expect(adopted.kind === 'proven' && adopted.reply.t === 'supervisor').toBe(true);
    if (adopted.kind === 'proven' && adopted.reply.t === 'supervisor')
      expect(
        adopted.reply.runtimes?.find((runtime) => runtime.runtime_id === owner!.runtime_id),
      ).toMatchObject({ state: 'running', pid: owner!.pid });
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(true);

    await post(`/api/sessions/${session.id!}/kill`, {});
    await until(
      () => isPidAlive(owner!.pid!, 'win32'),
      (alive) => !alive,
      'the owner stop',
      60_000,
    );

    // kill stops the background frontend; nothing is left in the registry.
    const last = await command('kill');
    expect(last.code, last.output).toBe(0);
    expect(isPidAlive(after.pid, 'win32')).toBe(false);
    expect((await command('list')).output).toContain('no frontends are running');
  }, 420_000);
});

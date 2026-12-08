import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
 * `puddle remove daemon` and its restoration on this Windows machine end to
 * end (stage 4 plan, S4-11), with the built CLI (`pnpm build`) and the S4-6
 * development zip, in a temporary home with a sanitised environment, as
 * windows-local.test.ts runs them. The supervision seam
 * `PUDDLE_TEST_WINDOWS_SUPERVISION=session` refuses Task Scheduler without
 * asking it, so the home is supervised `detached`: removal's task step is a
 * verified no-op and no scheduled task is registered or deleted. Every
 * process the test starts is stopped by it, and the home is removed.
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

describe.runIf(windows)('puddle remove daemon on this Windows machine', () => {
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
    scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-win-remove-')));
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

  async function command(...args: string[]): Promise<{ code: number | null; output: string }> {
    const run = puddle(...args);
    const code = await Promise.race([
      run.exited,
      new Promise<null>((done) => setTimeout(() => done(null), 300_000)),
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

  async function runningOwners() {
    const answer = await supervisorRequest(home, 'runtimes', { timeoutMs: 10_000 });
    if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor') return [];
    return (answer.reply.runtimes ?? []).filter((runtime) => runtime.state === 'running');
  }

  async function teardown(): Promise<void> {
    if (existsSync(join(home, 'cockpits', 'local.json'))) await command('kill', '--all');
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
      { windowsHide: true, env: { ...environment(), PUDDLE_TASK_NAME: taskName } },
    );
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

  it('removes retaining an owner, restores and adopts it, then removes stopping it', async () => {
    const port = await findFreePort();
    const launched = await command(
      'launch',
      '--tarball',
      zip,
      '--no-browser',
      '--port',
      String(port),
    );
    expect(launched.code, `${launched.output} ${log('supervisor.log')}`).toBe(0);
    const opened = invitation(launched.output);
    expect(opened).not.toBeNull();
    const api = await browser(opened!.origin, opened!.invitation);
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
    const [owner] = await until(
      runningOwners,
      (owners) => owners.length === 1 && owners[0]!.pid !== null,
      `the terminal owner (${log('supervisor.log')})`,
      60_000,
    );
    const supervisor = await supervisorServiceRequest(home, 'daemon', { timeoutMs: 30_000 });
    expect(supervisor.kind).toBe('proven');
    const supervisorPid = supervisor.kind === 'proven' ? supervisor.reply.pid : 0;

    // Removal retains the owner and takes the supervisor and its daemon away.
    const removed = await command('remove', 'daemon', '--yes');
    expect(removed.code, `${removed.output} ${log('supervisor.log')}`).toBe(0);
    expect(removed.output).toContain('runtimes retained');
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(true);
    await until(
      () => isPidAlive(supervisorPid, 'win32'),
      (alive) => !alive,
      'the supervisor shutdown',
      60_000,
    );
    expect((await supervisorServiceRequest(home, 'daemon', { timeoutMs: 5000 })).kind).toBe(
      'absent',
    );
    expect(existsSync(join(home, 'installation', 'removal', 'services.json'))).toBe(true);
    expect(readFileSync(join(home, 'supervisor'), 'utf8').trim()).toBe('detached');

    // Installing again restores the recorded supervision and starts the daemon once.
    const restored = await command('install', 'daemon');
    expect(restored.code, `${restored.output} ${log('supervisor.log')}`).toBe(0);
    expect(restored.output).toContain('ready');
    expect(restored.output).not.toContain('installing');
    expect(existsSync(join(home, 'installation', 'removal', 'services.json'))).toBe(false);
    expect(existsSync(join(home, 'installation', 'removal', 'restored-services.json'))).toBe(true);

    // The new daemon adopts the retained owner.
    const relaunched = await command('launch', '--no-browser', '--port', String(port));
    expect(relaunched.code, relaunched.output).toBe(0);
    const again = invitation(relaunched.output);
    const api2 = await browser(again!.origin, again!.invitation);
    await until(
      async () => {
        const response = await api2(`/api/sessions/${session.id!}`).catch(() => null);
        return response?.ok ? ((await response.json()) as { status: string }).status : null;
      },
      (value) => value === 'running',
      `the session after restoration (${log('puddled.out.log')})`,
      90_000,
    );
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(true);

    // Removal with --stop-runtimes stops the reviewed owner.
    const stopped = await command('remove', 'daemon', '--yes', '--stop-runtimes');
    expect(stopped.code, `${stopped.output} ${log('supervisor.log')}`).toBe(0);
    expect(stopped.output).toContain('runtimes stopped');
    await until(
      () => isPidAlive(owner!.pid!, 'win32'),
      (alive) => !alive,
      'the owner stop',
      60_000,
    );

    // Purge is refused on Windows before anything is asked or run.
    const purge = await command('remove', 'daemon', '--yes', '--purge', '--stop-runtimes');
    expect(purge.code).not.toBe(0);
    expect(purge.output).toContain('not available on Windows hosts');
    expect(existsSync(join(home, 'installation', 'removal', 'purge.json'))).toBe(false);
  }, 600_000);
});

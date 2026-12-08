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
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findExecutable,
  isPidAlive,
  listWindowsProcesses,
  readSelector,
  stopWindowsSupervisor,
  supervisorRequest,
  supervisorServiceRequest,
  supervisorTaskName,
} from '@puddle/shared/node/platform';
import { findFreePort } from '../src/lib/transport/net.js';
// The stage 2 test job host (packages/daemon/test/helpers/job-host.cs), compiled here.
import { compileConptyHelper } from '../../daemon/scripts/build-conpty-helper.mjs';

/**
 * `puddle upgrade daemon` on this Windows machine end to end (stage 4 plan,
 * S4-12), with the built CLI (`pnpm build`) and two S4-6 development zips in
 * a temporary home with a sanitised environment, as windows-local.test.ts
 * runs them. Release A is the zip in `dist-release`, release B a second
 * build of a later version in `dist-release/upgrade` (`node
 * scripts/build-tarball.mjs --version <B> --development-node <node.exe>
 * --out-dir dist-release/upgrade`), or the zips named by
 * PUDDLE_TEST_WINDOWS_ZIP and PUDDLE_TEST_WINDOWS_ZIP_B. The supervision seam
 * `PUDDLE_TEST_WINDOWS_SUPERVISION=session` keeps Task Scheduler out, so no
 * scheduled task is registered. Every process the test starts is stopped
 * by it, and the home is removed.
 */
const windows = process.platform === 'win32';
const root = resolve(__dirname, '../../..');
const cli = join(root, 'packages', 'cli', 'dist', 'index.js');
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const zipName = new RegExp(`^puddled-v(.+)-win32-${arch}\\.zip$`);

function zipIn(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  const zip = readdirSync(dir).find((name) => zipName.test(name));
  return zip === undefined ? undefined : join(dir, zip);
}

const versionOf = (zip: string) => zipName.exec(zip.split(/[\\/]/).pop()!)![1]!;

interface Run {
  child: ChildProcess;
  output(): string;
  exited: Promise<number | null>;
}

describe.runIf(windows)('puddle upgrade daemon on this Windows machine', () => {
  let scratch: string;
  let home: string;
  let jobHost: string;
  let zipA: string;
  let zipB: string;
  const runs: Run[] = [];

  beforeAll(() => {
    const a = process.env.PUDDLE_TEST_WINDOWS_ZIP ?? zipIn(join(root, 'dist-release'));
    const b = process.env.PUDDLE_TEST_WINDOWS_ZIP_B ?? zipIn(join(root, 'dist-release', 'upgrade'));
    if (a === undefined || b === undefined || !existsSync(cli))
      throw new Error(
        'build the CLI (pnpm build) and two development zips of different versions (see the ' +
          'comment at the top of this file) first',
      );
    zipA = a;
    zipB = b;
    if (versionOf(zipA) === versionOf(zipB))
      throw new Error(`both development zips are release ${versionOf(zipA)}`);
    scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-win-upgrade-')));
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

  async function ownersInUse() {
    const answer = await supervisorRequest(home, 'runtimes', { timeoutMs: 10_000 });
    if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor') return [];
    return (answer.reply.runtimes ?? []).filter((runtime) => runtime.state !== 'exited');
  }

  const selected = () => ({
    current: readSelector(home, 'current').name,
    runtime: readSelector(home, 'runtime-current').name,
    generations: readdirSync(join(home, 'bin', 'versions')).sort(),
  });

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

  it('refuses with a running owner, then upgrades a quiescent host to B', async () => {
    const a = versionOf(zipA);
    const b = versionOf(zipB);
    const port = await findFreePort();
    const launched = await command(
      'launch',
      '--tarball',
      zipA,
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
    const version = async () =>
      ((await (await api('/api/version')).json()) as { version: string }).version;
    expect(await version()).toBe(a);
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
      ownersInUse,
      (owners) => owners.length === 1 && owners[0]!.state === 'running',
      `the terminal owner (${log('supervisor.log')})`,
      60_000,
    );
    const before = selected();

    // With live work the upgrade refuses, and nothing changes.
    const refused = await command('upgrade', 'daemon', '--tarball', zipB);
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain('needs a host with no live work');
    expect(selected()).toEqual(before);
    expect(isPidAlive(owner!.pid!, 'win32')).toBe(true);
    expect(await version()).toBe(a);

    // With the owner stopped, the upgrade stops, selects and starts B.
    await post(`/api/sessions/${session.id!}/kill`, {});
    await until(ownersInUse, (owners) => owners.length === 0, 'the owner stop', 60_000);
    const upgraded = await command('upgrade', 'daemon', '--tarball', zipB);
    expect(upgraded.code, `${upgraded.output} ${log('supervisor.log')}`).toBe(0);
    const after = selected();
    expect(after.current).toMatch(new RegExp(`^${b.replaceAll('.', '\\.')}~`));
    expect(after.runtime).toBe(after.current);
    expect(after.generations).toContain(before.current);
    expect(existsSync(join(home, 'bin', 'versions', before.current, 'VERSION'))).toBe(true);
    expect(await until(version, (value) => value === b, 'the upgraded daemon', 60_000)).toBe(b);

    // A later owner launch uses B's runtime.
    const later = await post('/api/sessions', { project_id: project.id!, kind: 'terminal' });
    const [next] = await until(
      ownersInUse,
      (owners) => owners.length === 1 && owners[0]!.pid !== null,
      `the new terminal owner (${log('supervisor.log')})`,
      60_000,
    );
    const line = (await listWindowsProcesses({ fresh: true })).find(
      (entry) => entry.pid === next!.pid,
    )?.commandLine;
    expect(line?.toLowerCase()).toContain(`versions\\${after.runtime}`.toLowerCase());
    await post(`/api/sessions/${later.id!}/kill`, {});
    await until(ownersInUse, (owners) => owners.length === 0, 'the new owner stop', 60_000);
  }, 600_000);
});

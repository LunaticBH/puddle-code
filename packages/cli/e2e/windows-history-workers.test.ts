import { execFile } from 'node:child_process';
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
import { performance } from 'node:perf_hooks';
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
  type WindowsProcess,
} from '@puddle/shared/node/platform';
import { findFreePort } from '../src/lib/transport/net.js';
import {
  afterInterruptedImport,
  busyImport,
  coldStarts,
  HISTORY_WORKER_FLAG,
  historyClient,
  historyFiles,
  reportMeasurements,
  syntheticExport,
  waitFor,
  WORKER_LIMIT_FLAGS,
  type HistoryClient,
  type WorkerProcess,
} from './helpers/history-workers.js';
import {
  endJobHostRun,
  endProcesses,
  finishJobHostRun,
  jobHostLeftovers,
  startUnderJobHost,
  type JobHostRun,
} from './helpers/windows-runs.js';
// The stage 2 test job host (packages/daemon/test/helpers/job-host.cs), compiled here.
import { compileConptyHelper } from '../../daemon/scripts/build-conpty-helper.mjs';

/**
 * History work inside a running daemon on this Windows machine, on the harness of
 * windows-local.test.ts: the built CLI and the development zip (rebuild it after daemon
 * changes), a temporary home with a sanitised environment, and the supervision seam
 * `PUDDLE_TEST_WINDOWS_SUPERVISION=session`, which refuses Task Scheduler and WMI without
 * asking them. The daemon is the archive's bundled puddled under the detached supervisor,
 * so each history worker runs the shipped `history-worker.mjs`. The daemon is stopped and
 * started the way that harness does it: the supervisor's `stop-daemon` and `start-daemon`
 * verbs, which ask the daemon to close.
 *
 * A worker is found by its command line in one process table: the worker flag and this
 * scratch home. No window can be seen from outside in full. The test asserts what the OS
 * reports: no visible top-level window (`MainWindowHandle` 0) for the worker or for the
 * console host Windows gives it. It cannot see the show flag or creation flags the worker was
 * started with, or a window that lived between two looks. The unit test
 * packages/daemon/test/history/worker/process.test.ts
 * asserts the spawn options (`windowsHide: true`, not detached), and
 * scripts/check-windows-hide.mjs guards every spawn. Measurements are printed, not asserted.
 *
 * Teardown is windows-local.test.ts's: `kill --all`, the supervisor's stops, the job hosts'
 * trees, then anything still naming the scratch directory, ended by pid and creation time.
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

describe.runIf(windows)('history workers in a running daemon on this Windows machine', () => {
  let scratch: string;
  let home: string;
  let jobHost: string;
  let zip: string;
  let client: HistoryClient;
  let exportFile: string;
  const runs: JobHostRun[] = [];
  const measured: Record<string, unknown> = {};

  beforeAll(async () => {
    const found = developmentZip();
    if (found === undefined || !existsSync(cli))
      throw new Error(
        'build the CLI (pnpm build) and the development zip (node scripts/build-tarball.mjs ' +
          '--development-node <node.exe>) first, or name a zip in PUDDLE_TEST_WINDOWS_ZIP',
      );
    zip = found;
    // The on-disk spelling of the temporary directory: the supervision seam
    // compares the home with os.tmpdir() in that spelling.
    scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-win-history-')));
    home = join(scratch, 'home');
    mkdirSync(join(scratch, 'profile', 'AppData', 'Roaming'), { recursive: true });
    mkdirSync(join(scratch, 'profile', 'AppData', 'Local'), { recursive: true });
    jobHost = compileConptyHelper(join(scratch, 'job', 'job-host.exe'), {
      source: join(root, 'packages', 'daemon', 'test', 'helpers', 'job-host.cs'),
    }) as string;
    exportFile = join(scratch, 'export.zip');
    measured.exportBytes = await syntheticExport(exportFile, 1500);

    const port = await findFreePort();
    const frontend = puddle(
      'launch',
      '--tarball',
      zip,
      '--foreground',
      '--no-browser',
      '--port',
      String(port),
    );
    const opened = await waitFor(
      () => invitation(frontend.output()),
      (value) => value !== null,
      () => `the launch (${frontend.output()} ${log('supervisor.log')} ${log('puddled.out.log')})`,
      180_000,
      200,
    );
    client = historyClient(opened!.origin, await credential(opened!.origin, opened!.invitation));
  }, 300_000);

  afterAll(async () => {
    if (home === undefined) return;
    reportMeasurements(measured);
    await teardown();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 300_000);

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
  function puddle(...args: string[]): JobHostRun {
    const run = startUnderJobHost(jobHost, process.execPath, [cli, ...args], environment());
    runs.push(run);
    return run;
  }

  function invitation(text: string): { origin: string; invitation: string } | null {
    const match = /open: (http:\/\/[^/\s]+)\/#invite=(iv_[a-f0-9]{64})/.exec(text);
    return match === null ? null : { origin: match[1]!, invitation: match[2]! };
  }

  async function credential(origin: string, value: string): Promise<string> {
    const exchanged = await fetch(`${origin}/frontend/bootstrap`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ invitation: value }),
    });
    expect(exchanged.status).toBe(200);
    return ((await exchanged.json()) as { credential: string }).credential;
  }

  function log(name: string): string {
    try {
      return readFileSync(join(home, 'logs', name), 'utf8').slice(-4096);
    } catch {
      return `(no ${name})`;
    }
  }

  async function daemonService() {
    const answer = await supervisorServiceRequest(home, 'daemon', { timeoutMs: 30_000 });
    if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor')
      throw new Error(`supervisor daemon: ${JSON.stringify(answer)} ${log('supervisor.log')}`);
    return answer.reply.daemon;
  }

  const workerIn = (entry: WindowsProcess) =>
    entry.commandLine !== null &&
    entry.commandLine.includes(HISTORY_WORKER_FLAG) &&
    entry.commandLine.toLowerCase().includes(scratch.toLowerCase());

  /** This home's history workers, from one fresh process table. */
  async function workers(): Promise<WorkerProcess[]> {
    return (await listWindowsProcesses({ fresh: true })).filter(workerIn).map((entry) => ({
      pid: entry.pid,
      ppid: entry.ppid,
      commandLine: entry.commandLine!,
    }));
  }

  /**
   * What the OS says about a worker's windows: the main window handle of the worker and of
   * each console host below it, 0 when a process has no visible top-level window. Windows
   * gives a console programme a console host even when it starts with no console window.
   * Read-only.
   */
  async function windowFacts(pid: number) {
    const table = await listWindowsProcesses({ fresh: true });
    const hosts = table
      .filter((entry) => entry.ppid === pid && entry.name.toLowerCase() === 'conhost.exe')
      .map((entry) => entry.pid);
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const { stdout } = await promisify(execFile)(
      join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$env:PUDDLE_PIDS.Split(',') | ForEach-Object { " +
          '(Get-Process -Id ([int]$_)).MainWindowHandle.ToInt64() }',
      ],
      { windowsHide: true, env: { ...environment(), PUDDLE_PIDS: [pid, ...hosts].join(',') } },
    );
    const handles = stdout.trim().split(/\s+/);
    return {
      stillWorker: table.some((entry) => entry.pid === pid && workerIn(entry)),
      consoleHosts: hosts.length,
      worker: handles[0],
      hosts: handles.slice(1),
    };
  }

  async function expectChildOfDaemon(worker: WorkerProcess, windowsToo: boolean) {
    const daemon = await daemonService();
    expect(daemon.state).toBe('running');
    expect(worker.ppid).toBe(daemon.pid);
    for (const flag of WORKER_LIMIT_FLAGS) expect(worker.commandLine).toContain(flag);
    if (!windowsToo) return;
    const facts = await windowFacts(worker.pid);
    measured.windowFacts = facts;
    expect(facts.stillWorker).toBe(true);
    expect(facts.worker).toBe('0');
    expect(facts.hosts).toEqual(facts.hosts.map(() => '0'));
  }

  /** The harness's stop: the supervisor asks the daemon to close. Returns its pid and time. */
  async function stopDaemon(): Promise<{ pid: number; ms: number }> {
    const running = await daemonService();
    const started = performance.now();
    const stopped = await supervisorServiceRequest(home, 'stop-daemon', { timeoutMs: 60_000 });
    const ms = Math.round(performance.now() - started);
    expect(stopped).toMatchObject({ kind: 'proven', reply: { daemon: { state: 'stopped' } } });
    expect(isPidAlive(running.pid!, 'win32')).toBe(false);
    return { pid: running.pid!, ms };
  }

  async function startDaemon(): Promise<void> {
    const started = await supervisorServiceRequest(home, 'start-daemon', { timeoutMs: 60_000 });
    expect(started).toMatchObject({ kind: 'proven', reply: { outcome: 'accepted' } });
    await waitFor(
      () => client.ready(),
      Boolean,
      `the daemon answering after its start (${log('puddled.out.log')})`,
      120_000,
      200,
    );
  }

  /** Every owner, the daemon and the supervisor, then any process still naming the home. */
  async function teardown(): Promise<void> {
    if (runs.length > 0) await finishJobHostRun(puddle('kill', '--all'), 180_000);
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
    const started = runs.splice(0);
    for (const run of started) await endJobHostRun(run);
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
      { windowsHide: true, env: { ...environment(), PUDDLE_TASK_NAME: taskName } },
    );
    const left = jobHostLeftovers(await listWindowsProcesses({ fresh: true }), scratch, started);
    await endProcesses(left);
    expect(left.map((entry) => `${entry.name} ${entry.pid}`)).toEqual([]);
    expect(tasks.trim(), `a scheduled task named ${taskName}`).toBe('0');
  }

  it('serves history from a hidden worker process that closes when idle', async () => {
    expect(await workers()).toEqual([]);
    const profile = await client.newProfile('inside', 'gemini-cli');
    expect(await workers()).toEqual([]);
    const starts = await coldStarts(client, profile, {
      count: 5,
      workers,
      seen: (worker, iteration) => expectChildOfDaemon(worker, iteration === 0),
      goneWithinMs: 90_000,
      pollMs: 250,
    });
    measured.coldStarts = starts;
    for (const start of starts) expect(start.goneAfterMs).toBeGreaterThan(10_000);
  }, 420_000);

  it('leaves no worker when the daemon stops beside an idle one', async () => {
    const profile = await client.newProfile('idle', 'gemini-cli');
    expect((await client.search(profile)).ok).toBe(true);
    const [worker] = await workers();
    expect(worker).toBeDefined();
    await expectChildOfDaemon(worker!, false);
    measured.idleStop = await stopDaemon();
    expect(await workers()).toEqual([]);
    expect(historyFiles(home, profile).index).toEqual(['index.sqlite']);
    await startDaemon();
    const search = await client.search(profile);
    expect(search.ok).toBe(true);
    measured.searchAfterIdleStop = search.ms;
  }, 300_000);

  it('leaves no worker when the daemon stops in the middle of an import', async () => {
    const profile = await client.newProfile('busy', 'gemini-cli');
    // The profile's index exists first, so the stop has an index to leave whole.
    expect((await client.search(profile)).ok).toBe(true);
    const { importId, progress } = await busyImport(client, profile, exportFile);
    const [worker] = await workers();
    expect(worker).toBeDefined();
    await expectChildOfDaemon(worker!, false);
    measured.busyStop = await stopDaemon();
    measured.busyProgress = progress;
    expect(await workers()).toEqual([]);
    const files = historyFiles(home, profile);
    expect(files.index).toEqual(['index.sqlite']);
    expect(files.chats).toBeGreaterThan(0);
    await startDaemon();
    const after = await afterInterruptedImport(client, profile, importId);
    measured.afterBusyStop = { ...after, chatsAtStop: files.chats };
    expect(after.interrupted.state).toBe('cancelled');
    expect(after.interrupted.done).toBe(files.chats);
    expect(after.archived).toBe(files.chats);
    expect(after.firstSearch.ok).toBe(true);
    expect(after.found).toBeGreaterThan(0);
  }, 420_000);
});

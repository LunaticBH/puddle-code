import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { realpathSync } from 'node:fs';
import { getEnv } from './environment.js';
import { isPidAlive } from './processes.js';
import { listWindowsProcesses, type WindowsProcess } from './windows-process-table.js';
import { WINDOWS_ENTRY_JOB_MS, WINDOWS_START_STALL_MS } from './windows-start-bounds.js';
import {
  daemonEnvironment,
  supervisorRequest,
  type SupervisorAnswer,
  type SupervisorRequestOptions,
} from './windows-supervision.js';
import {
  canonicalWindowsHome,
  supervisorCommandLine,
  supervisorPaths,
  supervisorTaskAction,
  supervisorTaskName,
  unschedulableHome,
} from './windows-supervisor-task.js';
import {
  createWindowsProcess,
  runWindowsPowerShell,
  startWindowsTask,
  WindowsProcessCreateError,
  type PowerShellRunner,
  type WindowsTaskOptions,
  type WindowsTaskStart,
} from './windows-tasks.js';

/**
 * Starting and stopping the resident Windows supervisor (stage 4 plan,
 * S4-8; the start order and stop rule carried from the fork's
 * windows-supervision.ts and windows-daemon.ts, `3a4438f5`, `bcfe1083`,
 * `fc7edbd1` and `7900d146`). The order is: already running, the home's
 * logon task, WMI `Win32_Process.Create` of `puddle-hidden.exe`, then a
 * detached hidden child (local only). Each way is tried once. A way that
 * definitely did not run falls through to the next; one whose outcome is
 * uncertain (it may have started a supervisor that is not up yet) ends the
 * attempt, since nothing may start a second supervisor beside one that is
 * coming up.
 */

/** The supervision test seam's two modes (see testSupervision). */
export type SupervisionTestMode = 'wmi' | 'session';

/**
 * The test seam `PUDDLE_TEST_WINDOWS_SUPERVISION`, honoured only for a home
 * inside this account's temporary directory, where no real home lives: Task
 * Scheduler is refused without being asked, so no test registers or starts
 * a task. `wmi` still creates the supervisor through WMI (an opt-in manual
 * check), `session` refuses WMI too and starts it as a detached child.
 *
 * Both paths are compared in their on-disk spelling, case-insensitively on
 * Windows: %TEMP% may be an 8.3 name or reached through a junction, and a
 * home not yet created keeps the caller's spelling.
 */
export function testSupervision(
  env: NodeJS.ProcessEnv,
  home: string,
  temp: string = tmpdir(),
  platform: NodeJS.Platform = process.platform,
): SupervisionTestMode | undefined {
  const mode = getEnv(env, 'PUDDLE_TEST_WINDOWS_SUPERVISION', platform);
  if (mode !== 'wmi' && mode !== 'session') return undefined;
  const fold = (path: string) => (platform === 'win32' ? path.toLowerCase() : path);
  const inside = relative(fold(onDiskPath(temp)), fold(onDiskPath(home)));
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside) ? mode : undefined;
}

/** The on-disk spelling of `path`, which may not exist yet: its nearest existing ancestor's. */
function onDiskPath(path: string): string {
  const missing: string[] = [];
  let at = resolve(path);
  for (;;) {
    try {
      return join(realpathSync.native(at), ...missing.reverse());
    } catch {
      const parent = dirname(at);
      if (parent === at) return resolve(path);
      missing.push(basename(at));
      at = parent;
    }
  }
}

/** Task Scheduler refused without being asked, and WMI too unless `wmi`. */
function testPowerShell(mode: SupervisionTestMode): PowerShellRunner {
  return async (script, env, timeoutMs) => {
    if ('PUDDLE_PROCESS_COMMAND' in env && mode === 'wmi') {
      return runWindowsPowerShell(script, env, timeoutMs);
    }
    const reply =
      'PUDDLE_PROCESS_COMMAND' in env
        ? // Win32_Process.Create's own refusal (2, access denied), which creates nothing.
          { code: 2, pid: 0, error: '' }
        : { ran: false, state: 'absent', error: 'Task Scheduler is refused in tests' };
    return { code: 0, stdout: JSON.stringify(reply), stderr: '' };
  };
}

/** Whether this process runs inside an OpenSSH session, whose job would end a detached child. */
export function insideSshSession(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY'].some(
    (name) => (getEnv(env, name, platform) ?? '') !== '',
  );
}

/** How a supervisor came to answer: it already did, or which way started it. */
export type SupervisorStart = 'running' | 'task' | 'process' | 'detached';

/**
 * Why no supervisor was started. `foreign`: the pipe answers without the
 * home's proof. `unavailable`: something holds the pipe and does not answer
 * (never started beside). `uncertain`: a way may have started one that is
 * not up yet, so no further way was tried. `unstartable`: every way
 * definitely failed, or the only one left is not allowed here.
 */
export type SupervisorStartFailure = 'foreign' | 'unavailable' | 'uncertain' | 'unstartable';

export class SupervisorStartError extends Error {
  constructor(
    readonly reason: SupervisorStartFailure,
    message: string,
  ) {
    super(message);
    this.name = 'SupervisorStartError';
  }
}

export interface StartSupervisorOptions extends WindowsTaskOptions {
  /** The home's supervision marker: `task` tries the logon task first, `detached` skips it. */
  marker: 'task' | 'detached';
  /** The result of a start already made with the registration. */
  started?: WindowsTaskStart;
  /** May the last way, a detached child of this process, be used (a local launcher only). */
  detached?: boolean;
  /** The environment: read for the test seam and an SSH session, and given to a detached child. */
  env?: NodeJS.ProcessEnv;
  /** For the test seam: the temporary directory (os.tmpdir() by default). */
  temp?: string;
  /** How long each way may take to bring the supervisor's pipe up; WINDOWS_SUPERVISOR_WAIT_MS by default. */
  waitMs?: number;
  /** The supervisor's and a detached child's working directory; the user's home by default. */
  workingDirectory?: string;
  log?: (line: string) => void;
  /** Seams for tests. */
  request?: (
    home: string,
    t: 'status',
    options?: SupervisorRequestOptions,
  ) => Promise<SupervisorAnswer>;
  createProcess?: typeof createWindowsProcess;
  spawnDetached?: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * How long each way may take to bring the supervisor's pipe up. The
 * supervisor listens only once it has its entry job reading, which may take
 * WINDOWS_ENTRY_JOB_MS before it gives up, and its own process start and its
 * private home check (whoami, icacls, PowerShell) may each stall as well
 * (docs/engineering/host/windows-native.md, decision 8): those two starts at the full stall bound
 * and the whole entry reading. Spent only while no supervisor answers: one
 * that comes up sooner ends the wait at once.
 */
export const WINDOWS_SUPERVISOR_WAIT_MS = WINDOWS_ENTRY_JOB_MS + 2 * WINDOWS_START_STALL_MS;

/** Until a proven supervisor answers (true) or `waitMs` passes (false). */
export async function waitForWindowsSupervisor(
  home: string,
  waitMs: number,
  opts: Pick<StartSupervisorOptions, 'request' | 'now' | 'sleep'> = {},
): Promise<boolean> {
  const request = opts.request ?? supervisorRequest;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const deadline = now() + waitMs;
  for (;;) {
    if ((await request(home, 'status', { timeoutMs: 2000 })).kind === 'proven') return true;
    if (now() >= deadline) return false;
    await sleep(200);
  }
}

/** Why a start of the task did not run it, for the log. */
function notRun(started: WindowsTaskStart): string {
  if (started.error !== undefined) return started.error;
  // Task Scheduler's result codes read as the unsigned hexadecimal it documents.
  const result =
    started.lastResult !== undefined && started.lastResult !== 0
      ? `, last result 0x${(started.lastResult >>> 0).toString(16).toUpperCase().padStart(8, '0')}`
      : '';
  return `state ${started.state}${result}`;
}

/**
 * Whether a start of the task definitely did not run it: Start-ScheduledTask
 * was never called (an absent, disabled or foreign task, or a read before
 * it failed), or the run it made was refused for lack of a desktop session.
 * Anything else that reports no run (Ready or Queued at the deadline, a read
 * after the start that threw) may yet start the supervisor.
 */
const definitelyNotRun = (started: WindowsTaskStart) =>
  !started.ran && (started.invoked !== true || started.runRefused === true);

/**
 * Start the home's supervisor unless one answers: through its logon task
 * (marker `task` and a schedulable home), then WMI, then, only when
 * `detached` allows it and this is not an SSH session, a detached hidden
 * child. A task run Task Scheduler refused (no desktop session) counts as
 * not run. WMI always starts `puddle-hidden.exe`, never `node.exe`. Throws
 * SupervisorStartError when no supervisor answers; never tries another way
 * after an uncertain one.
 */
export async function startWindowsSupervisor(
  home: string,
  opts: StartSupervisorOptions,
): Promise<SupervisorStart> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? (() => {});
  const request = opts.request ?? supervisorRequest;
  const waitMs = opts.waitMs ?? WINDOWS_SUPERVISOR_WAIT_MS;
  const up = () => waitForWindowsSupervisor(home, waitMs, opts);
  const answer = (await request(home, 'status')).kind;
  if (answer === 'proven') return 'running';
  if (answer === 'foreign')
    throw new SupervisorStartError(
      'foreign',
      'the supervisor pipe of this Puddle home is held by another programme',
    );
  if (answer === 'unavailable')
    throw new SupervisorStartError(
      'unavailable',
      'the supervisor pipe of this Puddle home is held but does not answer',
    );
  const mode = testSupervision(env, home, opts.temp, 'win32');
  const powershell = opts.powershell ?? (mode ? testPowerShell(mode) : runWindowsPowerShell);
  const ways = { ...opts, powershell };
  if (opts.marker === 'task' && unschedulableHome(canonicalWindowsHome(home)) === undefined) {
    let started = opts.started;
    // Computed before the start: a failure here started nothing.
    const name = supervisorTaskName(home);
    const action = supervisorTaskAction(home);
    try {
      started ??= await startWindowsTask(name, { ...ways, action });
    } catch (err) {
      throw new SupervisorStartError(
        'uncertain',
        `the scheduled task may have been started (${(err as Error).message})`,
      );
    }
    if (started.ran) {
      if (await up()) return 'task';
      throw new SupervisorStartError(
        'uncertain',
        'the scheduled task ran, but its supervisor did not answer in time',
      );
    }
    if (!definitelyNotRun(started))
      throw new SupervisorStartError(
        'uncertain',
        `the scheduled task was started and may still run (${notRun(started)})`,
      );
    log(`the scheduled task did not run (${notRun(started)}); starting the supervisor through WMI`);
  }
  const directory = opts.workingDirectory ?? homedir();
  try {
    await (opts.createProcess ?? createWindowsProcess)(
      supervisorCommandLine(home),
      directory,
      ways,
    );
  } catch (err) {
    const message = (err as Error).message;
    // Only Win32_Process.Create's own failure code, with nothing thrown,
    // proves that no process was created.
    if (!(err instanceof WindowsProcessCreateError && err.refused))
      throw new SupervisorStartError(
        'uncertain',
        `WMI may have started the supervisor (${message})`,
      );
    log(`WMI did not start the supervisor (${message})`);
    return startDetached(home, opts, env, mode, directory, up);
  }
  if (await up()) return 'process';
  throw new SupervisorStartError(
    'uncertain',
    'the supervisor started through WMI did not answer in time',
  );
}

async function startDetached(
  home: string,
  opts: StartSupervisorOptions,
  env: NodeJS.ProcessEnv,
  mode: SupervisionTestMode | undefined,
  directory: string,
  up: () => Promise<boolean>,
): Promise<SupervisorStart> {
  if (!(opts.detached || mode === 'session'))
    throw new SupervisorStartError(
      'unstartable',
      'the Puddle supervisor could not be started through Task Scheduler or WMI',
    );
  if (insideSshSession(env, 'win32'))
    throw new SupervisorStartError(
      'unstartable',
      'the Puddle supervisor cannot be started as a child of an SSH session, which would end it',
    );
  const { node, script } = supervisorPaths(home);
  const child = (opts.spawnDetached ?? spawn)(
    node,
    [script, '--home', canonicalWindowsHome(home)],
    {
      // Leaves libuv's kill-on-close job, though not an enclosing one. No console.
      detached: true,
      windowsHide: true,
      cwd: directory,
      stdio: 'ignore',
      env: daemonEnvironment(env, home),
    },
  );
  const spawned = await new Promise<boolean>((done) => {
    child.once('error', () => done(false));
    child.once('spawn', () => done(true));
  });
  child.unref();
  if (!spawned)
    throw new SupervisorStartError('unstartable', 'the Puddle supervisor could not be started');
  if (await up()) return 'detached';
  throw new SupervisorStartError('uncertain', 'the detached supervisor did not answer in time');
}

/**
 * Whether `candidate` is this home's supervisor: `node.exe` running
 * `<home>\bin\…\daemon\windows-supervisor.mjs --home <home>`, as the task,
 * WMI and the detached start run it. Another user's process (Windows
 * withholds its command line) or another home's never matches.
 */
export function isHomeSupervisor(candidate: WindowsProcess, home: string): boolean {
  if (candidate.commandLine === null || candidate.command !== 'node') return false;
  const line = candidate.commandLine.replace(/\//g, '\\').trim().toLowerCase();
  const canonical = canonicalWindowsHome(home).toLowerCase();
  const bin = win32.join(canonical, 'bin').toLowerCase() + '\\';
  return (
    line.includes(bin) &&
    /\\daemon\\windows-supervisor\.mjs\b/.test(line) &&
    (line.endsWith(`--home "${canonical}"`) || line.endsWith(`--home ${canonical}`))
  );
}

export interface StopSupervisorOptions {
  /** Seams for tests. */
  request?: (
    home: string,
    t: 'status' | 'shutdown',
    options?: SupervisorRequestOptions,
  ) => Promise<SupervisorAnswer>;
  list?: () => Promise<readonly WindowsProcess[]>;
  alive?: (pid: number) => boolean;
  kill?: (pid: number) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a supervisor asked to shut down may take (its daemon's 20 s grace and more). */
  graceMs?: number;
  /** How long one ended by its pid may take to be gone. */
  terminateGraceMs?: number;
}

/** `stopped`: a supervisor ran and no longer does. `absent`: none ran. */
export type SupervisorStop = 'stopped' | 'absent';

/**
 * Stop the home's supervisor: asked over its proven pipe, it stops its
 * daemon and connector (runtime owners run on). One that does not stop in
 * time, or cannot be asked, is ended by its pid only when its command line
 * identifies it (isHomeSupervisor); the pid its pipe reports is waited for,
 * never ended on that word alone. A pipe that answers without the home's
 * proof is refused and nothing is ended.
 */
export async function stopWindowsSupervisor(
  home: string,
  opts: StopSupervisorOptions = {},
): Promise<SupervisorStop> {
  const request = opts.request ?? supervisorRequest;
  const list = opts.list ?? (() => listWindowsProcesses({ fresh: true }));
  const alive = opts.alive ?? ((pid: number) => isPidAlive(pid, 'win32'));
  const kill =
    opts.kill ??
    ((pid: number) => {
      try {
        process.kill(pid);
      } catch {
        // It exited meanwhile.
      }
    });
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const gone = async (pids: readonly number[], ms: number) => {
    const deadline = now() + ms;
    for (;;) {
      const served = (await request(home, 'status', { timeoutMs: 1000 })).kind;
      if (!pids.some(alive) && served === 'absent') return true;
      if (now() >= deadline) return false;
      await sleep(100);
    }
  };
  const answer = await request(home, 'shutdown');
  if (answer.kind === 'foreign')
    throw new Error('the supervisor pipe of this Puddle home is held by another programme');
  const found = async () =>
    (await list()).filter((each) => isHomeSupervisor(each, home)).map((each) => each.pid);
  let pids = await found();
  if (answer.kind === 'proven') {
    const reported = answer.reply.t === 'supervisor' ? [answer.reply.pid] : [];
    const asked = [...new Set([...reported, ...pids])];
    if (await gone(asked, opts.graceMs ?? 60_000)) return 'stopped';
    pids = await found();
  } else if (pids.length === 0) {
    if (answer.kind === 'absent') return 'absent';
    throw new Error('the supervisor pipe of this Puddle home is held but does not answer');
  }
  for (const pid of pids) kill(pid);
  if (await gone(pids, opts.terminateGraceMs ?? 5000)) return 'stopped';
  throw new Error(
    `the Puddle supervisor could not be stopped (pid ${pids.join(', ') || 'unknown'})`,
  );
}

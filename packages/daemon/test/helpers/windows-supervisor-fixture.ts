import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { RuntimeLaunch, SupervisorResponse } from '@puddle/shared';
import { atomicPrivateJson, readPrivateJson } from '@puddle/shared/node';
import {
  isPidAlive,
  listWindowsProcesses,
  supervisorRequest,
  system32Path,
} from '@puddle/shared/node/platform';
import { compileConptyHelper } from '../../scripts/build-conpty-helper.mjs';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { runtimeServiceName } from '../../src/runtime/lifecycle/supervisor.js';
import { OWNER_PROCESS_FILE, ownerProcessSchema } from '../../src/supervision/windows/owners.js';
import { admitFixtureOwner, bundleDir } from './runtime-fixture.js';

/**
 * The resident Windows supervisor in a temporary home, for the real Windows
 * suites (stage 2 plan, S2-8): the runtime fixture's bundled
 * `supervisor.mjs` (test/helpers/windows-supervisor-entry.ts), which may
 * start the bundle's `puddler.mjs` with this node. No daemon, scheduled task
 * or WMI is involved. Import runtime-fixture.ts first: it builds the bundle.
 *
 * A supervisor started as a detached child of a test lands in the job the
 * test run's shell is in, which the ConPTY helper cannot show is safe (S2-3),
 * so it reports itself `contained` and starts no owner. One that is to start
 * owners therefore runs under the job host (test/helpers/job-host.cs) in a
 * job that allows breakaway and does not kill on close, and one that is to be
 * contained under a job that kills on close.
 */

export type SupervisorJob = 'detached' | 'breakaway-ok' | 'kill-on-close';

export interface StartedSupervisor {
  /** What the test started: the supervisor itself, or the job host running it. */
  child: ChildProcess;
  exited: Promise<number | null>;
  stderr(): string;
}

const started: StartedSupervisor[] = [];
const directories: string[] = [];
let jobHostExe: string | undefined;

/** The job host, compiled once per test file into a temporary directory. */
export function jobHost(): string {
  if (jobHostExe && existsSync(jobHostExe)) return jobHostExe;
  const dir = mkdtempSync(join(tmpdir(), 'puddle-supervisor-job-host-'));
  directories.push(dir);
  jobHostExe = compileConptyHelper(join(dir, 'job-host.exe'), {
    source: fileURLToPath(new URL('./job-host.cs', import.meta.url)),
  }) as string;
  return jobHostExe;
}

/** What a supervisor (and the owners it starts) runs with: nothing of this run's agent session. */
export function supervisorEnvironment(): NodeJS.ProcessEnv {
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  return {
    SystemRoot: root,
    PATH: `${dirname(process.execPath)};${join(root, 'System32')}`,
    // A shell in an owner's terminal runs a programme only by an extension listed here.
    PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
    ComSpec: join(root, 'System32', 'cmd.exe'),
    windir: root,
    TEMP: process.env.TEMP ?? tmpdir(),
    TMP: process.env.TMP ?? tmpdir(),
    // The real profile: a home inside it needs no permission check (security.ts).
    ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
  };
}

export function startSupervisor(
  home: string,
  job: SupervisorJob = 'breakaway-ok',
  env: NodeJS.ProcessEnv = supervisorEnvironment(),
): StartedSupervisor {
  const script = join(bundleDir, 'supervisor.mjs');
  const args = [script, '--home', home];
  const child =
    job === 'detached'
      ? spawn(process.execPath, args, {
          detached: true,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          env,
        })
      : spawn(jobHost(), [job, process.execPath, ...args], {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          env,
        });
  let errors = '';
  child.stderr!.on('data', (chunk: Buffer) => (errors = (errors + chunk.toString()).slice(-4096)));
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
    child.once('error', () => resolve(null));
  });
  const made = { child, exited, stderr: () => errors };
  started.push(made);
  return made;
}

/** The supervisor's log, for failure messages. */
export function supervisorLog(home: string): string {
  try {
    return readFileSync(join(home, 'logs', 'supervisor.log'), 'utf8').slice(-4096);
  } catch {
    return '(no supervisor log)';
  }
}

/** Until the home's supervisor answers with its proof. */
export async function waitForSupervisor(
  home: string,
  made?: StartedSupervisor,
  ms = 30_000,
): Promise<SupervisorResponse> {
  const deadline = Date.now() + ms;
  for (;;) {
    const answer = await supervisorRequest(home, 'status', { timeoutMs: 2000 });
    if (answer.kind === 'proven' && answer.reply.t === 'supervisor') return answer.reply;
    if (made && made.child.exitCode !== null) {
      throw new Error(
        `supervisor exited ${made.child.exitCode}: ${made.stderr()} ${supervisorLog(home)}`,
      );
    }
    if (Date.now() > deadline) {
      throw new Error(`supervisor did not answer: ${made?.stderr() ?? ''} ${supervisorLog(home)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** One proven reply of the home's supervisor, or a thrown reason. */
export async function ask(
  home: string,
  t: Parameters<typeof supervisorRequest>[1],
  runtimeId?: string,
): Promise<SupervisorResponse> {
  const answer = await supervisorRequest(home, t, {
    ...(runtimeId ? { runtimeId } : {}),
    timeoutMs: 90_000,
  });
  if (answer.kind !== 'proven' || answer.reply.t !== 'supervisor') {
    throw new Error(`supervisor ${t}: ${JSON.stringify(answer)} ${supervisorLog(home)}`);
  }
  return answer.reply;
}

/**
 * Records `launch` as a `windows` owner the supervisor may start: dispatched,
 * with this node and the bundle's `puddler.mjs`, and admitted to runtime
 * memory as the launcher would.
 */
export function recordWindowsRuntime(home: string, launch: RuntimeLaunch): void {
  const directory = runtimeDirectory(home, launch.identity.runtime_id);
  atomicPrivateJson(join(directory, 'launch.json'), launch);
  atomicPrivateJson(join(directory, 'supervisor.json'), {
    format: 1,
    identity: launch.identity,
    kind: 'windows',
    name: runtimeServiceName(home, launch.identity, 'windows'),
    domain: null,
    node_path: process.execPath,
    entry_path: join(bundleDir, 'puddler.mjs'),
    state: 'dispatched',
  });
  admitFixtureOwner(home, launch.identity.runtime_id);
}

/** `taskkill /F`, as a crash would end a process. */
export async function forceKill(pid: number): Promise<void> {
  await promisify(execFile)(system32Path('taskkill.exe'), ['/F', '/PID', String(pid)], {
    windowsHide: true,
  }).catch(() => {});
}

/** Until `pid` no longer runs. */
export async function waitForExit(pid: number, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (isPidAlive(pid)) {
    if (Date.now() > deadline) throw new Error(`process ${pid} still runs`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Stops every supervisor this file started: a proven `shutdown` first, then
 * the process (and a job host) by force. Owners are the test's to stop.
 */
export async function stopSupervisors(homes: readonly string[]): Promise<void> {
  for (const home of homes) {
    const answer = await supervisorRequest(home, 'status', { timeoutMs: 2000 });
    if (answer.kind === 'proven' && answer.reply.t === 'supervisor') {
      const pid = answer.reply.pid;
      await supervisorRequest(home, 'shutdown', { timeoutMs: 5000 });
      await waitForExit(pid, 15_000).catch(() => forceKill(pid));
    }
  }
  for (const made of started.splice(0)) {
    if (made.child.exitCode === null && made.child.signalCode === null) {
      const exited = once(made.child, 'exit');
      made.child.kill();
      await exited;
    }
  }
}

/** Removes the job host's directory (after every supervisor it ran has stopped). */
export function removeJobHost(): void {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  jobHostExe = undefined;
}

/**
 * Waits for the owner a supervisor recorded for `id` to exit, ending it by
 * force (only while its pid still names the recorded process) when it does
 * not within `ms`.
 */
export async function awaitRecordedOwner(home: string, id: string, ms = 20_000): Promise<void> {
  let record: { pid: number | null; created_at_ms: number | null };
  try {
    record = ownerProcessSchema.parse(
      readPrivateJson(join(home, 'runtimes', id, OWNER_PROCESS_FILE)),
    );
  } catch {
    return;
  }
  const { pid, created_at_ms: createdAtMs } = record;
  if (pid === null) return;
  try {
    await waitForExit(pid, ms);
  } catch {
    const table = await listWindowsProcesses({ fresh: true });
    if (table.some((entry) => entry.pid === pid && entry.createdAtMs === createdAtMs)) {
      await forceKill(pid);
    }
  }
}

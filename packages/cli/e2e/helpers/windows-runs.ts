import { spawn, type ChildProcess } from 'node:child_process';
import {
  listWindowsProcesses,
  stopWindowsProcessTree,
  windowsProcessTree,
  type WindowsProcess,
} from '@puddle/shared/node/platform';

/**
 * The Windows end-to-end tests' commands, each run hidden under the stage 2 job host
 * (packages/daemon/test/helpers/job-host.cs) in a job that allows breakaway. That job does not
 * kill on close: the detached supervisor a `launch` starts stays in it (libuv's detached spawn
 * leaves only its own job), and a job that killed on close would end the supervisor with the
 * CLI that started it. Ending the job host by its handle therefore leaves its CLI running.
 * These helpers end a command with its whole tree, and find what a run left, by pid and
 * creation time from one process table, never by a pid alone.
 */
export interface JobHostRun {
  child: ChildProcess;
  output(): string;
  exited: Promise<number | null>;
  /** This process's clock just before the job host was started. */
  startedAtMs: number;
  /** When the job host exited, once it has. */
  exitedAtMs?: number;
}

/** Starts `program args` hidden under the job host, in a job that allows breakaway. */
export function startUnderJobHost(
  jobHost: string,
  program: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): JobHostRun {
  const startedAtMs = Date.now();
  const child = spawn(jobHost, ['breakaway-ok', program, ...args], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const run: JobHostRun = {
    child,
    output: () => output,
    exited: Promise.resolve(null),
    startedAtMs,
  };
  run.exited = new Promise<number | null>((done) => {
    child.once('exit', (code) => {
      run.exitedAtMs = Date.now();
      done(code);
    });
    child.once('error', () => {
      run.exitedAtMs ??= Date.now();
      done(null);
    });
  });
  return run;
}

const running = (run: JobHostRun) => run.child.exitCode === null && run.child.signalCode === null;

/**
 * Ends a command still running with everything below it: its CLI and their descendants by pid
 * and creation time from one table, and the job host by the handle the test holds. Waits at
 * most 10 s for the job host to exit.
 */
export async function endJobHostRun(run: JobHostRun): Promise<void> {
  if (running(run) && run.child.pid !== undefined)
    await stopWindowsProcessTree(run.child.pid, {
      processes: listWindowsProcesses,
      root: { startedAtMs: run.startedAtMs },
      endRoot: () => run.child.kill(),
    }).catch(() => run.child.kill());
  await Promise.race([run.exited, new Promise((done) => setTimeout(done, 10_000))]);
}

/** Waits for a command, ending it and its tree when it outlives `ms`. */
export async function finishJobHostRun(
  run: JobHostRun,
  ms: number,
): Promise<{ code: number | null; output: string }> {
  const code = await Promise.race([
    run.exited,
    new Promise<null>((done) => setTimeout(() => done(null), ms)),
  ]);
  if (code === null) await endJobHostRun(run);
  return { code, output: run.output() };
}

/**
 * What a run left in one table: anything whose command line names `scratch` (a frontend's
 * console, an owner, a helper, the supervisor), anything still below a job host it started
 * (a CLI names the built CLI, not the scratch path), and `also` (the frontend a launcher record
 * names, which the caller has matched by its command line).
 */
export function jobHostLeftovers(
  table: readonly WindowsProcess[],
  scratch: string,
  runs: readonly JobHostRun[],
  also: readonly WindowsProcess[] = [],
): WindowsProcess[] {
  const needle = scratch.toLowerCase();
  const found = new Map<string, WindowsProcess>();
  const add = (entry: WindowsProcess) => {
    if (entry.pid !== process.pid && entry.createdAtMs !== null)
      found.set(`${entry.pid}@${entry.createdAtMs}`, entry);
  };
  for (const entry of table) if (entry.commandLine?.toLowerCase().includes(needle)) add(entry);
  for (const run of runs)
    if (run.child.pid !== undefined)
      for (const entry of windowsProcessTree(table, {
        pid: run.child.pid,
        startedAtMs: run.startedAtMs,
        ...(run.exitedAtMs === undefined ? {} : { exitedAtMs: run.exitedAtMs }),
      }))
        add(entry);
  for (const entry of also) add(entry);
  return [...found.values()];
}

/** Ends each process, and what is below it, by its pid and creation time. */
export async function endProcesses(entries: readonly WindowsProcess[]): Promise<void> {
  for (const entry of entries)
    await stopWindowsProcessTree(entry.pid, {
      processes: listWindowsProcesses,
      root: { createdAtMs: entry.createdAtMs },
    }).catch(() => {});
}

/** A path or command line in one spelling: lower case, backslashes. */
const spelling = (text: string) => text.toLowerCase().replaceAll('/', '\\');

const namesCli = (entry: WindowsProcess, cli: string) =>
  entry.commandLine !== null && spelling(entry.commandLine).includes(spelling(cli));

/** The processes launcher records named, each once, when its command line names this build's CLI. */
export function recordedFrontends(
  table: readonly WindowsProcess[],
  recorded: readonly ({ pid: number } | null)[],
  cli: string,
): WindowsProcess[] {
  const pids = new Set(recorded.flatMap((entry) => (entry === null ? [] : [entry.pid])));
  return table.filter((entry) => pids.has(entry.pid) && namesCli(entry, cli));
}

/**
 * Every process running this build's CLI that started at or after `sinceMs`. The owner never
 * runs a worktree's built CLI, so these are the run's own. They catch what no job host tree
 * reaches: a detached `refresh` and the frontend it starts, whose parents have exited, and
 * whose command lines name the built CLI but not the scratch home.
 */
export function builtCliProcesses(
  table: readonly WindowsProcess[],
  cli: string,
  sinceMs: number,
): WindowsProcess[] {
  return table.filter(
    (entry) =>
      entry.pid !== process.pid &&
      entry.createdAtMs !== null &&
      entry.createdAtMs >= sinceMs &&
      namesCli(entry, cli),
  );
}

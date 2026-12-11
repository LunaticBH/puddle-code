import { spawn } from 'node:child_process';
import type { RuntimeSupervisor } from '@puddle/shared';
import { runCompilationCommand, type CompilationCommandRunner } from '../../compilation/process.js';
import { createWindowsProcess, type WindowsTaskOptions } from '@puddle/shared/node/platform';
import type { InheritedJob } from '../../pty/conpty-jobs.js';
import {
  describeEntryJobUnknown,
  entryJob,
  entryJobUnknown,
  type EntryJobUnknown,
} from '../../pty/entry-job.js';
import { windowsCommandLine } from '../../pty/pty-spawn.js';

/** Seams of a Windows detached dispatch; production asks WMI. */
export interface DetachedDispatchOptions {
  platform?: NodeJS.Platform;
  /** createWindowsProcess by default; tests capture the command line. */
  createProcess?: (
    commandLine: string,
    directory: string,
    opts?: WindowsTaskOptions,
  ) => Promise<number>;
}

/**
 * The command line WMI hands CreateProcess for a detached Windows owner: the
 * programme always quoted (CreateProcess must not search for it), then each
 * argument quoted as libuv quotes it (pty-spawn.ts).
 */
export function detachedRuntimeCommandLine(home: string, record: RuntimeSupervisor): string {
  const program = record.node_path;
  if (program.includes('"')) throw new Error('Invalid runtime executable path');
  return `"${program}" ${windowsCommandLine([
    record.entry_path,
    '--home',
    home,
    '--runtime',
    record.identity.runtime_id,
  ])}`;
}

/** Dispatch only. Authenticated adoption establishes readiness, never the spawn event. */
export async function dispatchDetachedRuntime(
  home: string,
  record: RuntimeSupervisor,
  environment?: NodeJS.ProcessEnv,
  options: DetachedDispatchOptions = {},
): Promise<void> {
  if ((options.platform ?? process.platform) === 'win32') {
    // A detached libuv child stays in every job its launcher is in, and a job
    // that kills on close would end the owner with the daemon. WMI creates the
    // process outside the daemon's jobs (stage 2 plan, S2-9). It starts with
    // the user's default environment rather than `environment`; the launch
    // record carries what terminals need. A refusal refuses the launch, never
    // falling back to a spawn that would share the daemon's lifetime.
    await (options.createProcess ?? createWindowsProcess)(
      detachedRuntimeCommandLine(home, record),
      home,
    );
    return;
  }
  await new Promise<void>((resolve, reject) => {
    // windows-hide-exempt: POSIX only (Windows owners start through WMI above, hidden)
    const child = spawn(
      record.node_path,
      [record.entry_path, '--home', home, '--runtime', record.identity.runtime_id],
      {
        cwd: home,
        env: environment,
        detached: true,
        stdio: 'ignore',
      },
    );
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** Only proves separation from the launching group, not logout/cgroup survival. */
export async function requireIndependentProcessGroup(
  home: string,
  run: CompilationCommandRunner = runCompilationCommand,
): Promise<void> {
  const result = await run({
    file: '/bin/ps',
    args: ['-o', 'pgid=', '-p', String(process.pid)],
    cwd: home,
    timeoutMs: 3000,
    maxOutputBytes: 128,
  });
  if (
    result.exitCode !== 0 ||
    result.stderr ||
    !/^\s*[1-9][0-9]*\s*$/.test(result.stdout) ||
    Number(result.stdout.trim()) !== process.pid
  )
    throw new Error('Runtime is not in its own process group');
}

/**
 * The Windows counterpart of requireIndependentProcessGroup for a
 * `host_session` owner (stage 2 plan, S2-7): Windows has no hang-up or
 * process group, but a process in a job that kills on close ends when that
 * job's last handle closes, which is how a launcher's end would take the
 * owner with it (libuv's own job for every non-detached child, a terminal's
 * or a CI runner's job). The ConPTY helper, started detached, reads the job
 * this process was started in (conpty-jobs.ts, `inheritedJob`), and the
 * owner's entry takes that reading before it starts any child
 * (pty/entry-job.ts, runtime/index.ts): this check uses it, never a later
 * read, which an owner that has run `reg.exe` for its boot read could get
 * wrong. It fails closed: an unknown answer (no reading taken at the entry,
 * no helper, no answer, or a job the helper cannot show is this process's)
 * refuses, as a kill-on-close job does, and the refusal says which. The
 * entry reading allows the helper a stalled start (entry-job.ts). Only one job is read, so this proves
 * no more than that job's lifetime, as the process group check proves no
 * more than separation from the launching group. Windows only; the job
 * reader is injectable for tests.
 */
export async function requireNoKillOnCloseJob(
  readJob: () => Promise<InheritedJob | null> = entryJob,
  // Another reader's reason is its caller's to give.
  whyUnknown: () => Promise<EntryJobUnknown | null> = readJob === entryJob
    ? entryJobUnknown
    : async () => null,
): Promise<void> {
  const job = await readJob();
  if (job === null) {
    const why = await whyUnknown().catch(() => null);
    throw new Error(
      `Runtime job is unknown${why === null ? '' : ` (${describeEntryJobUnknown(why)})`}, ` +
        'so it may end with its launcher',
    );
  }
  if (job.killOnClose) throw new Error('Runtime is in a job that ends it with its launcher');
}

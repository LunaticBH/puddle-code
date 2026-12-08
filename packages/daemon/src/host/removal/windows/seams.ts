import { tmpdir } from 'node:os';
import {
  currentWindowsUserSid,
  inspectWindowsDirectory,
  isPidAlive,
  listWindowsProcesses,
  runWindowsPowerShell,
  supervisorServiceRequest,
  testSupervision,
  type PowerShellRunner,
  type SupervisorServiceAnswer,
  type WindowsDirectoryInspection,
  type WindowsProcess,
} from '@puddle/shared/node/platform';
import type { SupervisorV2Verb } from '@puddle/shared';
import { hostPipeServed } from '../../startup/windows.js';

/**
 * What Windows host removal reaches outside this process (stage 4 plan,
 * S4-11). Production uses the real ones; tests replace each, so that no test
 * reads or changes Task Scheduler, a real supervisor or a real home.
 */
export interface WindowsRemovalSeams {
  /** Runs the fixed Task Scheduler scripts (windows/task.ts). */
  powershell?: PowerShellRunner;
  /** One version 2 request to the home's supervisor. */
  supervisor?: (home: string, t: SupervisorV2Verb) => Promise<SupervisorServiceAnswer>;
  /** Whether anything serves the home's host pipe (a daemon of the home runs). */
  hostPipeServed?: (home: string) => Promise<boolean>;
  /** A fresh process table. */
  processes?: () => Promise<readonly WindowsProcess[]>;
  /** Whether a pid names a live process. */
  alive?: (pid: number) => boolean;
  /** This user's SID. */
  userSid?: () => string;
  /** The owner and DACL of a directory and, with `owners`, the first entry inside outside them. */
  acl?: (path: string, owners?: readonly string[]) => WindowsDirectoryInspection;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type ResolvedWindowsRemovalSeams = Required<WindowsRemovalSeams>;

/**
 * Task Scheduler refused without being asked, as the supervision test seam
 * refuses it (windows-supervisor-start.ts): a temporary home under
 * `PUDDLE_TEST_WINDOWS_SUPERVISION` is never matched with a real task.
 */
const refusingPowerShell: PowerShellRunner = async () => ({
  code: 0,
  stdout: JSON.stringify({ error: 'Task Scheduler is refused in tests' }),
  stderr: '',
});

let sid: string | undefined;

export function resolveWindowsRemovalSeams(
  home: string,
  seams: WindowsRemovalSeams = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedWindowsRemovalSeams {
  return {
    powershell:
      seams.powershell ??
      (testSupervision(env, home, tmpdir(), 'win32') ? refusingPowerShell : runWindowsPowerShell),
    supervisor: seams.supervisor ?? ((at, t) => supervisorServiceRequest(at, t)),
    hostPipeServed: seams.hostPipeServed ?? hostPipeServed,
    processes: seams.processes ?? (() => listWindowsProcesses({ fresh: true })),
    alive: seams.alive ?? ((pid) => isPidAlive(pid, 'win32')),
    userSid: seams.userSid ?? (() => (sid ??= currentWindowsUserSid())),
    acl: seams.acl ?? ((path, owners) => inspectWindowsDirectory(path, owners)),
    now: seams.now ?? Date.now,
    sleep: seams.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
  };
}

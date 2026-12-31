import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import { ipcProof } from './security.js';
import { readCurrentWindowsUserSid } from './windows-acl.js';
import {
  registerWindowsTask,
  runWindowsPowerShell,
  windowsTaskXml,
  type WindowsTaskAction,
  type WindowsTaskDefinition,
  type WindowsTaskOptions,
  type WindowsTaskRegistration,
} from './windows-tasks.js';

/**
 * The per-home logon task that starts the resident Windows supervisor
 * (stage 4 plan, S4-8; carried from the fork's windows-supervision.ts,
 * `7909f69a` and `05fae860`). The task runs `bin\current\bin\puddle-hidden.exe`
 * on `bin\current\bin\node.exe daemon\windows-supervisor.mjs --home <home>`,
 * through the junction, so an upgrade needs no new registration.
 * windows-tasks.ts registers and starts it; nothing here reaches Task
 * Scheduler except through an injectable PowerShellRunner.
 */

/** The home's on-disk spelling (GetFinalPathNameByHandle), which every launcher and the task share. */
export function canonicalWindowsHome(
  home: string,
  realpath: (path: string) => string = realpathSync.native,
): string {
  try {
    return realpath(home);
  } catch {
    return win32.resolve(home);
  }
}

/**
 * `Puddle <16 hex>`: one root-folder task per home, whichever spelling names
 * it. Root-folder task names are shared by every account and any of them
 * may create one there, so the name is keyed as the home's pipe names are
 * (docs/engineering/host/windows-native.md, decision 3): an HMAC under the home's private `ipc-key`
 * of the lower-cased canonical home. No server ever answers for the
 * `scheduled-task` scope, and a home path is no challenge one would accept.
 */
export function supervisorTaskName(home: string): string {
  const identity = canonicalWindowsHome(home).toLowerCase();
  return `Puddle ${ipcProof(home, 'scheduled-task', identity).slice(0, 16)}`;
}

/**
 * Why the home's task cannot start its supervisor, if it cannot: Task
 * Scheduler expands `%NAME%` in the command it starts, and a quote or a
 * control character would end or split an argument. Such a home gets no
 * task and is supervised `detached` (S4-9 writes that marker).
 */
export function unschedulableHome(home: string): string | undefined {
  // eslint-disable-next-line no-control-regex -- Refuse control characters at the trust boundary.
  if (/[%"\u0000-\u001f\u007f]/.test(home)) {
    return `Task Scheduler cannot start Puddle for a home whose path holds %, " or a control character: ${home}`;
  }
  return undefined;
}

/** One argument for a Windows command line, by the MSVCRT rules (no `"` inside, see above). */
function quoted(value: string): string {
  return `"${value.replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * `bin\puddle-hidden.exe` (supervision/windows/puddle-hidden.cs): a
 * GUI-subsystem programme, so Windows gives it no console, which runs the
 * command line after its own name hidden and exits with its status.
 */
export const WINDOWLESS_LAUNCHER = 'puddle-hidden.exe';

/** The resident supervisor's bundle in a release tree (scripts/lib/host-archive/layout.mjs). */
export const SUPERVISOR_SCRIPT = 'windows-supervisor.mjs';

/** The supervisor through the `current` junction of the canonical home. */
export function supervisorPaths(home: string): { launcher: string; node: string; script: string } {
  const current = win32.join(canonicalWindowsHome(home), 'bin', 'current');
  return {
    launcher: win32.join(current, 'bin', WINDOWLESS_LAUNCHER),
    node: win32.join(current, 'bin', 'node.exe'),
    script: win32.join(current, 'daemon', SUPERVISOR_SCRIPT),
  };
}

/** What the launcher runs: node.exe on the supervisor, told its home. */
function supervisorArguments(home: string): string {
  const { node, script } = supervisorPaths(home);
  return [quoted(node), quoted(script), '--home', quoted(canonicalWindowsHome(home))].join(' ');
}

/** The one action the home's task may have: the windowless launcher on the supervisor. */
export function supervisorTaskAction(home: string): WindowsTaskAction {
  return { command: supervisorPaths(home).launcher, arguments: supervisorArguments(home) };
}

/** The launcher's whole command line, for CreateProcess through WMI. */
export function supervisorCommandLine(home: string): string {
  const action = supervisorTaskAction(home);
  return `${quoted(action.command)} ${action.arguments}`;
}

/**
 * The task: started at the user's logon with an interactive token and least
 * privilege, never doubled (IgnoreNew), no time limit, on battery too, at
 * priority 4 (normal; Task Scheduler's default 7 runs agents and builds
 * below normal). windowsTaskXml fixes every setting but these.
 */
export function supervisorTaskDefinition(
  home: string,
  userSid: string,
  workingDirectory: string = homedir(),
): WindowsTaskDefinition {
  const canonical = canonicalWindowsHome(home);
  return {
    description:
      `Puddle: starts the resident supervisor for ${canonical} at logon, which runs the ` +
      'daemon (and the remote-access connector while it is enabled) and restarts them after a crash.',
    userSid,
    ...supervisorTaskAction(home),
    workingDirectory,
    priority: 4,
  };
}

/**
 * A task of the home's name as Task Scheduler reports it, before anything
 * trusts it: whose it is (its principal translated to a SID and compared
 * with this user's) and its one action. A fixed script: every value travels
 * in an environment variable (the windows-tasks.ts pattern).
 */
const INSPECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}',
  '$name = $env:PUDDLE_TASK_NAME',
  '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  "$out = @{ state = 'absent'; own = $false; actions = 0; execute = ''; arguments = ''; error = '' }",
  'try {',
  "  $task = Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue",
  '  if ($task) {',
  '    $out.state = [string]$task.State',
  '    $id = [string]$task.Principal.UserId',
  "    if ($id -notmatch '^S-1-\\d+(-\\d+)+$') {",
  '      try { $id = (New-Object Security.Principal.NTAccount($id)).Translate([Security.Principal.SecurityIdentifier]).Value } catch { $id = "" }',
  '    }',
  '    $out.own = $id -eq $me',
  '    $actions = @($task.Actions)',
  '    $out.actions = $actions.Count',
  '    if ($actions.Count -ge 1) {',
  '      $out.execute = [string]$actions[0].Execute',
  '      $out.arguments = [string]$actions[0].Arguments',
  '    }',
  '  }',
  '} catch { $out.error = $_.Exception.Message }',
  '$out | ConvertTo-Json -Compress',
].join('\n');

/** The fixed scripts of this module, for tests that parse them with PowerShell's own parser. */
export const SUPERVISOR_TASK_SCRIPTS = { inspect: INSPECT_SCRIPT } as const;

/** What a task of the home's name is: none, this user's (with its action), or another account's. */
export type SupervisorTaskInspection =
  { state: 'absent' } | { state: 'own' | 'foreign'; actions: number; action: WindowsTaskAction };

/** Reads the task of the home's name; throws when Task Scheduler cannot be read. */
export async function inspectSupervisorTask(
  home: string,
  opts: WindowsTaskOptions = {},
): Promise<SupervisorTaskInspection> {
  const result = await (opts.powershell ?? runWindowsPowerShell)(
    INSPECT_SCRIPT,
    { PUDDLE_TASK_NAME: supervisorTaskName(home) },
    opts.timeoutMs ?? 60_000,
  );
  const line = result.stdout
    .split(/\r?\n/)
    .map((each) => each.trim())
    .filter((each) => each.startsWith('{'))
    .pop();
  let report: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
    if (typeof parsed === 'object' && parsed !== null) report = parsed as Record<string, unknown>;
  } catch {
    report = undefined;
  }
  if (report === undefined) {
    const reason = result.stderr.trim().split(/\r?\n/)[0] || `exit status ${String(result.code)}`;
    throw new Error(`Windows PowerShell could not run (${reason})`);
  }
  if (typeof report.error === 'string' && report.error !== '')
    throw new Error(`Task Scheduler could not be read (${report.error})`);
  if (report.state === 'absent') return { state: 'absent' };
  return {
    state: report.own === true ? 'own' : 'foreign',
    actions: typeof report.actions === 'number' ? report.actions : 0,
    action: {
      command: typeof report.execute === 'string' ? report.execute : '',
      arguments: typeof report.arguments === 'string' ? report.arguments : '',
    },
  };
}

/**
 * Whether an action is one the fork's installer registered: its launcher on
 * `daemon\supervisor.mjs`, or an earlier one running `daemon\puddled.mjs`
 * directly. Such a home is recognised and never rewritten (stage 4 plan,
 * "Fork-era homes").
 */
export function isForkEraSupervisorAction(action: WindowsTaskAction): boolean {
  const text = `${action.command} ${action.arguments}`.replace(/\//g, '\\').toLowerCase();
  return /\\daemon\\(?:supervisor|puddled)\.mjs\b/.test(text);
}

/** The same action, compared as Task Scheduler and PowerShell's `-eq` compare it: case aside. */
function sameAction(a: WindowsTaskAction, b: WindowsTaskAction): boolean {
  return (
    a.command.toLowerCase() === b.command.toLowerCase() &&
    a.arguments.toLowerCase() === b.arguments.toLowerCase()
  );
}

/** Why registration did not happen, when it was refused before Task Scheduler was changed. */
export type SupervisorTaskRefusal = 'unschedulable' | 'foreign' | 'fork-era' | 'other-action';

export interface SupervisorTaskRegistration extends WindowsTaskRegistration {
  refused?: SupervisorTaskRefusal;
}

export const FORK_ERA_TASK_MESSAGE =
  'This Puddle home was installed by an earlier Windows port, whose scheduled task this version ' +
  'never rewrites. Remove that installation by hand (unregister its "Puddle" task in Task ' +
  'Scheduler, stop its supervisor and move the home aside), then install again.';

/**
 * Register (or refresh) the home's task, optionally starting it. It trusts a
 * task of the name only when this user registered it and its one action is
 * exactly this home's supervisor command line: another account's task, a
 * fork-era action or any other action is refused before Task Scheduler is
 * changed. A home Task Scheduler cannot start is refused too.
 */
export async function registerSupervisorTask(
  home: string,
  opts: WindowsTaskOptions & {
    start?: boolean;
    startWaitMs?: number;
    userSid?: string;
    workingDirectory?: string;
  } = {},
): Promise<SupervisorTaskRegistration> {
  const refuse = (refused: SupervisorTaskRefusal, error: string): SupervisorTaskRegistration => ({
    registered: false,
    disabled: false,
    refused,
    error,
  });
  const problem = unschedulableHome(canonicalWindowsHome(home));
  if (problem !== undefined) return refuse('unschedulable', problem);
  const action = supervisorTaskAction(home);
  let existing: SupervisorTaskInspection;
  let sid: string;
  try {
    existing = await inspectSupervisorTask(home, opts);
    sid = opts.userSid ?? (await readCurrentWindowsUserSid());
  } catch (err) {
    return { registered: false, disabled: false, error: (err as Error).message };
  }
  if (existing.state === 'foreign')
    return refuse('foreign', 'a scheduled task of this name runs as another account');
  if (existing.state === 'own' && !(existing.actions === 1 && sameAction(existing.action, action)))
    return isForkEraSupervisorAction(existing.action)
      ? refuse('fork-era', FORK_ERA_TASK_MESSAGE)
      : refuse('other-action', 'the scheduled task of this name runs another programme');
  const name = supervisorTaskName(home);
  try {
    return await registerWindowsTask(
      name,
      windowsTaskXml(name, supervisorTaskDefinition(home, sid, opts.workingDirectory)),
      { ...opts, action },
    );
  } catch (err) {
    return { registered: false, disabled: false, error: (err as Error).message };
  }
}

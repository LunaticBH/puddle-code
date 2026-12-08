import { runWindowsPowerShell, type PowerShellRunner } from '@puddle/shared/node/platform';

/**
 * The home's logon task as host removal sees it (stage 4 plan, S4-11): its
 * exported definition, its owner and its one action, read before anything
 * trusts it; its deletion only while it is still exactly that task; and its
 * re-registration from the recorded definition, never over another task of
 * the name. Fixed scripts: every value travels in an environment variable
 * (the windows-tasks.ts pattern), so PowerShell never parses a path or XML
 * as code. The runner is the seam tests replace: no test changes a task.
 */

const PRELUDE = [
  "$ErrorActionPreference = 'Stop'",
  'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}',
  '$name = $env:PUDDLE_TASK_NAME',
  '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  'function Get-TaskOwner($task) {',
  '  $id = [string]$task.Principal.UserId',
  "  if ($id -notmatch '^S-1-\\d+(-\\d+)+$') {",
  '    try { $id = (New-Object Security.Principal.NTAccount($id)).Translate([Security.Principal.SecurityIdentifier]).Value } catch { $id = "" }',
  '  }',
  '  return $id',
  '}',
];

/**
 * The task of the exact name in the root folder: its owner's SID, this
 * user's SID, its actions and its definition as Export-ScheduledTask gives
 * it, as UTF-8 in base64. Absent is a state, never an error.
 */
const EXPORT_SCRIPT = [
  ...PRELUDE,
  "$out = @{ state = 'absent'; owner = ''; me = $me; actions = 0; execute = ''; arguments = ''; xml = ''; error = '' }",
  'try {',
  "  $task = Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue",
  '  if ($task) {',
  "    $out.state = 'present'",
  '    $out.owner = Get-TaskOwner $task',
  '    $actions = @($task.Actions)',
  '    $out.actions = $actions.Count',
  '    if ($actions.Count -ge 1) {',
  '      $out.execute = [string]$actions[0].Execute',
  '      $out.arguments = [string]$actions[0].Arguments',
  '    }',
  "    $xml = [string](Export-ScheduledTask -TaskName $name -TaskPath '\\')",
  '    $out.xml = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($xml))',
  '  }',
  '} catch { $out.error = $_.Exception.Message }',
  '$out | ConvertTo-Json -Compress',
].join('\n');

/**
 * Delete the task only while it is this user's, runs exactly the recorded
 * action and still exports the recorded definition: anything else is
 * reported and left alone. An absent task is reported as such.
 */
const UNREGISTER_SCRIPT = [
  ...PRELUDE,
  "$out = @{ state = 'absent'; removed = $false; error = '' }",
  'try {',
  "  $task = Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue",
  '  if ($task) {',
  "    $out.state = 'present'",
  '    $actions = @($task.Actions)',
  "    $xml = [string](Export-ScheduledTask -TaskName $name -TaskPath '\\')",
  '    $exported = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($xml))',
  '    if ((Get-TaskOwner $task) -ne $env:PUDDLE_TASK_OWNER -or $me -ne $env:PUDDLE_TASK_OWNER) {',
  "      $out.error = 'the scheduled task of this name belongs to another account'",
  '    } elseif ($actions.Count -ne 1 -or [string]$actions[0].Execute -ne $env:PUDDLE_TASK_COMMAND -or [string]$actions[0].Arguments -ne $env:PUDDLE_TASK_ARGUMENTS) {',
  "      $out.error = 'the scheduled task of this name runs another programme'",
  '    } elseif ($exported -cne $env:PUDDLE_TASK_SOURCE) {',
  "      $out.error = 'the scheduled task of this name changed since the removal review'",
  '    } else {',
  "      Unregister-ScheduledTask -TaskName $name -TaskPath '\\' -Confirm:$false",
  '      $out.removed = $true',
  '    }',
  '  }',
  '} catch { $out.error = $_.Exception.Message }',
  '$out | ConvertTo-Json -Compress',
].join('\n');

/**
 * Register the recorded definition (UTF-8 in base64) under the name, never
 * replacing a task that exists: without -Force, Register-ScheduledTask
 * refuses an existing name as well.
 */
const REGISTER_SCRIPT = [
  ...PRELUDE,
  "$out = @{ registered = $false; error = '' }",
  'try {',
  "  if (Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue) {",
  "    $out.error = 'a scheduled task of this name already exists'",
  '  } else {',
  '    $xml = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:PUDDLE_TASK_SOURCE))',
  "    $null = Register-ScheduledTask -TaskName $name -TaskPath '\\' -Xml $xml",
  '    $out.registered = $true',
  '  }',
  '} catch { $out.error = $_.Exception.Message }',
  '$out | ConvertTo-Json -Compress',
].join('\n');

/** Every fixed script, for tests that parse them with PowerShell's own parser. */
export const REMOVAL_TASK_SCRIPTS = {
  export: EXPORT_SCRIPT,
  unregister: UNREGISTER_SCRIPT,
  register: REGISTER_SCRIPT,
} as const;

/**
 * Bound on an exported definition: the home's task is about 2 KB. The
 * unregister and register scripts receive it base64-encoded in one
 * environment variable, whose value Windows limits to 32,767 characters, so
 * the bound keeps its base64 form (21,848 characters at 16 KiB) well inside
 * that, and a larger task is refused at review, before anything is recorded.
 */
export const REMOVAL_TASK_XML_BYTES = 16 * 1024;

/** The longest value one Windows environment variable holds. */
export const WINDOWS_ENVIRONMENT_VALUE_CHARS = 32_767;

export type RemovalTask =
  | { state: 'absent'; me: string }
  | {
      state: 'present';
      me: string;
      owner: string;
      actions: number;
      execute: string;
      arguments: string;
      /** Export-ScheduledTask's definition, UTF-8 in base64. */
      source: string;
    };

const TIMEOUT_MS = 60_000;

async function report(
  powershell: PowerShellRunner | undefined,
  script: string,
  env: Record<string, string>,
): Promise<Record<string, unknown>> {
  const result = await (powershell ?? runWindowsPowerShell)(script, env, TIMEOUT_MS);
  const line = result.stdout
    .split(/\r?\n/)
    .map((each) => each.trim())
    .filter((each) => each.startsWith('{'))
    .pop();
  let parsed: unknown;
  try {
    parsed = line === undefined ? undefined : JSON.parse(line);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'object' || parsed === null)
    throw new Error('Task Scheduler could not be read');
  const value = parsed as Record<string, unknown>;
  // Bounded: Task Scheduler's own words travel only into the host's private
  // removal output, never into a public reply.
  if (typeof value.error === 'string' && value.error !== '')
    throw new Error(`Task Scheduler refused the request: ${value.error.slice(0, 200)}`);
  return value;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** The home's task as Task Scheduler reports it now. */
export async function exportRemovalTask(
  name: string,
  powershell?: PowerShellRunner,
): Promise<RemovalTask> {
  const value = await report(powershell, EXPORT_SCRIPT, { PUDDLE_TASK_NAME: name });
  const me = text(value.me);
  if (!/^S-1-\d+(-\d+)+$/.test(me)) throw new Error('Task Scheduler could not be read');
  if (value.state === 'absent') return { state: 'absent', me };
  if (value.state !== 'present') throw new Error('Task Scheduler could not be read');
  const source = text(value.xml);
  if (
    source === '' ||
    Buffer.from(source, 'base64').toString('base64') !== source ||
    Buffer.from(source, 'base64').length > REMOVAL_TASK_XML_BYTES
  )
    throw new Error('The scheduled task definition could not be read');
  return {
    state: 'present',
    me,
    owner: text(value.owner),
    actions: typeof value.actions === 'number' ? value.actions : 0,
    execute: text(value.execute),
    arguments: text(value.arguments),
    source,
  };
}

/** Delete the task while it is exactly the reviewed one; resolves whether it was there. */
export async function unregisterRemovalTask(
  name: string,
  expected: { owner: string; command: string; arguments: string; source: string },
  powershell?: PowerShellRunner,
): Promise<boolean> {
  const value = await report(powershell, UNREGISTER_SCRIPT, {
    PUDDLE_TASK_NAME: name,
    PUDDLE_TASK_OWNER: expected.owner,
    PUDDLE_TASK_COMMAND: expected.command,
    PUDDLE_TASK_ARGUMENTS: expected.arguments,
    PUDDLE_TASK_SOURCE: expected.source,
  });
  return value.removed === true;
}

/** Register the recorded definition under the name; refuses an existing task. */
export async function registerRemovalTask(
  name: string,
  source: string,
  powershell?: PowerShellRunner,
): Promise<void> {
  const value = await report(powershell, REGISTER_SCRIPT, {
    PUDDLE_TASK_NAME: name,
    PUDDLE_TASK_SOURCE: source,
  });
  if (value.registered !== true) throw new Error('The scheduled task was not registered');
}

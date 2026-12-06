import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { getEnv, system32Path } from '@puddle/shared/node/platform';
import { windowsShellTokens } from '../../src/agents/windows-hook-command.js';

/**
 * Runs managed hook settings entries the way an agent CLI would. An exec-form
 * entry (`command` plus `args`, Claude Code on Windows) is spawned with no
 * shell. A shell-form entry runs through `/bin/sh -c` on POSIX and, on
 * Windows, through whichever shell is asked for: cmd.exe, Windows PowerShell
 * as Claude Code invokes it, or Git Bash (from Git's install directory, never
 * bare `bash`, which is the WSL launcher on many hosts).
 */
export interface HookEntry {
  command: string;
  args?: string[];
}

export type HookShell = 'sh' | 'cmd' | 'powershell' | 'git-bash';

/** Git for Windows' bash, or null where it is not installed. */
export function gitBashPath(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const root of [getEnv(env, 'ProgramFiles', 'win32'), getEnv(env, 'ProgramW6432', 'win32')]) {
    if (!root) continue;
    const bash = win32.join(root, 'Git', 'bin', 'bash.exe');
    if (existsSync(bash)) return bash;
  }
  return null;
}

/** The variables a Windows child needs to start Node and open sockets at all. */
export function hookEnv(env: Record<string, string>): Record<string, string> {
  if (process.platform !== 'win32') return env;
  const base: Record<string, string> = {};
  for (const name of ['SystemRoot', 'windir', 'PATHEXT', 'ComSpec', 'TEMP', 'TMP']) {
    const value = getEnv(process.env, name, 'win32');
    if (value !== undefined) base[name] = value;
  }
  return { ...base, ...env };
}

export function spawnHook(
  entry: HookEntry,
  env: Record<string, string>,
  shell: HookShell = process.platform === 'win32' ? 'cmd' : 'sh',
  cwd?: string,
): ChildProcess {
  const options: SpawnOptions = { env: hookEnv(env), cwd, stdio: ['pipe', 'pipe', 'pipe'] };
  if (entry.args) return spawn(entry.command, entry.args, { ...options, windowsHide: true });
  switch (shell) {
    case 'sh':
      // windows-hide-exempt: POSIX only (the sh hook form)
      return spawn('/bin/sh', ['-c', entry.command], options);
    case 'cmd':
      return spawn(system32Path('cmd.exe'), ['/d', '/s', '/c', `"${entry.command}"`], {
        ...options,
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
    case 'powershell':
      return spawn(
        system32Path(win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe')),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', entry.command],
        { ...options, windowsHide: true },
      );
    case 'git-bash': {
      const bash = gitBashPath();
      if (!bash) throw new Error('Git Bash is not installed');
      return spawn(bash, ['-c', entry.command], { ...options, windowsHide: true });
    }
  }
}

export interface HookResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export async function runHook(
  entry: HookEntry,
  input: string,
  env: Record<string, string>,
  shell?: HookShell,
  cwd?: string,
): Promise<HookResult> {
  const child = spawnHook(entry, env, shell, cwd);
  let stdout = '',
    stderr = '';
  child.stdout!.on('data', (data) => {
    stdout += String(data);
  });
  child.stderr!.on('data', (data) => {
    stderr += String(data);
  });
  child.stdin!.end(input);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  return { code, stdout, stderr };
}

/**
 * The tokens of a hook entry in any form (exec-form args, a POSIX
 * single-quoted line or a Windows shell string), for reading its trailing
 * managed arguments.
 */
export function hookArgs(entry: HookEntry): string[] {
  if (entry.args) return entry.args;
  if (process.platform === 'win32') {
    const tokens = windowsShellTokens(entry.command);
    if (tokens) return tokens;
  }
  return [...entry.command.matchAll(/'((?:[^']|'\\'')*)'/g)].map((match) =>
    match[1]!.replaceAll("'\\''", "'"),
  );
}

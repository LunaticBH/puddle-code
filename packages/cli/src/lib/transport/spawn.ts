import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { resolveSpawn, setEnv, UnsafeCmdArgumentError } from '@puddle/shared/node/platform';
import { CliError } from '../types.js';

/**
 * `spawn` for the ssh and scp clients. POSIX spawns exactly as given. Windows
 * resolves the programme through PATHEXT (never the working directory) and
 * unwraps npm-style `.cmd` shims to `node <script>` (docs/windows.md,
 * decision 9), so a configured wrapper works and arguments never pass
 * through cmd.exe. Any other batch file runs through cmd.exe with strict
 * quoting, and an argument cmd.exe cannot carry (the CVE-2024-27980 class)
 * is refused with a `CliError` rather than escaped. `shell` is never set.
 *
 * `platform` is the OS this process runs on (injected in tests), not the
 * platform an SSH transport shapes its argv for.
 */
export function spawnClient(
  file: string,
  args: readonly string[],
  options: SpawnOptions,
  platform: NodeJS.Platform = process.platform,
): ChildProcess {
  if (platform !== 'win32') {
    // windows-hide-exempt: POSIX only, where Node ignores windowsHide; callers pass their own
    return spawn(file, [...args], options);
  }
  let resolved;
  try {
    resolved = resolveSpawn(file, args, { platform, env: options.env ?? process.env });
  } catch (err) {
    if (!(err instanceof UnsafeCmdArgumentError)) throw err;
    throw new CliError(
      'ssh_unreachable',
      `could not run ${file}: ${err.message}`,
      'configure ssh as an .exe, or as an npm-style .cmd shim',
    );
  }
  let env = options.env;
  if (resolved.env) {
    env = { ...(options.env ?? process.env) };
    for (const [name, value] of Object.entries(resolved.env)) setEnv(env, name, value, platform);
  }
  // windows-hide-exempt: the caller decides (SshTransport.hideConsole), keeping a terminal CLI's console for prompts
  return spawn(resolved.file, resolved.args, {
    ...options,
    ...(env ? { env } : {}),
    ...(resolved.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    shell: false,
  });
}

/** The console device a Windows process opens when it has a console. */
export const CONSOLE_OUTPUT = '\\\\.\\CONOUT$';

/**
 * Whether this process has a console right now, on Windows. A detached
 * frontend or a graphical embedder has none: an ssh child would then get a
 * new, visible console window, and could not prompt on any terminal. Checked
 * the way the daemon's git runner checks it (`git/exec.ts`). Always true
 * off Windows, where the question does not arise.
 */
export function consoleAttached(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return true;
  try {
    closeSync(openSync(CONSOLE_OUTPUT, 'r+'));
    return true;
  } catch {
    return false;
  }
}

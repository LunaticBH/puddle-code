import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import {
  childProcessTree,
  findExecutable,
  resolveSpawn,
  setEnv,
  UnsafeCmdArgumentError,
} from '@puddle/shared/node/platform';
import { CliError } from '../types.js';

/** Real executables only: a bare name finds one of these before any batch file. */
const PROGRAMME_EXTENSIONS = '.COM;.EXE';

/** How a Windows client's child was started, for the stops and checks below. */
interface ClientSpawn {
  /** Through `cmd.exe /d /s /c` (a batch file that is not an npm-style shim). */
  readonly viaCmd: boolean;
  /** This process's clock just before `spawn`. */
  readonly startedAtMs: number;
  /** The tree stop a `kill` began, for a child started through cmd.exe. */
  stopping: Promise<void> | null;
}

const clientSpawns = new WeakMap<ChildProcess, ClientSpawn>();

/**
 * `spawn` for the ssh and scp clients. POSIX spawns exactly as given. Windows
 * resolves a bare programme name to a real `.exe` or `.com` anywhere on PATH
 * first, so a batch file earlier on PATH never takes the place of an
 * executable (the plan: never through cmd.exe when an `.exe` exists). Only
 * when PATH has none does a batch file count: an npm-style `.cmd` shim is
 * unwrapped to `node <script>` (docs/engineering/host/windows-native.md, decision 9), so arguments
 * never pass through cmd.exe, and any other batch file runs through cmd.exe
 * with strict quoting, refusing with a `CliError` an argument cmd.exe cannot
 * carry (the CVE-2024-27980 class) rather than escaping it. Lookup uses
 * absolute PATH entries only; a bare name found on none of them is refused
 * before anything starts, so it never reaches libuv's search of the working
 * directory. `shell` is never set.
 *
 * A child started through cmd.exe is not the ssh itself but its parent:
 * Windows ends no descendants with it. Its `kill` therefore stops the tree
 * (`killProcessTree`), so a forwarder never outlives its tunnel holding the
 * local port and a session to the host; `clientStopped` resolves when that
 * stop has finished.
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
  const lookupEnv = options.env ?? process.env;
  let target = file;
  if (isBareName(file)) {
    const programme = findExecutable(file, {
      platform,
      env: lookupEnv,
      pathext: PROGRAMME_EXTENSIONS,
    });
    if (programme !== null) target = programme;
    else if (findExecutable(file, { platform, env: lookupEnv }) === null) {
      throw new CliError(
        'ssh_unreachable',
        `could not run ${file}: it was not found on PATH`,
        `install the OpenSSH client, or put ${file} in a folder named by an absolute PATH entry`,
      );
    }
  }
  let resolved;
  try {
    resolved = resolveSpawn(target, args, { platform, env: lookupEnv });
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
  const viaCmd = resolved.windowsVerbatimArguments === true;
  const startedAtMs = Date.now();
  // windows-hide-exempt: the caller decides (SshTransport.hideConsole), keeping a terminal CLI's console for prompts
  const child = spawn(resolved.file, resolved.args, {
    ...options,
    ...(env ? { env } : {}),
    ...(viaCmd ? { windowsVerbatimArguments: true } : {}),
    shell: false,
  });
  const record: ClientSpawn = { viaCmd, startedAtMs, stopping: null };
  clientSpawns.set(child, record);
  if (viaCmd) stopTreeOnKill(child, record);
  return child;
}

/** A name with no directory part: one PATH decides. */
function isBareName(file: string): boolean {
  return file !== '' && !/[\\/]/.test(file) && !/^[A-Za-z]:/.test(file);
}

/**
 * Makes `child.kill` stop the whole tree, cmd.exe first (through its own
 * handle) and then what it started. Every caller's kill, an exec timeout and
 * an abort signal included, reaches it this way.
 */
function stopTreeOnKill(child: ChildProcess, record: ClientSpawn): void {
  const endRoot = child.kill.bind(child);
  const tree = childProcessTree(
    {
      get pid() {
        return child.pid;
      },
      kill: endRoot,
      once: child.once.bind(child),
    },
    record.startedAtMs,
  );
  child.kill = () => {
    record.stopping ??= tree.kill();
    return child.exitCode === null && child.signalCode === null;
  };
}

/**
 * Resolves once a `kill` of `child` has finished: at once for a child that
 * runs ssh directly (TerminateProcess is synchronous), and after its tree
 * stop for one started through cmd.exe.
 */
export function clientStopped(child: ChildProcess): Promise<void> {
  return clientSpawns.get(child)?.stopping ?? Promise.resolve();
}

/**
 * When a Windows client's `child` started its programme through cmd.exe,
 * this process's clock just before it did; null for any other child.
 */
export function startedThroughCmd(child: ChildProcess): number | null {
  const record = clientSpawns.get(child);
  return record?.viaCmd ? record.startedAtMs : null;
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

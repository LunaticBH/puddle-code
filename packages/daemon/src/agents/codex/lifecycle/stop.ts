import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  imageSubsystem,
  isGuiSubsystem,
  listWindowsProcesses,
  windowsProcessTree,
  type ChildProcessTree,
  type WindowsProcess,
} from '@puddle/shared/node/platform';
import { stopOwnConsole, type OwnConsoleDeps } from '../../../pty/own-console.js';

/**
 * Ending the Codex app-server the runtime started (docs/engineering/host/windows-native.md,
 * decision 8). The runtime must not release conversation ownership while
 * the server still executes tools, so every stop awaits the launcher's
 * exit; signalling alone does not establish it.
 *
 * POSIX sends SIGTERM to the process the runtime started, which npm's
 * launcher (`node codex.js`) passes on to the native server it runs, and
 * SIGKILL after {@link CODEX_STOP_FORCE_MS}.
 *
 * Windows has no SIGTERM, and TerminateProcess on the native server leaves
 * the commands it runs for the agent behind. The server is started hidden
 * with no inherited stdio (agentSpawnSpec), so it has a console of its own,
 * which the native server and its commands inherit: that console stands for
 * its POSIX process group (pty/own-console.ts). The stop ends the launcher
 * by its own handle and what the ConPTY helper finds attached to that
 * console; never a GUI programme or what one started, nor what left the
 * console (a detached process, or one in a console of its own).
 *
 * Without the helper, or when it finds no console of the launcher's to go
 * by, npm's launcher (node.exe running codex.js) has its direct native child
 * ended first, by pid, only while the launcher runs and the process table
 * vouches for that child (created since the launcher, a console programme,
 * not its console's host): the launcher holds the child's handle until it
 * sees it exit, so no other process holds that pid meanwhile. Any other
 * launcher (a native codex.exe, as winget, Scoop and the GitHub releases
 * install it) is the server itself and ends alone, by its handle: nothing
 * then tells which of the commands it runs are on its console. Ending a
 * node launcher also ends its non-detached children through libuv's
 * kill-on-close job.
 *
 * Whatever the console stop is doing, the launcher ends by its handle once
 * {@link CODEX_STOP_FORCE_MS} has passed, as POSIX's SIGKILL does, and the
 * stop resolves once the launcher has exited and the console stop has
 * settled, so nothing it started keeps running past the runtime's dispose.
 */

/** The app-server process the runtime started. */
export interface CodexAppServer {
  readonly child: ChildProcess;
  /** What identifies it on Windows: childProcessTree, created around its spawn. */
  readonly tree: Pick<ChildProcessTree, 'root'>;
}

export interface CodexStopDeps extends OwnConsoleDeps {
  /** Ends one process by pid, without the helper; TerminateProcess through `process.kill` by default. */
  terminate?: (pid: number) => void;
  /** Arms the forced end's deadline; returns its cancel. `setTimeout` by default. */
  setDeadline?: (ms: number, fire: () => void) => () => void;
}

/** POSIX's SIGKILL, Windows' end by handle: after this long the launcher is forced. */
export const CODEX_STOP_FORCE_MS = 1500;

function armDeadline(deps: Pick<CodexStopDeps, 'setDeadline'>, fire: () => void): () => void {
  if (deps.setDeadline) return deps.setDeadline(CODEX_STOP_FORCE_MS, fire);
  const timer = setTimeout(fire, CODEX_STOP_FORCE_MS);
  return () => clearTimeout(timer);
}

/** Ends the app-server and awaits its exit; see above. Never rejects on Windows. */
export async function stopCodexAppServer(
  server: CodexAppServer,
  platform: NodeJS.Platform = process.platform,
  deps: CodexStopDeps = {},
): Promise<void> {
  const { child } = server;
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  if (platform !== 'win32') {
    child.kill('SIGTERM');
    const cancel = armDeadline(deps, () => child.kill('SIGKILL'));
    try {
      await exited;
    } finally {
      cancel();
    }
    return;
  }
  const launcher = codexLauncher(child);
  const cancel = armDeadline(deps, launcher.end);
  try {
    await endCodexServerWindows(server, launcher, deps);
    await exited.catch(() => undefined);
  } finally {
    cancel();
  }
}

/** Ending the launcher by its handle, and whether that has been asked. */
export interface CodexLauncher {
  end(): void;
  ended(): boolean;
}

export function codexLauncher(child: Pick<ChildProcess, 'kill'>): CodexLauncher {
  let ended = false;
  return {
    end: () => {
      ended = true;
      try {
        child.kill();
      } catch {
        // Exited meanwhile.
      }
    },
    ended: () => ended,
  };
}

/**
 * The Windows stop without awaiting the launcher's exit: ends what is
 * attached to its console, or its native server by pid, then the launcher
 * through `launcher` (its handle). Never rejects.
 */
export async function endCodexServerWindows(
  server: CodexAppServer,
  launcher: CodexLauncher,
  deps: CodexStopDeps = {},
): Promise<void> {
  const { child } = server;
  const endLauncher = launcher.end;
  const pid = child.pid;
  if (pid === undefined) return;
  const root = () => ({ pid, ...server.tree.root() });
  // Read again once the table has been: the launcher's exit may be noted meanwhile.
  const stop = await stopOwnConsole(root, endLauncher, deps);
  if (stop === 'ended') return;
  const processes = deps.processes ?? listWindowsProcesses;
  let table: readonly WindowsProcess[];
  try {
    table = await processes({ fresh: true });
  } catch {
    endLauncher();
    return;
  }
  const tree = windowsProcessTree(table, root());
  const running = tree[0]?.pid === pid ? tree[0] : undefined;
  if (!running) {
    // It has exited, and its pid may be another process's now.
    endLauncher();
    return;
  }
  const servers: WindowsProcess[] = [];
  if (running.name.toLowerCase() === 'node.exe') {
    const subsystem = deps.subsystem ?? imageSubsystem;
    for (const entry of tree) {
      if (entry === running || entry.ppid !== pid) continue;
      if (entry.name.toLowerCase() === 'conhost.exe') continue;
      const kind = await subsystem(entry).catch(() => null);
      if (kind !== null && !isGuiSubsystem(kind)) servers.push(entry);
    }
  }
  // Only while the launcher runs, never ended (the deadline may have passed
  // meanwhile), does it vouch for its children's pids.
  if (!launcher.ended() && child.exitCode === null && child.signalCode === null) {
    const terminate = deps.terminate ?? ((target: number) => void process.kill(target));
    for (const entry of servers) {
      try {
        terminate(entry.pid);
      } catch {
        // Exited meanwhile.
      }
    }
  }
  endLauncher();
}

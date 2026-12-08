import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolvePaths } from '../../paths.js';
import { readRuntime } from '../../runtime-file.js';
import { controllerReleased } from '../shutdown/targets.js';
import { readDetachedDaemonPid } from '../shutdown/detached.js';

/** The started daemon, as the helper that spawned it sees it. Never signalled. */
export interface DetachedDaemonChild {
  pid: number;
  /** The child has exited, as its own exit event reported it. */
  exited(): boolean;
}

/** Starts the selected daemon detached. Tests inject one. */
export type DetachedDaemonSpawner = (
  executable: string,
  log: string,
  home: string,
) => DetachedDaemonChild;

/** How long a started daemon may take to hold the controller claim and record its port. */
export const DETACHED_START_MS = 60_000;

/**
 * As install.sh's nohup branch does: detached from this helper's session, with no inherited
 * descriptor but its output appended to the same log. The installation lock is not passed
 * on, so a long-lived daemon never holds installer exclusion.
 */
export const spawnDetachedDaemon: DetachedDaemonSpawner = (executable, log, home) => {
  const output = openSync(log, 'a', 0o600);
  try {
    const child = spawn(executable, [], {
      cwd: homedir(),
      detached: true,
      env: { ...process.env, PUDDLE_HOME: home },
      stdio: ['ignore', output, output],
      windowsHide: true,
    });
    let exited = false;
    // A failed exec is reported through the missing pid below, never as an uncaught event.
    child.on('error', () => {
      exited = true;
    });
    child.on('exit', () => {
      exited = true;
    });
    child.unref();
    if (!child.pid) throw new Error('The selected daemon did not start');
    return { pid: child.pid, exited: () => exited };
  } finally {
    closeSync(output);
  }
};

/** Whether a process with this pid exists. Read from /proc, never probed with a signal. */
export function detachedProcessExists(pid: number, platform = process.platform): boolean {
  // Without /proc nothing can show the recorded daemon has gone, so it counts as live.
  if (platform !== 'linux') return true;
  return existsSync(`/proc/${pid}`);
}

export interface DetachedStartOptions {
  spawn?: DetachedDaemonSpawner;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  processExists?: (pid: number) => boolean;
}

/**
 * P4: start a daemon that no service manager supervises (an installer nohup marker). The
 * caller holds the update, installer and controller exclusion, so no live daemon of this
 * home holds the claim. A daemon both install records still name and that still exists may
 * be booting before it takes the claim, so it is refused before anything starts. The
 * controller claim is released only for the one start. The caller's other exclusion is kept
 * until the new daemon has recorded its port while holding the claim, so a second start
 * cannot race it. Only then is its pid written, as install.sh writes it. It is never
 * signalled, and a daemon that exits or does not take control in time is reported.
 */
export async function startDetachedDaemon(
  home: string,
  options: DetachedStartOptions & {
    requireCurrent(): Promise<void>;
    releaseController(): void;
  },
): Promise<void> {
  const executable = join(home, 'bin/current/puddled');
  if (!statSync(executable).isFile()) throw new Error('The selected daemon is not installed');
  const paths = resolvePaths(home);
  const recorded = await readDetachedDaemonPid(home);
  if (
    recorded !== null &&
    readRuntime(paths)?.pid === recorded &&
    (options.processExists ?? detachedProcessExists)(recorded)
  )
    throw new Error('The recorded daemon may still be running');
  const logs = join(home, 'logs');
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  await options.requireCurrent();
  options.releaseController();
  const child = (options.spawn ?? spawnDetachedDaemon)(
    executable,
    join(logs, 'puddled.out.log'),
    home,
  );
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  const deadline = now() + DETACHED_START_MS;
  for (;;) {
    if (child.exited()) throw new Error('The started daemon exited before it took control');
    // The daemon records its port only after it holds the claim. The claim is probed only
    // then, so this probe never takes it from a daemon still starting.
    if (readRuntime(paths)?.pid === child.pid) {
      if (controllerReleased(home)) throw new Error('The started daemon does not hold control');
      break;
    }
    if (now() >= deadline) throw new Error('The started daemon did not take control in time');
    await sleep(100);
  }
  const record = join(home, 'puddled.pid');
  const temporary = `${record}.${child.pid}.tmp`;
  writeFileSync(temporary, `${child.pid}\n`, { mode: 0o600 });
  renameSync(temporary, record);
}

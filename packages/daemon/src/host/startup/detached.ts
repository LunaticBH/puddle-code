import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Starts the selected daemon detached and answers its pid. Tests inject one. */
export type DetachedDaemonSpawner = (executable: string, log: string, home: string) => number;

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
    });
    // A failed exec is reported through the missing pid below, never as an uncaught event.
    child.on('error', () => {});
    child.unref();
    if (!child.pid) throw new Error('The selected daemon did not start');
    return child.pid;
  } finally {
    closeSync(output);
  }
};

/**
 * P4: start a daemon that no service manager supervises (an installer nohup marker). The
 * caller holds the update, installer and controller exclusion, so no live daemon of this
 * home exists. It releases the controller claim only for the one start, which the new
 * daemon takes. The recorded pid is written as install.sh writes it, never signalled.
 */
export async function startDetachedDaemon(
  home: string,
  options: {
    requireCurrent(): Promise<void>;
    releaseController(): void;
    spawn?: DetachedDaemonSpawner;
  },
): Promise<void> {
  const executable = join(home, 'bin/current/puddled');
  if (!statSync(executable).isFile()) throw new Error('The selected daemon is not installed');
  const logs = join(home, 'logs');
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  await options.requireCurrent();
  options.releaseController();
  const pid = (options.spawn ?? spawnDetachedDaemon)(
    executable,
    join(logs, 'puddled.out.log'),
    home,
  );
  const record = join(home, 'puddled.pid');
  const temporary = `${record}.${pid}.tmp`;
  writeFileSync(temporary, `${pid}\n`, { mode: 0o600 });
  renameSync(temporary, record);
}

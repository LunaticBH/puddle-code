import { relayDaemonUpgradePrompt } from './daemon-upgrade-prompt.js';
import { requestFrontendShutdown, requestInvitation } from '../lib/auth/launcher.js';
import { clientHome, prepareClientHome } from '../lib/paths.js';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { openBrowser } from '../lib/serve/browser.js';
import { sleep } from '../lib/transport/net.js';
import {
  checkFrontend,
  frontendLogPath,
  isPidAlive,
  isRecordedProcess,
  readFrontendRecord,
  removeFrontendRecord,
  type FrontendRecord,
} from '../lib/registry.js';
import { requirePromptlessSsh, SshTransport } from '../lib/transport/ssh.js';
import { CliError, type Logger } from '../lib/types.js';

/**
 * Backgrounding a frontend: `puddle launch` re-execs itself detached
 * (stdio to ~/.puddle/logs/frontend-<target>.log), streams that log to the
 * launching terminal until the child's registry record turns ready, prints
 * the URL and exits — the terminal may then close. SSH auth warms the control
 * master before detaching; daemon update approval uses the parent terminal
 * through a private IPC pipe until startup completes.
 */

const FRONTEND_CHILD_ENV = 'PUDDLE_FRONTEND_CHILD';
// An older launcher may re-exec the upgraded CLI before it exits.
const LEGACY_CHILD_ENV = 'PUDDLE_COCKPIT_CHILD';
/** How long a background start may take — first-time bootstrap downloads a release. */
const READY_TIMEOUT_MS = 300_000;

/** True inside the detached re-exec: run the frontend, don't detach again. */
export function isFrontendChild(env: Record<string, string | undefined> = process.env): boolean {
  return env[FRONTEND_CHILD_ENV] === '1' || env[LEGACY_CHILD_ENV] === '1';
}

export function killHint(target: string): string {
  return target === 'local' ? 'stop it with: puddle kill' : `stop it with: puddle kill ${target}`;
}

export async function launchDetached(opts: {
  target: string;
  noBrowser: boolean;
  logger: Logger;
  /**
   * The argv the detached child runs; defaults to this process's own. Needed
   * when the launching command is not what the child should run — `refresh`
   * re-execs the rebuilt start/connect, not another refresh.
   */
  argv?: string[];
}): Promise<number> {
  const { target, logger } = opts;

  const existing = readFrontendRecord(target);
  if (existing !== null) {
    const liveness = await checkFrontend(existing);
    if (liveness === 'running' && existing.launcherPath) {
      logger.info(`a frontend for ${target} is already running at ${existing.origin ?? '?'}`);
      await presentInvitation(existing, opts.noBrowser, logger);
      logger.info(killHint(target));
      return 0;
    }
    if (liveness === 'starting') {
      logger.info(
        `a frontend for ${target} is already starting (pid ${existing.pid}) — puddle list to watch it`,
      );
      return 0;
    }
    if (liveness === 'running' && !existing.launcherPath) await terminateFrontend(existing);
    if (liveness === 'unverified') {
      // A live pid we cannot identify — never silently discard its record.
      throw new CliError(
        'already_running',
        `something holds the frontend record for ${target} (pid ${existing.pid}) but did not answer at ${existing.origin ?? 'its recorded origin'}`,
        `if it is defunct: puddle kill ${target === 'local' ? 'local' : target}`,
      );
    }
    removeFrontendRecord(target); // dead — safe to prune
  }

  // Auth prompts need this terminal: open the ssh control master before
  // detaching, so the TTY-less child only ever attaches to a live master.
  // Windows OpenSSH has no master, so there the background child must
  // authenticate every connection itself, without prompting: refuse now,
  // while the user can still read why (stage 4 plan, S4-10).
  if (target !== 'local') {
    if (process.platform === 'win32') (await requirePromptlessSsh(target)).dispose();
    else await new SshTransport(target).open();
  }

  const logFile = frontendLogPath(target);
  prepareClientHome();
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, 'w');
  const argv = opts.argv ?? process.argv.slice(2);
  // Windows: `detached` stays, because a child that is not detached joins
  // libuv's kill-on-close job and would end when this launcher exits. A
  // detached child has no console at all (DETACHED_PROCESS), so everything
  // the frontend starts must hide its own console (scripts/check-windows-hide.mjs).
  const child = spawn(process.execPath, [process.argv[1] ?? '', ...argv], {
    detached: true,
    stdio: ['ignore', fd, fd, 'ipc'],
    env: { ...process.env, [FRONTEND_CHILD_ENV]: '1' },
    windowsHide: true,
  });
  closeSync(fd);
  child.unref();
  if (child.pid === undefined) {
    throw new CliError('frontend_launch_failed', 'could not spawn the background frontend process');
  }

  logger.info(`starting the frontend for ${target} in the background…`);
  const stopPromptRelay = relayDaemonUpgradePrompt(child);
  let record: FrontendRecord | null;
  try {
    record = await followStartup(target, child.pid, logFile);
  } finally {
    stopPromptRelay();
  }

  if (record === null || record.status !== 'ready') {
    if (record?.status === 'error') {
      logger.warn(record.message ?? 'the frontend failed to start');
      if (record.hint !== undefined) logger.info(`  hint: ${record.hint}`);
    } else {
      logger.warn(`the frontend did not report ready — its log: ${logFile}`);
    }
    logger.info('  (a run that stays on this terminal: add --foreground)');
    // Clean up only OUR child's record — never a racing launch's.
    const current = readFrontendRecord(target);
    if (current !== null && current.pid === child.pid) removeFrontendRecord(target);
    return 1;
  }

  const arrow = target === 'local' ? '' : ` → ${target}`;
  logger.info(`Puddle frontend at ${record.origin ?? '?'}${arrow} — running in the background`);
  await presentInvitation(record, opts.noBrowser, logger);
  logger.info(killHint(target));
  return 0;
}

/**
 * Tail the child's log to this terminal while polling its registry record;
 * resolves when the record leaves 'starting' (or the child dies / times out).
 */
async function followStartup(
  target: string,
  childPid: number,
  logFile: string,
): Promise<FrontendRecord | null> {
  let offset = 0;
  const relay = () => {
    try {
      const buf = readFileSync(logFile);
      if (buf.length > offset) {
        process.stderr.write(buf.subarray(offset));
        offset = buf.length;
      }
    } catch {
      // The child recreates the file only after we opened it; a read race is fine.
    }
  };
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    relay();
    const record = readFrontendRecord(target);
    if (record !== null && record.pid === childPid && record.status !== 'starting') return record;
    if (!isPidAlive(childPid)) {
      relay();
      const last = readFrontendRecord(target);
      return last !== null && last.pid === childPid ? last : null;
    }
    await sleep(200);
  }
  const last = readFrontendRecord(target);
  return last !== null && last.pid === childPid ? last : null;
}

/**
 * A UI-triggered refresh: hand the frontend's replacement to a detached
 * `puddle refresh` process and let it take over — it stops THIS process, then
 * detaches a fresh frontend on the same UI port. The child-env marker is
 * STRIPPED: the refresh process is a launcher, not a frontend, even when
 * spawned from a detached frontend that carries the marker itself. Its output
 * appends to the frontend log, so the whole swap reads as one story there.
 */
export function spawnDetachedRefresh(target: string, argv: string[], refreshId: string): void {
  const logFile = frontendLogPath(target);
  prepareClientHome();
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, 'a');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PUDDLE_REFRESH_ID: refreshId,
    PUDDLE_INTERNAL_REFRESH: '1',
  };
  delete env[FRONTEND_CHILD_ENV];
  delete env[LEGACY_CHILD_ENV];
  const child = spawn(process.execPath, [process.argv[1] ?? '', ...argv], {
    detached: true,
    stdio: ['ignore', fd, fd],
    env,
    windowsHide: true,
  });
  closeSync(fd);
  child.unref();
}

/**
 * SIGTERM (the frontend's clean-shutdown path), escalate to SIGKILL after 10s.
 * Windows cannot deliver SIGTERM (process.kill is TerminateProcess there), so
 * it asks over the launcher pipe instead, and forces only a process that is
 * provably the recorded frontend: pids are recycled quickly there.
 */
export async function terminateFrontend(
  record: FrontendRecord,
  options: TerminateOptions = {},
): Promise<void> {
  if ((options.platform ?? process.platform) === 'win32')
    return terminateWindowsFrontend(record, options);
  try {
    process.kill(record.pid, 'SIGTERM');
  } catch {
    // Already gone — the record removal below is all that's left to do.
  }
  // An attached daemon may spend up to five seconds draining its PTYs before
  // the frontend closes its remaining resources, so leave headroom for that
  // graceful path before forcing the client process down.
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && isPidAlive(record.pid)) await sleep(100);
  if (isPidAlive(record.pid)) {
    try {
      process.kill(record.pid, 'SIGKILL');
    } catch {
      // Gone between the check and the kill.
    }
  }
  removeRecordWeActedOn(record);
}

/**
 * `puddle kill`: stop each frontend in turn. A Windows frontend that cannot
 * be proven is refused (terminateWindowsFrontend) rather than forced; that
 * refusal is reported and the remaining frontends are still stopped, so
 * `--all` never leaves the rest running because of one. Any refusal fails
 * the command at the end; a single one keeps its own message and hint.
 */
export async function killFrontends(
  victims: readonly FrontendRecord[],
  logger: Logger,
  terminate: (record: FrontendRecord) => Promise<void> = terminateFrontend,
): Promise<void> {
  const refused: Array<{ target: string; error: CliError }> = [];
  for (const victim of victims) {
    try {
      await terminate(victim);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      refused.push({ target: victim.target, error });
      if (victims.length > 1) {
        logger.warn(`could not stop the frontend for ${victim.target}: ${error.message}`);
        if (error.hint !== undefined) logger.warn(`  hint: ${error.hint}`);
      }
      continue;
    }
    const where = victim.target === 'local' ? 'this machine' : victim.target;
    logger.info(
      victim.daemonLifetime === 'frontend'
        ? `stopped the frontend for ${victim.target} — daemon data remains on ${where}; interrupted sessions can resume on the next launch`
        : `stopped the frontend for ${victim.target} — sessions keep running on ${where}`,
    );
  }
  if (refused.length === 0) return;
  if (victims.length === 1) throw refused[0]!.error;
  throw new CliError(
    refused[0]!.error.code,
    `could not stop ${refused.length} of ${victims.length} frontends: ${refused.map((r) => r.target).join(', ')}`,
    'see the warnings above, then run: puddle list',
  );
}

/** Test seams for terminateFrontend; production passes none. */
export interface TerminateOptions {
  platform?: NodeJS.Platform;
  /** How long the graceful stop may take before a proven frontend is forced (10 s). */
  graceMs?: number;
  /** Whether the record's pid is still the frontend that wrote it (registry.ts). */
  identity?: (record: FrontendRecord) => Promise<boolean | null>;
  /** Whether the recorded origin still echoes the recorded nonce (registry.ts). */
  verified?: (record: FrontendRecord) => Promise<boolean>;
  /** The launcher `shutdown` request. */
  requestShutdown?: (record: FrontendRecord & { launcherPath: string }) => Promise<void>;
  alive?: (pid: number) => boolean;
  /** TerminateProcess; its ssh.exe children share libuv's kill-on-close job. */
  force?: (pid: number) => void;
}

/**
 * The Windows stop. A pid that names another process now, or no process,
 * leaves only the record to remove. A frontend is asked over its proven
 * launcher pipe (`requestFrontendShutdown`, S4-4) and given the POSIX
 * path's grace; only then, and only when the process table still shows the
 * recorded process (or the origin still echoes its nonce when the table
 * cannot be read), is it ended. Without that proof nothing is forced.
 */
async function terminateWindowsFrontend(
  record: FrontendRecord,
  options: TerminateOptions,
): Promise<void> {
  const alive = options.alive ?? ((pid: number) => isPidAlive(pid, 'win32'));
  const identity = options.identity ?? ((r: FrontendRecord) => isRecordedProcess(r, 'win32'));
  const verified =
    options.verified ??
    (async (r: FrontendRecord) => (await checkFrontend(r, 'win32')) === 'running');
  const proven = async (): Promise<boolean | 'gone'> => {
    if (!alive(record.pid)) return 'gone';
    const same = await identity(record);
    if (same === false) return 'gone';
    return same === true || (await verified(record));
  };
  const first = await proven();
  if (first === 'gone') return removeRecordWeActedOn(record);
  if (!first)
    throw new CliError(
      'frontend_launch_failed',
      `cannot confirm that pid ${record.pid} is the frontend for ${record.target}`,
      'stop it in Task Manager if it is, then run: puddle list',
    );
  if (record.launcherPath !== undefined) {
    const request =
      options.requestShutdown ??
      ((r: FrontendRecord & { launcherPath: string }) =>
        requestFrontendShutdown(clientHome(), r.launcherPath));
    // A refused or unanswered request is followed by the proven force below.
    await request({ ...record, launcherPath: record.launcherPath }).catch(() => undefined);
  }
  // The same headroom as the POSIX path, for an attached daemon's drain.
  const deadline = Date.now() + (options.graceMs ?? 10_000);
  while (Date.now() < deadline && alive(record.pid)) await sleep(100);
  // Checked again: the pid may have been released and reused while we waited.
  const last = await proven();
  if (last === false)
    throw new CliError(
      'frontend_launch_failed',
      `pid ${record.pid} did not stop and can no longer be confirmed as the frontend for ${record.target}`,
      'stop it in Task Manager if it is, then run: puddle list',
    );
  if (last === true) {
    try {
      (options.force ?? ((pid: number) => process.kill(pid)))(record.pid);
    } catch {
      // Gone between the check and the kill.
    }
  }
  removeRecordWeActedOn(record);
}

/**
 * Remove only the record we acted on: a new frontend for the same target
 * may have registered while we waited (the old one's shutdown already
 * removed its own record) — its entry is not ours to delete.
 */
function removeRecordWeActedOn(record: FrontendRecord): void {
  const current = readFrontendRecord(record.target);
  if (current === null || current.pid === record.pid) removeFrontendRecord(record.target);
}

async function presentInvitation(
  record: FrontendRecord,
  noBrowser: boolean,
  logger: Logger,
): Promise<void> {
  if (process.env.PUDDLE_INTERNAL_REFRESH === '1') return;
  if (!record.launcherPath)
    throw new CliError(
      'frontend_launch_failed',
      'Run puddle refresh to replace this older frontend',
    );
  const url = await requestInvitation(clientHome(), record.launcherPath);
  if (noBrowser) logger.info(`open: ${url}`);
  else openBrowser(url);
}

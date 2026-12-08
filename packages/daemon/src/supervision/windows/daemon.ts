import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { closeSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { win32 } from 'node:path';
import { z } from 'zod';
import { PROTOCOL_VERSION } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { requestHostShutdown, type HostShutdownResult } from '@puddle/shared/node/host-control';
import {
  DAEMON_ALREADY_ACTIVE_EXIT,
  WindowsSelectorError,
  daemonEnvironment,
  listWindowsProcesses,
  openRotated,
  readSelector,
  setEnv,
  windowsInstallLayout,
  type SelectedGeneration,
  type WindowsProcessSource,
} from '@puddle/shared/node/platform';
import { ServiceRefusal, type SupervisedChild } from './service.js';

/**
 * `puddled` as the resident Windows supervisor's child (stage 4 plan, S4-7).
 * Every start resolves the release afresh from `bin\current` (readSelector),
 * so a restart after an upgrade runs the new one, and refuses executables
 * that do not lie inside `bin\versions`. The daemon is not detached: like a
 * unit's main process, it ends with its supervisor, whose next start runs a
 * new one that adopts the runtime owners. It starts with daemonEnvironment
 * and an absolute PUDDLE_HOME, writes its output to the rotated
 * `logs\puddled.out.log`, and its pid and creation time are recorded in the
 * private `daemon-process.json` while it runs. A stop asks over host control
 * (`shutdown`, application 28.41); the supervisor's grace and the handle
 * follow (service.ts).
 */

export const DAEMON_PROCESS_FILE = 'daemon-process.json';

export const daemonProcessSchema = z
  .object({
    format: z.literal(1),
    pid: z.number().int().positive().max(0xffffffff),
    created_at_ms: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    /** The generation directory's name under `bin\versions`. */
    generation: z.string().min(1).max(256),
    node_path: z.string().min(1).max(4096),
    entry_path: z.string().min(1).max(4096),
  })
  .strict();
export type DaemonProcess = z.infer<typeof daemonProcessSchema>;

/** Why a daemon's exit is not restarted, or null (service.ts `clean`). */
export function daemonExitIsClean(code: number | null): string | null {
  if (code === 0) return 'it was asked to stop';
  if (code === DAEMON_ALREADY_ACTIVE_EXIT) return 'another puddled serves this home';
  return null;
}

/** The release `bin\current` selects: its node.exe and puddled bundle, checked to lie inside it. */
export interface DaemonRelease {
  generation: string;
  node: string;
  entry: string;
}

export interface WindowsDaemonOptions {
  home: string;
  log(line: string): void;
  /** The supervisor's environment, from which the daemon's is made. */
  env?: NodeJS.ProcessEnv;
  spawn?: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  processes?: WindowsProcessSource;
  /** Reads `bin\current` (readSelector by default). */
  select?: (home: string) => SelectedGeneration;
  /** The host-control `shutdown` request (requestHostShutdown by default). */
  shutdown?: (home: string) => Promise<HostShutdownResult>;
  /** How long between asks while the daemon cannot take a shutdown yet; 500 ms. */
  askAgainMs?: number;
  now?: () => number;
  /** A test seam for where the daemon's output goes; the rotated log by default. */
  output?: (file: string) => number;
}

/** Resolves the daemon's executables from the selected release, as `spawn` will run them. */
export function selectedDaemonRelease(
  home: string,
  select: (home: string) => SelectedGeneration = (target) => readSelector(target, 'current'),
): DaemonRelease {
  let generation: SelectedGeneration;
  try {
    generation = select(home);
  } catch (error) {
    if (error instanceof WindowsSelectorError) {
      throw new ServiceRefusal(error.message, error.code === 'unavailable');
    }
    throw error;
  }
  const layout = windowsInstallLayout(home);
  const versions = real(layout.versions);
  const node = win32.join(generation.path, 'bin', 'node.exe');
  const entry = win32.join(generation.path, 'daemon', 'puddled.mjs');
  const checked = [node, entry].map((file) => {
    const resolved = real(file);
    if (resolved === null) throw new ServiceRefusal(`${file} is missing`);
    const path = versions === null ? '..' : win32.relative(versions, resolved);
    const parts = path.split(/[\\/]/);
    if (path === '' || win32.isAbsolute(path) || parts[0] === '..' || parts.length < 2) {
      throw new ServiceRefusal(`${file} does not lie inside ${layout.versions}`);
    }
    return resolved;
  });
  return { generation: generation.name, node: checked[0]!, entry: checked[1]! };
}

function real(path: string): string | null {
  try {
    return existsSync(path) ? realpathSync.native(path) : null;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/** Starts the selected daemon as a SupervisedChild. */
export function windowsDaemonSpawner(
  options: WindowsDaemonOptions,
): () => Promise<SupervisedChild> {
  const { home } = options;
  const layout = windowsInstallLayout(home);
  const recordFile = win32.join(home, DAEMON_PROCESS_FILE);
  const now = options.now ?? Date.now;
  const shutdown =
    options.shutdown ?? ((target) => requestHostShutdown(target, { peer: PROTOCOL_VERSION }));
  return async () => {
    const release = selectedDaemonRelease(home, options.select);
    const env = daemonEnvironment(options.env ?? process.env, home);
    // Told its home always: a supervised process runs in another directory.
    setEnv(env, 'PUDDLE_HOME', layout.home, 'win32');
    const out = (options.output ?? ((file) => openRotated(file)))(
      win32.join(layout.logs, 'puddled.out.log'),
    );
    const startedAt = Date.now();
    let child: ChildProcess;
    try {
      child = (options.spawn ?? nodeSpawn)(release.node, [release.entry], {
        cwd: layout.home,
        windowsHide: true,
        stdio: ['ignore', out, out],
        env,
      });
    } finally {
      closeSync(out);
    }
    const exited = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null));
      child.once('exit', (code) => resolve(code));
    });
    const spawned = await new Promise<Error | null>((resolve) => {
      child.once('error', (error) => resolve(error));
      child.once('spawn', () => resolve(null));
    });
    if (spawned !== null || child.pid === undefined) {
      throw new ServiceRefusal(`spawn failed: ${spawned?.message ?? 'no pid'}`, true);
    }
    const pid = child.pid;
    const createdAtMs = await creation(options.processes ?? listWindowsProcesses, pid, startedAt);
    try {
      atomicPrivateJson(recordFile, {
        format: 1,
        pid,
        created_at_ms: createdAtMs,
        generation: release.generation,
        node_path: release.node,
        entry_path: release.entry,
      } satisfies DaemonProcess);
    } catch (error) {
      options.log(`could not record puddled: ${error instanceof Error ? error.message : error}`);
    }
    void exited.then(() => rmSync(recordFile, { force: true }));
    return {
      pid,
      createdAtMs,
      exited,
      requestStop: async (deadlineMs) => {
        // A daemon still starting cannot take the request yet: ask again until it can.
        for (;;) {
          const result = await shutdown(home).catch((): HostShutdownResult => 'silent');
          if (child.exitCode !== null || child.signalCode !== null) return;
          if (result !== 'unavailable' && result !== 'absent') {
            if (result !== 'stopping') options.log(`puddled shutdown request: ${result}`);
            return;
          }
          if (now() + (options.askAgainMs ?? 500) >= deadlineMs) return;
          await sleep(options.askAgainMs ?? 500);
        }
      },
      // The daemon alone, by its handle: its owners are independent and run on.
      kill: async () => {
        child.kill();
      },
    };
  };
}

/** The child's creation time, from the table (libuv's handle keeps its pid from reuse). */
async function creation(
  processes: WindowsProcessSource,
  pid: number,
  startedAt: number,
): Promise<number | null> {
  try {
    const entry = (await processes({ fresh: true })).find((item) => item.pid === pid);
    const at = entry?.createdAtMs ?? null;
    return at !== null && at >= startedAt - 5_000 && at <= Date.now() + 5_000 ? at : null;
  } catch {
    return null;
  }
}

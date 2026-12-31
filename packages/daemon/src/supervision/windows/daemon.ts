import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { closeSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { win32 } from 'node:path';
import { z } from 'zod';
import { PROTOCOL_VERSION } from '@puddle/shared';
import { atomicPrivateJson, readPrivateJson } from '@puddle/shared/node';
import {
  requestHostShutdown,
  requireNoHostRemoval,
  type HostShutdownResult,
} from '@puddle/shared/node/host-control';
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
  type WindowsProcess,
  type WindowsProcessSource,
} from '@puddle/shared/node/platform';
import { ServiceRefusal, type SupervisedChild } from './service.js';

/**
 * `puddled` as the resident Windows supervisor's child (stage 4 plan, S4-7).
 * Every start resolves the release afresh from `bin\current` (readSelector),
 * so a restart after an upgrade runs the new one, and refuses executables
 * that do not lie inside `bin\versions`. It starts with daemonEnvironment
 * and an absolute PUDDLE_HOME, writes its output to the rotated
 * `logs\puddled.out.log`, and its pid and creation time are recorded in the
 * private `daemon-process.json` while it runs. A stop asks over host control
 * (`shutdown`, application 28.72); the supervisor's grace and the handle
 * follow (service.ts).
 *
 * The daemon is not detached, so libuv puts it in its own kill-on-close job
 * (docs/engineering/host/windows-native.md, decision 20) and it ends when its supervisor's process
 * does, however that ends: this is what ends a unit's main process with its
 * unit. (The owners are detached and leave that job; the supervisor itself
 * must never run in a kill-on-close job of its own.) A daemon can still
 * outlive its tracking: one still running after being ended by its handle,
 * or one that libuv could not put in its job. So before every start the
 * supervisor looks for a daemon of the home that already runs
 * (windowsDaemonAdopter) and parents it rather than start a second one that
 * would only exit 75, and looks again after an exit 75. The record is
 * removed only while it still names the process that exited.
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
  /** How often an adopted daemon is looked for in the process table; 1 s. */
  pollMs?: number;
  /** Ends an adopted daemon by its pid; TerminateProcess through `process.kill` by default. */
  terminate?: (pid: number) => void;
  /** A test seam: removes `daemon-process.json`; rmSync by default. */
  removeRecord?: (file: string) => void;
}

/** Resolves the daemon's executables from the selected release, as `spawn` will run them. */
export function selectedDaemonRelease(
  home: string,
  select: (home: string) => SelectedGeneration = (target) => readSelector(target, 'current'),
): DaemonRelease {
  // A recorded host removal (S4-11) fences every start, a restart included:
  // the daemon comes back only through restoration and an explicit start.
  try {
    requireNoHostRemoval(home);
  } catch (error) {
    throw new ServiceRefusal((error as Error).message);
  }
  let generation: SelectedGeneration;
  try {
    generation = select(home);
  } catch (error) {
    if (error instanceof WindowsSelectorError) {
      // `absent` or `invalid` may be an installer's change met half-way (the
      // old junction removed, the `.new-` one not yet renamed): an automatic
      // restart looks again after its backoff, an explicit start is refused.
      throw new ServiceRefusal(
        error.message,
        error.code === 'unavailable',
        error.code === 'absent' || error.code === 'invalid',
      );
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
  const record = daemonRecord(options);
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
    let started = false;
    const ended = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      // Before 'spawn' an error means it never ran. After it, an error (a
      // failed kill, say) says nothing of an exit: only 'exit' does.
      child.on('error', (error) => {
        if (!started) resolve(null);
        else options.log(`puddled (pid ${child.pid}): ${error.message}`);
      });
    });
    const spawned = await new Promise<Error | null>((resolve) => {
      child.once('error', (error) => resolve(error));
      child.once('spawn', () => {
        started = true;
        resolve(null);
      });
    });
    if (spawned !== null || child.pid === undefined) {
      throw new ServiceRefusal(`spawn failed: ${spawned?.message ?? 'no pid'}`, true);
    }
    const pid = child.pid;
    const createdAtMs = await creation(options.processes ?? listWindowsProcesses, pid, startedAt);
    const written: DaemonProcess = {
      format: 1,
      pid,
      created_at_ms: createdAtMs,
      generation: release.generation,
      node_path: release.node,
      entry_path: release.entry,
    };
    record.write(written);
    let exitedAt: number | null = null;
    const exited = ended.then((code) => {
      exitedAt = Date.now();
      record.remove(written);
      return code;
    });
    return {
      pid,
      createdAtMs,
      exited,
      requestStop: record.asker(
        () => exitedAt !== null || child.exitCode !== null || child.signalCode !== null,
      ),
      // The daemon alone, by its handle: its owners are independent and run on.
      kill: async () => {
        child.kill();
      },
    };
  };
}

/**
 * Looks for a daemon of this home that runs without a supervisor (an earlier
 * one crashed, or was ended by its pid) and returns it for the service to
 * parent, or null. It is the process `daemon-process.json` names, when its
 * pid and creation time still match the process table; failing that, the
 * one process whose command line is exactly a node.exe running a
 * `daemon\puddled.mjs` directly under this home's `bin\versions`, as the
 * supervisor starts it. Several such processes refuse the start, since none
 * can be told to be the one serving. A table that cannot be read refuses it
 * too, transiently: a daemon may run unseen.
 *
 * An adopted daemon is followed in the table every `pollMs` (its exit
 * status cannot be read, so its exit counts as a crash and is restarted). A
 * stop asks it over host control as a spawned one is asked, then ends it by
 * its pid after the table shows the same creation time again.
 */
export function windowsDaemonAdopter(
  options: WindowsDaemonOptions,
): () => Promise<SupervisedChild | null> {
  const { home } = options;
  const layout = windowsInstallLayout(home);
  const processes = options.processes ?? listWindowsProcesses;
  const record = daemonRecord(options);
  const pollMs = options.pollMs ?? 1000;
  const terminate =
    options.terminate ??
    ((pid: number) => {
      process.kill(pid);
    });
  return async () => {
    let table: readonly WindowsProcess[];
    try {
      table = await processes({ fresh: true });
    } catch (error) {
      throw new ServiceRefusal(
        `could not read the process table to look for a running puddled: ${error instanceof Error ? error.message : error}`,
        true,
      );
    }
    const versions = real(layout.versions);
    const recorded = record.read();
    let found: { entry: WindowsProcess; daemon: DaemonProcess } | null = null;
    if (recorded) {
      const entry = table.find((item) => item.pid === recorded.pid);
      if (
        entry &&
        entry.createdAtMs !== null &&
        (sameCreation(entry.createdAtMs, recorded.created_at_ms) ||
          (recorded.created_at_ms === null &&
            sameFile(daemonCommand(entry, versions)?.entry, recorded.entry_path)))
      )
        found = { entry, daemon: recorded };
    }
    if (!found) {
      const candidates = table.flatMap((entry) => {
        const command = entry.pid === process.pid ? null : daemonCommand(entry, versions);
        return command && entry.createdAtMs !== null ? [{ entry, command }] : [];
      });
      if (candidates.length > 1) {
        throw new ServiceRefusal(
          `${candidates.length} puddled processes run from this home's releases ` +
            `(pids ${candidates.map((item) => item.entry.pid).join(', ')}); not starting another`,
        );
      }
      const only = candidates[0];
      if (only) {
        found = {
          entry: only.entry,
          daemon: {
            format: 1,
            pid: only.entry.pid,
            created_at_ms: only.entry.createdAtMs,
            generation: only.command.generation,
            node_path: only.command.node,
            entry_path: only.command.entry,
          },
        };
        record.write(found.daemon);
      }
    }
    if (!found) return null;
    const { daemon } = found;
    const pid = daemon.pid;
    const createdAtMs = found.entry.createdAtMs!;
    const same = (entry: WindowsProcess | undefined) =>
      entry !== undefined && sameCreation(entry.createdAtMs, createdAtMs);
    let gone = false;
    const exited = new Promise<number | null>((resolve) => {
      let looking = false;
      const poll = setInterval(() => {
        if (looking || gone) return;
        looking = true;
        void processes({ fresh: true })
          .then(
            (later) => {
              if (gone || same(later.find((item) => item.pid === pid))) return;
              gone = true;
              clearInterval(poll);
              record.remove(daemon);
              resolve(null);
            },
            // A table that cannot be read shows nothing: look again.
            () => {},
          )
          .finally(() => (looking = false));
      }, pollMs);
      poll.unref();
    });
    return {
      pid,
      createdAtMs,
      exited,
      requestStop: record.asker(() => gone),
      // By its pid, only while the table still shows that creation: it is no child of this process.
      kill: async () => {
        const later = await processes({ fresh: true });
        if (!gone && same(later.find((item) => item.pid === pid))) terminate(pid);
      },
    };
  };
}

/** Writing, reading and removing `daemon-process.json`, and the host-control stop. */
function daemonRecord(options: WindowsDaemonOptions) {
  const { home } = options;
  const file = win32.join(home, DAEMON_PROCESS_FILE);
  const now = options.now ?? Date.now;
  const shutdown =
    options.shutdown ?? ((target) => requestHostShutdown(target, { peer: PROTOCOL_VERSION }));
  const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const read = (): DaemonProcess | null => {
    try {
      return daemonProcessSchema.parse(readPrivateJson(file, 64 * 1024));
    } catch {
      return null;
    }
  };
  return {
    read,
    write(daemon: DaemonProcess): void {
      try {
        atomicPrivateJson(file, daemon);
      } catch (error) {
        options.log(`could not record puddled: ${describe(error)}`);
      }
    },
    /** Removes the record only while it still names `daemon`; a failure is logged. */
    remove(daemon: DaemonProcess): void {
      try {
        const current = read();
        if (
          current === null ||
          current.pid !== daemon.pid ||
          current.created_at_ms !== daemon.created_at_ms
        )
          return;
        (options.removeRecord ?? ((target: string) => rmSync(target, { force: true })))(file);
      } catch (error) {
        options.log(`could not remove ${DAEMON_PROCESS_FILE}: ${describe(error)}`);
      }
    },
    /** A daemon still starting cannot take the request yet: ask again until it can. */
    asker(ended: () => boolean) {
      return async (deadlineMs: number): Promise<void> => {
        for (;;) {
          const result = await shutdown(home).catch((): HostShutdownResult => 'silent');
          if (ended()) return;
          if (result !== 'unavailable' && result !== 'absent') {
            if (result !== 'stopping') options.log(`puddled shutdown request: ${result}`);
            return;
          }
          if (now() + (options.askAgainMs ?? 500) >= deadlineMs) return;
          await sleep(options.askAgainMs ?? 500);
        }
      };
    },
  };
}

const sameCreation = (a: number | null | undefined, b: number | null | undefined) =>
  typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1;

const sameFile = (a: string | undefined, b: string) =>
  a !== undefined && win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();

/**
 * The executables of a process whose command line is exactly
 * `<node.exe> <versions>\<generation>\daemon\puddled.mjs` (each quoted or
 * not), as the supervisor starts a daemon; null for anything else.
 */
export function daemonCommand(
  entry: Pick<WindowsProcess, 'commandLine'>,
  versions: string | null,
): { node: string; entry: string; generation: string } | null {
  if (entry.commandLine === null || versions === null) return null;
  const words = commandWords(entry.commandLine);
  if (words === null || words.length !== 2) return null;
  const [node, script] = words as [string, string];
  if (!/(^|[\\/])node\.exe$/i.test(node) || !win32.isAbsolute(script)) return null;
  const path = win32.relative(versions, win32.normalize(script));
  const parts = path.split(/[\\/]/);
  if (
    win32.isAbsolute(path) ||
    parts.length !== 3 ||
    parts[0] === '..' ||
    parts[0] === '' ||
    parts[1]!.toLowerCase() !== 'daemon' ||
    parts[2]!.toLowerCase() !== 'puddled.mjs'
  )
    return null;
  return { node, entry: script, generation: parts[0]! };
}

/** Splits a command line on spaces outside double quotes; null for one with an escaped quote. */
function commandWords(line: string): string[] | null {
  if (line.includes('\\"')) return null;
  const words: string[] = [];
  let word = '';
  let quoted = false;
  let open = false;
  for (const char of line) {
    if (char === '"') {
      quoted = !quoted;
      open = true;
    } else if (!quoted && (char === ' ' || char === '\t')) {
      if (open) words.push(word);
      word = '';
      open = false;
    } else {
      word += char;
      open = true;
    }
  }
  if (quoted) return null;
  if (open) words.push(word);
  return words;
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

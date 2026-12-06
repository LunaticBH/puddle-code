import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep, win32 } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  RUNTIME_LIMITS,
  SUPERVISOR_RUNTIMES_MAX,
  runtimeIdentitySchema,
  runtimeLaunchSchema,
  runtimeSupervisorSchema,
  type RuntimeLaunch,
  type SupervisorRuntime,
} from '@puddle/shared';
import { atomicPrivateJson, readPrivateJson } from '@puddle/shared/node';
import {
  daemonEnvironment,
  isPidAlive,
  listWindowsProcesses,
  type WindowsProcessSource,
} from '@puddle/shared/node/platform';
import type { ConptyConsole, ConsoleInspector } from '../../pty/conpty-jobs.js';
import { reapOwnerConsoles, type ConsoleReapResult } from '../../pty/console-reap.js';
import { ptyRootsFile, readPtyRoots } from '../../pty/pty-roots.js';
import { validServicePath } from '../../host/services.js';
import { RuntimeClient } from '../../runtime/transport/client.js';

/**
 * The runtime owners a resident Windows supervisor parents (stage 2 plan,
 * S2-8). It starts each owner of supervision kind `windows` as a detached,
 * hidden child, so that the owner leaves libuv's kill-on-close job and
 * survives the supervisor's crash, restart or upgrade; it never restarts
 * one. A graceful stop is relayed as the runtime `shutdown` request with
 * the owner's launch secret; an owner that does not stop in time is ended
 * by handle. Whenever an owner exits, what it left on its consoles is ended
 * from its `pty-roots.json` (console-reap.ts). After its own restart, the
 * supervisor re-adopts the live owners an earlier one started, by the pid,
 * creation time and command line it recorded.
 */

/** `<runtimeDir>\owner-process.json`: the owner a supervisor started, written once per runtime. */
export const ownerProcessSchema = z
  .object({
    format: z.literal(1),
    /** Null between the start being taken and the spawn returning a pid. */
    pid: z.number().int().positive().max(0xffffffff).nullable(),
    created_at_ms: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  })
  .strict();
export type OwnerProcess = z.infer<typeof ownerProcessSchema>;

export const OWNER_PROCESS_FILE = 'owner-process.json';

export interface OwnerTiming {
  /** How long an owner asked to stop may take before it is ended by handle; 20 s. */
  shutdownGraceMs: number;
  /** How long an owner ended by handle may take to exit; 5 s. */
  terminateWaitMs: number;
  /** How often a re-adopted owner is looked at; 1 s. */
  pollMs: number;
}

const TIMING: OwnerTiming = { shutdownGraceMs: 20_000, terminateWaitMs: 5_000, pollMs: 1_000 };

export interface WindowsOwnersOptions {
  home: string;
  log(line: string): void;
  platform?: NodeJS.Platform;
  /** Starts an owner; node's spawn by default (tests substitute one). */
  spawn?: (file: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  /** The process table: creation times and command lines. */
  processes?: WindowsProcessSource;
  /** The ConPTY helper that holds and ends re-adopted owners, and reaps consoles; null without one. */
  helper?: ConsoleInspector | null;
  isAlive?: (pid: number) => boolean;
  /** The runtime `shutdown` request (RuntimeClient.requestShutdown by default). */
  requestShutdown?: (home: string, launch: RuntimeLaunch) => Promise<void>;
  /** The console reap (reapOwnerConsoles by default). */
  reap?: (
    rootsFile: string,
    options: { consoles: ConsoleInspector | null; ownerBoot: string | null },
  ) => Promise<ConsoleReapResult>;
  /**
   * Where owner executables may live. In production this is unset and they
   * must sit inside a release, `<home>\bin\versions\<version>\...`; only the
   * test fixture's own entry passes its bundle directory and node's.
   */
  allowedRoots?: readonly string[];
  /** The supervisor's environment, from which an owner's is made (daemonEnvironment). */
  env?: NodeJS.ProcessEnv;
  /** Writes `owner-process.json` (atomicPrivateJson by default; tests make it fail). */
  writeRecord?: (file: string, value: OwnerProcess) => void;
  timing?: Partial<OwnerTiming>;
}

export type OwnerOutcome = {
  outcome: 'accepted' | 'already' | 'refused';
  message?: string;
  runtime?: SupervisorRuntime;
};

interface Owner {
  id: string;
  directory: string;
  pid: number | null;
  createdAtMs: number | null;
  state: SupervisorRuntime['state'];
  exitCode?: number | null;
  /** The boot the owner's launch names, for the reap. */
  boot: string | null;
  child?: ChildProcess;
  hold?: { console: ConptyConsole; key: string };
  /** A stop arrived before the spawn: it never happens. */
  cancelled: boolean;
  starting?: Promise<OwnerOutcome>;
  stopping?: Promise<OwnerOutcome>;
  /** Settles once the owner has exited and a reap of its consoles settled. */
  reaped: Promise<void>;
  /** The last reap's outcome; `failed` when it threw. Unset until the first reap settles. */
  reapOutcome?: ConsoleReapResult['outcome'] | 'failed';
  markExited(code: number | null): void;
  poll?: NodeJS.Timeout;
}

class Refusal extends Error {
  constructor(
    readonly outcome: 'already' | 'refused',
    message: string,
  ) {
    super(message);
  }
}

const sameCreation = (a: number | null | undefined, b: number | null | undefined) =>
  typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1;

export class WindowsOwners {
  private readonly owners = new Map<string, Owner>();
  /** Recorded owners whose process could not be shown to be theirs: never stopped from here. */
  private readonly unverified = new Set<string>();
  /** Exited and reaped owners pruned from the list, so a later stop still answers `already`. */
  private readonly finished = new Set<string>();
  private readonly timing: OwnerTiming;
  private readonly platform: NodeJS.Platform;
  private closing = false;
  /** Starts run one at a time, in the order taken; a queued one can still be cancelled. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: WindowsOwnersOptions) {
    this.timing = { ...TIMING, ...options.timing };
    this.platform = options.platform ?? process.platform;
  }

  private get processes(): WindowsProcessSource {
    return this.options.processes ?? listWindowsProcesses;
  }

  private get helper(): ConsoleInspector | null {
    return this.options.helper ?? null;
  }

  private alive(pid: number): boolean {
    return (this.options.isAlive ?? isPidAlive)(pid);
  }

  /** Every owner known, at most SUPERVISOR_RUNTIMES_MAX. */
  list(): SupervisorRuntime[] {
    return [...this.owners.values()].slice(-SUPERVISOR_RUNTIMES_MAX).map((owner) => view(owner));
  }

  /** Starts nothing more and waits for the starts and stops already taken. Owners run on. */
  async close(): Promise<void> {
    this.closing = true;
    const pending = [...this.owners.values()].flatMap((owner) =>
      [owner.starting, owner.stopping].filter((item) => item !== undefined),
    );
    await Promise.allSettled(pending);
    for (const owner of this.owners.values()) {
      if (owner.poll) clearInterval(owner.poll);
      owner.poll = undefined;
    }
  }

  /** Start the owner of runtime `id` once, as its records describe it. */
  start(id: string): Promise<OwnerOutcome> {
    if (this.closing)
      return Promise.resolve({ outcome: 'refused', message: 'supervisor stopping' });
    const known = this.owners.get(id);
    if (known) return Promise.resolve({ outcome: 'already', runtime: view(known) });
    if (!runtimeIdentitySchema.shape.runtime_id.safeParse(id).success)
      return Promise.resolve({ outcome: 'refused', message: 'invalid runtime id' });
    const owner = this.track(id, join(this.options.home, 'runtimes', id), null);
    owner.state = 'starting';
    const starting = this.queue.then(() => this.launch(owner));
    this.queue = starting.catch(() => {});
    owner.starting = starting.finally(() => {
      owner.starting = undefined;
    });
    return owner.starting;
  }

  /**
   * Stop the owner of runtime `id`: cancel a start that has not spawned, or
   * ask the owner to shut down, end it by handle after the grace, and reap.
   * Idempotent: an owner that has exited answers `already`.
   */
  async stop(id: string): Promise<OwnerOutcome> {
    const owner = this.owners.get(id);
    if (!owner) return this.untracked(id);
    if (owner.starting) {
      if (owner.pid === null) owner.cancelled = true;
      await owner.starting;
      // A start refused before anything was recorded or spawned: nothing runs.
      if (this.owners.get(id) !== owner) return { outcome: 'already' };
      if (owner.pid === null) {
        if (!owner.cancelled) return { outcome: 'already', runtime: view(owner) };
        return this.reapedOutcome(owner, 'accepted');
      }
    }
    if (owner.state === 'exited') return this.reapedOutcome(owner, 'already');
    owner.stopping ??= this.shutdown(owner).finally(() => {
      owner.stopping = undefined;
    });
    return owner.stopping;
  }

  /**
   * A stop for a runtime this supervisor does not track: `already` only when
   * no owner was ever recorded for it, it retired, or its owner exited and
   * was reaped here. A recorded owner this supervisor did not adopt may still
   * run, so that stop is refused and nothing is stopped from here.
   */
  private untracked(id: string): OwnerOutcome {
    const refused: OwnerOutcome = {
      outcome: 'refused',
      message: 'the recorded owner could not be verified',
    };
    if (this.unverified.has(id)) return refused;
    if (this.finished.has(id)) return { outcome: 'already' };
    if (!runtimeIdentitySchema.shape.runtime_id.safeParse(id).success)
      return { outcome: 'already' };
    const directory = join(this.options.home, 'runtimes', id);
    if (existsSync(join(directory, 'retired.json'))) return { outcome: 'already' };
    return existsSync(join(directory, OWNER_PROCESS_FILE)) ? refused : { outcome: 'already' };
  }

  /**
   * Answers for an exited owner once its consoles were reaped. A reap that
   * could not finish (no helper, or one that went silent) is tried again
   * here; if it still cannot finish, the stop is refused, so a caller never
   * takes the runtime as reaped while its console record is kept.
   */
  private async reapedOutcome(
    owner: Owner,
    outcome: 'accepted' | 'already',
  ): Promise<OwnerOutcome> {
    await owner.reaped;
    if (!reapDone(owner.reapOutcome)) {
      owner.reaped = owner.reaped.then(() => this.reap(owner));
      await owner.reaped;
    }
    if (!reapDone(owner.reapOutcome)) {
      return {
        outcome: 'refused',
        message: `consoles not reaped (${owner.reapOutcome ?? 'unknown'})`,
        runtime: view(owner),
      };
    }
    return { outcome, runtime: view(owner) };
  }

  /**
   * Re-adopt the live owners an earlier supervisor started: kind `windows`,
   * dispatched, not retired, with a recorded pid and creation time that
   * still name a process whose command line names the runtime. One recorded
   * but dead is reaped. One whose process cannot be shown to be its own is
   * left alone.
   */
  async adopt(): Promise<void> {
    let ids: string[];
    try {
      ids = readdirSync(join(this.options.home, 'runtimes'));
    } catch {
      return;
    }
    const candidates: Array<{ id: string; directory: string; record: OwnerProcess }> = [];
    for (const id of ids) {
      if (!runtimeIdentitySchema.shape.runtime_id.safeParse(id).success) continue;
      if (this.owners.has(id)) continue;
      const directory = join(this.options.home, 'runtimes', id);
      try {
        const supervisor = runtimeSupervisorSchema.parse(
          readJson(join(directory, 'supervisor.json')),
        );
        // `dispatching` too: an owner started before the daemon recorded its dispatch.
        if (
          supervisor.kind !== 'windows' ||
          (supervisor.state !== 'dispatched' && supervisor.state !== 'dispatching') ||
          supervisor.identity.runtime_id !== id ||
          existsSync(join(directory, 'retired.json'))
        )
          continue;
        const record = ownerProcessSchema.parse(readJson(join(directory, OWNER_PROCESS_FILE)));
        candidates.push({ id, directory, record });
      } catch {
        continue;
      }
    }
    if (candidates.length === 0) return;
    let table: Awaited<ReturnType<WindowsProcessSource>>;
    try {
      table = await this.processes({ fresh: true });
    } catch (error) {
      this.options.log(`could not read the process table to re-adopt owners: ${message(error)}`);
      for (const { id } of candidates) this.unverified.add(id);
      return;
    }
    for (const { id, directory, record } of candidates) {
      if (record.pid === null || record.created_at_ms === null) {
        // Started but never named: nothing here can tell its process.
        this.unverified.add(id);
        continue;
      }
      const entry = table.find((item) => item.pid === record.pid);
      const boot = launchBoot(directory);
      if (!entry || !sameCreation(entry.createdAtMs, record.created_at_ms)) {
        // The recorded owner no longer runs (a later process may hold its pid).
        const owner = this.track(id, directory, boot);
        owner.pid = record.pid;
        owner.createdAtMs = record.created_at_ms;
        owner.markExited(null);
        this.options.log(`runtime ${id}: its owner exited while no supervisor ran`);
        continue;
      }
      const roots = readPtyRoots(ptyRootsFile(directory));
      const named = namesRuntime(entry.commandLine, id);
      const rootsAgree =
        roots === null ||
        (roots.owner.pid === record.pid &&
          sameCreation(roots.owner.createdAtMs, record.created_at_ms));
      if (!named || !rootsAgree) {
        this.unverified.add(id);
        this.options.log(`runtime ${id}: pid ${record.pid} could not be shown to be its owner`);
        continue;
      }
      const owner = this.track(id, directory, boot);
      owner.pid = record.pid;
      owner.createdAtMs = record.created_at_ms;
      owner.state = 'running';
      const held = await this.helper?.classify([
        { pid: record.pid, createdAtMs: record.created_at_ms },
      ]);
      const process_ = held?.processes.find((item) => item.pid === record.pid);
      if (held && process_ && !process_.gui) {
        owner.hold = { console: held.console, key: process_.key };
      } else held?.console.release();
      this.watch(owner);
      this.options.log(`re-adopted the owner of runtime ${id} (pid ${record.pid})`);
    }
  }

  private track(id: string, directory: string, boot: string | null): Owner {
    let markExited!: (code: number | null) => void;
    const exited = new Promise<number | null>((resolve) => (markExited = resolve));
    const owner: Owner = {
      id,
      directory,
      pid: null,
      createdAtMs: null,
      state: 'starting',
      boot,
      cancelled: false,
      reaped: Promise.resolve(),
      markExited: (code) => {
        if (owner.state === 'exited') return;
        owner.state = 'exited';
        owner.exitCode = code;
        if (owner.poll) clearInterval(owner.poll);
        owner.poll = undefined;
        markExited(code);
      },
    };
    owner.reaped = exited.then(() => this.reap(owner));
    this.owners.set(id, owner);
    this.prune();
    return owner;
  }

  /**
   * Keeps the list bounded: the oldest exited and reaped owners go first,
   * remembered as finished; then, only if still over, the oldest exited ones
   * whose reap could not finish (a later stop of those is refused).
   */
  private prune(): void {
    for (const reapedOnly of [true, false]) {
      for (const [id, owner] of this.owners) {
        if (this.owners.size <= SUPERVISOR_RUNTIMES_MAX) return;
        if (owner.state !== 'exited' || owner.starting || owner.stopping) continue;
        const done = reapDone(owner.reapOutcome);
        if (reapedOnly && !done) continue;
        this.owners.delete(id);
        if (!done) continue;
        this.finished.add(id);
        if (this.finished.size > FINISHED_MAX) {
          for (const oldest of this.finished) {
            this.finished.delete(oldest);
            break;
          }
        }
      }
    }
  }

  private async reap(owner: Owner): Promise<void> {
    owner.hold?.console.release();
    owner.hold = undefined;
    try {
      const result = await (this.options.reap ?? reapOwnerConsoles)(ptyRootsFile(owner.directory), {
        consoles: this.helper,
        ownerBoot: owner.boot,
      });
      owner.reapOutcome = result.outcome;
      if (result.outcome !== 'none') {
        this.options.log(
          `runtime ${owner.id}: console reap ${result.outcome}, ${result.ended} ended`,
        );
      }
    } catch (error) {
      owner.reapOutcome = 'failed';
      this.options.log(`runtime ${owner.id}: console reap failed: ${message(error)}`);
    }
  }

  private async launch(owner: Owner): Promise<OwnerOutcome> {
    let record: { nodePath: string; entryPath: string; launch: RuntimeLaunch };
    try {
      record = this.validate(owner);
    } catch (error) {
      this.owners.delete(owner.id);
      return error instanceof Refusal
        ? { outcome: error.outcome, message: error.message }
        : { outcome: 'refused', message: message(error) };
    }
    owner.boot = record.launch.boot_id ?? null;
    if (owner.cancelled || this.closing) {
      owner.markExited(null);
      return {
        outcome: 'refused',
        message: this.closing ? 'supervisor stopping' : 'cancelled by stop-runtime',
        runtime: view(owner),
      };
    }
    const recordFile = join(owner.directory, OWNER_PROCESS_FILE);
    const writeRecord = this.options.writeRecord ?? atomicPrivateJson;
    // Taken before the spawn: whatever happens next, this runtime is never started again.
    try {
      writeRecord(recordFile, { format: 1, pid: null, created_at_ms: null });
    } catch (error) {
      // Nothing was recorded or spawned: the start is forgotten and may be asked again.
      this.owners.delete(owner.id);
      this.options.log(`runtime ${owner.id}: could not record the start: ${message(error)}`);
      return { outcome: 'refused', message: 'could not record the start' };
    }
    const spawnedAt = Date.now();
    let child: ChildProcess;
    try {
      child = (this.options.spawn ?? nodeSpawn)(
        record.nodePath,
        [record.entryPath, '--home', this.options.home, '--runtime', owner.id],
        {
          // Detached: libuv leaves it out of its kill-on-close job.
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
          cwd: this.options.home,
          env: daemonEnvironment(this.options.env ?? process.env, this.options.home),
        },
      );
    } catch (error) {
      owner.markExited(null);
      return {
        outcome: 'refused',
        message: `spawn failed: ${message(error)}`,
        runtime: view(owner),
      };
    }
    const spawned = await new Promise<Error | null>((resolve) => {
      child.once('error', (error) => resolve(error));
      child.once('spawn', () => resolve(null));
    });
    if (spawned !== null || child.pid === undefined) {
      owner.markExited(null);
      return {
        outcome: 'refused',
        message: `spawn failed: ${spawned ? spawned.message : 'no pid'}`,
        runtime: view(owner),
      };
    }
    owner.child = child;
    owner.pid = child.pid;
    child.on('error', (error) => this.options.log('runtime ' + owner.id + ': ' + message(error)));
    child.once('exit', (code) => owner.markExited(code));
    child.unref();
    owner.createdAtMs = await this.creation(child.pid, spawnedAt);
    try {
      writeRecord(recordFile, {
        format: 1,
        pid: child.pid,
        created_at_ms: owner.createdAtMs,
      });
    } catch (error) {
      this.options.log(`runtime ${owner.id}: could not record its owner: ${message(error)}`);
    }
    if (owner.state === 'starting') owner.state = 'running';
    this.options.log(`started the owner of runtime ${owner.id} (pid ${child.pid})`);
    return { outcome: 'accepted', runtime: view(owner) };
  }

  /** The child's creation time, from the table (libuv's handle keeps its pid from reuse). */
  private async creation(pid: number, spawnedAt: number): Promise<number | null> {
    try {
      const table = await this.processes({ fresh: true });
      const entry = table.find((item) => item.pid === pid);
      const at = entry?.createdAtMs ?? null;
      return at !== null && at >= spawnedAt - 5_000 && at <= Date.now() + 5_000 ? at : null;
    } catch {
      return null;
    }
  }

  private validate(owner: Owner): { nodePath: string; entryPath: string; launch: RuntimeLaunch } {
    const { directory, id } = owner;
    if (!existsSync(directory)) throw new Refusal('refused', 'no such runtime');
    if (existsSync(join(directory, 'retired.json')))
      throw new Refusal('already', 'runtime retired');
    if (existsSync(join(directory, 'consumed.json')))
      throw new Refusal('already', 'launch already consumed');
    if (existsSync(join(directory, OWNER_PROCESS_FILE)))
      throw new Refusal('already', 'owner already started');
    const supervisor = runtimeSupervisorSchema.parse(readJson(join(directory, 'supervisor.json')));
    if (supervisor.identity.runtime_id !== id)
      throw new Refusal('refused', 'supervisor record names another runtime');
    if (supervisor.kind !== 'windows') throw new Refusal('refused', 'not a windows owner');
    if (supervisor.state !== 'dispatching' && supervisor.state !== 'dispatched')
      throw new Refusal('refused', `supervisor record is ${supervisor.state}`);
    const raw = readJson(join(directory, 'launch.json'));
    if (typeof raw === 'object' && raw !== null && 'role' in raw)
      throw new Refusal('refused', 'unsupported runtime role');
    const launch = runtimeLaunchSchema.parse(raw);
    if (!isDeepStrictEqual(launch.identity, supervisor.identity))
      throw new Refusal('refused', 'launch identity does not match the supervisor record');
    // The resolved paths that were checked are the ones run, never the recorded ones.
    const nodePath = this.validPath(supervisor.node_path);
    const entryPath = this.validPath(supervisor.entry_path);
    return { nodePath, entryPath, launch };
  }

  /**
   * Inside a release (`<home>\bin\versions\<version>\...`), or a test
   * fixture's injected root. Returns the resolved path that was checked.
   */
  private validPath(file: string): string {
    validServicePath(file);
    const real = this.real(file);
    if (real === null) throw new Refusal('refused', `owner executable missing: ${file}`);
    const roots = this.options.allowedRoots;
    const inside = (root: string, depth: number) => {
      const base = this.real(root);
      if (base === null) return false;
      const path = this.platform === 'win32' ? win32.relative(base, real) : relative(base, real);
      const parts = path.split(this.platform === 'win32' ? /[\\/]/ : sep);
      return path !== '' && !isAbsolute(path) && parts[0] !== '..' && parts.length >= depth;
    };
    const ok = roots
      ? roots.some((root) => inside(root, 1))
      : inside(join(this.options.home, 'bin', 'versions'), 2);
    if (!ok) throw new Refusal('refused', `owner executable outside the allowed roots: ${file}`);
    return real;
  }

  private real(path: string): string | null {
    try {
      return realpathSync.native(path);
    } catch {
      return null;
    }
  }

  /** Looks at a re-adopted owner until it exits. */
  private watch(owner: Owner): void {
    owner.poll = setInterval(() => {
      if (owner.pid === null || owner.state === 'exited') return;
      if (owner.hold) {
        if (!this.alive(owner.pid)) owner.markExited(null);
        return;
      }
      void this.processes({ fresh: true }).then(
        (table) => {
          const entry = table.find((item) => item.pid === owner.pid);
          if (!entry || !sameCreation(entry.createdAtMs, owner.createdAtMs)) owner.markExited(null);
        },
        () => {},
      );
    }, this.timing.pollMs);
    owner.poll.unref();
  }

  private async shutdown(owner: Owner): Promise<OwnerOutcome> {
    owner.state = 'stopping';
    const exited = owner.reaped.then(() => true);
    try {
      const launch = runtimeLaunchSchema.parse(readJson(join(owner.directory, 'launch.json')));
      await (this.options.requestShutdown ?? RuntimeClient.requestShutdown)(
        this.options.home,
        launch,
      );
    } catch (error) {
      this.options.log(`runtime ${owner.id}: shutdown request failed: ${message(error)}`);
    }
    if (!(await within(exited, this.timing.shutdownGraceMs))) {
      this.options.log(`runtime ${owner.id}: owner did not stop in time; ending it`);
      if (owner.child) owner.child.kill();
      else if (owner.hold) await owner.hold.console.terminate([owner.hold.key]);
      else await this.terminateUnheld(owner);
      if (!(await within(exited, this.timing.terminateWaitMs))) {
        if (owner.state === 'stopping') owner.state = 'running';
        return { outcome: 'refused', message: 'owner did not exit', runtime: view(owner) };
      }
    }
    return this.reapedOutcome(owner, 'accepted');
  }

  /**
   * A re-adopted owner the helper did not hold at adoption (it was silent
   * then): ask it again by pid and creation time and end the owner through
   * the console it names, never a GUI process or another creation.
   */
  private async terminateUnheld(owner: Owner): Promise<void> {
    if (owner.pid === null || owner.createdAtMs === null || owner.state === 'exited') return;
    const { pid, createdAtMs } = owner;
    const held = await (this.helper?.classify([{ pid, createdAtMs }]) ?? null)?.catch(() => null);
    if (!held) {
      this.options.log(`runtime ${owner.id}: no helper could end its owner`);
      return;
    }
    try {
      const process_ = held.processes.find(
        (item) => item.pid === pid && sameCreation(item.createdAtMs, createdAtMs),
      );
      if (process_ && !process_.gui) await held.console.terminate([process_.key]);
    } finally {
      held.console.release();
    }
  }
}

/** At most this many pruned, reaped owners are remembered for an idempotent stop. */
const FINISHED_MAX = 4096;

/** A reap that left nothing to do again. */
function reapDone(outcome: Owner['reapOutcome']): boolean {
  return outcome === 'reaped' || outcome === 'none';
}

function view(owner: Owner): SupervisorRuntime {
  return {
    runtime_id: owner.id,
    pid: owner.pid,
    created_at_ms: owner.createdAtMs,
    state: owner.state,
    ...(owner.state === 'exited' ? { exit_code: owner.exitCode ?? null } : {}),
  };
}

function readJson(file: string): unknown {
  return readPrivateJson(file, RUNTIME_LIMITS.frameBytes);
}

function launchBoot(directory: string): string | null {
  try {
    return runtimeLaunchSchema.parse(readJson(join(directory, 'launch.json'))).boot_id ?? null;
  } catch {
    return null;
  }
}

/** The command line names `--runtime <id>` (quoted or not). */
function namesRuntime(commandLine: string | null, id: string): boolean {
  if (commandLine === null) return false;
  return new RegExp(`(^|\\s)"?--runtime"?\\s+"?${id}"?(\\s|$)`, 'i').test(commandLine);
}

function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void promise.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

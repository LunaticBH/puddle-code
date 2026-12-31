import { fork, type ChildProcess, type ForkOptions } from 'node:child_process';
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';
import { puddlangRunnerMessageSchema, type PuddlangStart } from '@puddle/shared';
import { PuddlangStore } from './store.js';
import { PuddlangOperations, PuddlangDaemonStopped, type PuddlangDeps } from './operations.js';
import { HostAdmission } from '../host/lifecycle/admission.js';
import { ApiError } from '../http/errors.js';

interface ActiveRun {
  child: ChildProcess;
  abort: AbortController;
  operations: PuddlangOperations;
  pending: Set<Promise<void>>;
  timer: ReturnType<typeof setTimeout>;
  logged: number;
  operationCount: number;
  operationIds: Set<number>;
  finishing?: Promise<void>;
}

/** Programs run in child processes; only validated operations enter the daemon. */
export class PuddlangService {
  private readonly active = new Map<string, ActiveRun>();
  private closing = false;
  private readonly admission = new HostAdmission();
  private readonly shutdown = new AbortController();
  constructor(
    readonly store: PuddlangStore,
    private readonly deps: PuddlangDeps,
    private readonly runner = fileURLToPath(new URL('./runner.js', import.meta.url)),
  ) {
    store.reconcile();
  }

  /** Live runners stop on daemon replacement; their independently owned agents do not. */
  interruptionInventory() {
    return [...this.active.keys()].map((id) => ({ id }));
  }

  context(profile: string) {
    const owner = this.deps.profiles.get(profile);
    return {
      profile: { id: owner.id, name: owner.name },
      projects: this.deps.projects
        .list(profile)
        .filter((p) => !p.archived)
        .map((p) => ({ id: p.id, name: p.name, path: this.deps.repos.get(p.repo_id).path })),
      accounts: this.deps.accounts
        .list(profile)
        .map((a) => ({ id: a.id, label: a.label, agent: a.agent_type, logged_in: a.logged_in })),
      agents: this.deps.adapters.list().map((a) => ({
        id: a.id,
        scripted_turns: a.scriptedTurns === true,
        modes: [
          ...(a.scriptedTurns ? ['interactive' as const] : []),
          // A headless session is asked only by a programme (sessions/service.ts).
          ...(a.scriptedTurns && a.prepareHeadlessLaunch ? ['headless' as const] : []),
        ],
      })),
    };
  }

  start(profile: string, input: PuddlangStart) {
    this.admission.assertOpen();
    if (this.closing) throw new Error('Daemon is shutting down');
    // The child uses this executable for TypeScript stripping and its import policy.
    if (
      typeof nodeModule.stripTypeScriptTypes !== 'function' ||
      typeof nodeModule.registerHooks !== 'function'
    )
      throw ApiError.conflict(
        'node_version',
        'Puddlang requires Node with module.stripTypeScriptTypes and module.registerHooks on the host',
      );
    this.deps.profiles.get(profile);
    if (this.active.size >= 16 && !this.store.has(input.id))
      throw new Error('At most 16 puddlang runs may execute at once');
    const { run, fresh } = this.store.create(profile, input);
    if (!fresh) return run;
    const abort = new AbortController();
    const operations = new PuddlangOperations(
      this.deps,
      profile,
      input,
      abort.signal,
      this.store.spawns,
    );
    let child: ChildProcess;
    try {
      child = fork(this.runner, [], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        execArgv: [],
        // fork passes its options to spawn, which honours windowsHide; the
        // ForkOptions type does not list it.
        windowsHide: true,
        env: { ...process.env, PUDDLE_PROFILE_ID: profile },
      } as ForkOptions);
    } catch (error) {
      this.store.finish(run.id, 'failed', null, String(error));
      return this.store.get(profile, run.id);
    }
    const active: ActiveRun = {
      child,
      abort,
      operations,
      pending: new Set(),
      logged: 0,
      operationCount: 0,
      operationIds: new Set(),
      timer: setTimeout(() => {
        this.scheduleCancel(profile, run.id, 'Run deadline exceeded');
      }, input.timeout_ms),
    };
    this.active.set(run.id, active);
    this.store.event(run.id, 'started', { profile });
    const log = (type: string, data: Buffer) => {
      if (!this.active.has(run.id) || active.logged >= 1024 * 1024) return;
      const text = data.toString('utf8').slice(0, Math.min(8192, 1024 * 1024 - active.logged));
      active.logged += text.length;
      this.store.event(run.id, type, text);
    };
    child.stdout?.on('data', (chunk: Buffer) => log('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => log('stderr', chunk));
    child.on('message', (raw: unknown) => {
      if (!this.active.has(run.id) || abort.signal.aborted) return;
      const parsed = puddlangRunnerMessageSchema.safeParse(raw);
      if (!parsed.success) {
        this.scheduleCancel(profile, run.id, 'Invalid runner message');
        return;
      }
      const message = parsed.data;
      if (message.type === 'finished') {
        if (active.pending.size) {
          this.scheduleCancel(profile, run.id, 'Program ended with unawaited operations');
          return;
        }
        if (Buffer.byteLength(JSON.stringify(message)) > 256 * 1024) {
          this.scheduleCancel(profile, run.id, 'Program result exceeds 256 KiB');
          return;
        }
        this.store.finish(
          run.id,
          message.error ? 'failed' : 'completed',
          message.result,
          message.error ?? null,
        );
        this.store.event(run.id, 'finished', { error: message.error ?? null });
        this.release(run.id, active);
        return;
      }
      if (
        active.pending.size >= 64 ||
        ++active.operationCount > 4096 ||
        active.operationIds.has(message.id)
      ) {
        this.scheduleCancel(profile, run.id, 'Run operation limit exceeded');
        return;
      }
      active.operationIds.add(message.id);
      const task = (async () => {
        const release = await this.admission.waitForOpen(abort.signal);
        try {
          abort.signal.throwIfAborted();
          return await operations.execute(message.operation, message.id, release);
        } finally {
          release();
        }
      })()
        .then(
          (value) => {
            if (!abort.signal.aborted && child.connected)
              child.send({ type: 'reply', id: message.id, value }, () => {});
            if (!abort.signal.aborted)
              this.store.event(
                run.id,
                message.operation.op,
                message.operation.op === 'ask'
                  ? { runtime_id: message.operation.handle.runtime_id }
                  : value,
              );
          },
          (error: unknown) => {
            if (!abort.signal.aborted && child.connected)
              child.send(
                {
                  type: 'reply',
                  id: message.id,
                  error: error instanceof Error ? error.message : String(error),
                },
                () => {},
              );
          },
        )
        .finally(() => active.pending.delete(task));
      active.pending.add(task);
    });
    child.once('error', (error) => {
      this.scheduleCancel(profile, run.id, error.message);
    });
    child.once('exit', () => {
      if (this.active.has(run.id))
        this.scheduleCancel(profile, run.id, 'Runner exited without a result');
    });
    child.send({ type: 'start', source: input.source, input: input.input }, (error) => {
      if (error) this.scheduleCancel(profile, run.id, error.message);
    });
    return run;
  }

  private scheduleCancel(profile: string, id: string, error: string): void {
    if (this.closing) return;
    void this.cancel(profile, id, error).catch(() => {
      if (!this.closing) console.warn('Programme cancellation requires inspection');
    });
  }

  async cancel(profile: string, id: string, error?: string) {
    const run = this.store.get(profile, id);
    let release: () => void;
    try {
      release = await this.admission.waitForOpen(this.shutdown.signal);
    } catch (failure) {
      if (this.closing) return run;
      throw failure;
    }
    try {
      const active = this.active.get(id);
      if (active) await this.stop(id, active, error ? 'failed' : 'cancelled', error ?? 'Cancelled');
      else if (!error) {
        // An explicit retry can inspect/stop recorded owners after the runner is gone.
        // Ordinary daemon boot never repeats an uncertain termination request.
        const owned = this.store.spawns
          .list(profile, id)
          .filter((row) => row.stop_requested && row.runtime_id);
        if (owned.length) {
          const unconfirmed: string[] = [];
          await Promise.all(
            owned.map(async (row) => {
              try {
                await this.deps.service.stopScriptRuntime(row.runtime_id!, profile);
              } catch {
                unconfirmed.push(row.runtime_id!);
              }
            }),
          );
          this.store.event(id, 'runtime_cleanup', { unconfirmed });
        }
      }
      return this.store.get(profile, id);
    } finally {
      release();
    }
  }

  pause(): ReturnType<HostAdmission['pause']> {
    return this.admission.pause();
  }

  async dispose(): Promise<void> {
    this.closing = true;
    this.admission.close();
    this.shutdown.abort(new PuddlangDaemonStopped('Daemon stopped'));
    // Abort every run before yielding, so queued RPC rejection cannot turn a
    // later run into a failed programme during this shutdown.
    await Promise.all(
      [...this.active].map(([id, active]) =>
        this.stop(id, active, 'interrupted', 'Daemon stopped; instructions were not replayed'),
      ),
    );
    await this.admission.drain();
  }

  private stop(
    id: string,
    active: ActiveRun,
    status: 'failed' | 'cancelled' | 'interrupted',
    error: string,
  ): Promise<void> {
    if (active.finishing) return active.finishing;
    const profile = this.store.getRunProfile(id);
    if (status !== 'interrupted') this.store.spawns.requestStop(profile, id);
    active.abort.abort(status === 'interrupted' ? new PuddlangDaemonStopped(error) : undefined);
    const exited =
      active.child.exitCode !== null ||
      active.child.signalCode !== null ||
      active.child.pid === undefined
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            // A programme may have launched a server inheriting stdout. Its
            // open pipe must not prevent the runner itself from being reaped.
            active.child.once('exit', () => resolve());
          });
    active.child.kill('SIGKILL');
    active.finishing = (async () => {
      await Promise.allSettled([...active.pending]);
      if (status !== 'interrupted') {
        const unconfirmed = await active.operations.stopOwned();
        this.store.event(id, 'runtime_cleanup', { unconfirmed });
      }
      await exited;
      this.store.finish(id, status, null, error);
      this.store.event(id, 'finished', { error });
      this.release(id, active);
    })();
    return active.finishing;
  }

  private release(id: string, active: ActiveRun): void {
    clearTimeout(active.timer);
    this.active.delete(id);
  }
}

import type { SupervisorService } from '@puddle/shared';

/**
 * One process the resident Windows supervisor keeps running for its home
 * (stage 4 plan, S4-7): `puddled` or the connector. This is what systemd's
 * `Restart=` and launchd's `KeepAlive` do on the other hosts, carried from
 * the fork's windows-supervisor.ts. An abnormal exit is restarted after a
 * backoff that starts at 1 s and doubles to 60 s, and the supervisor gives
 * up after ten failures in ten minutes. An exit its `clean` rule names (0
 * for a requested stop, 75 for a daemon that found its home already served)
 * is never restarted. A stop asks the process to stop, waits out its grace
 * and then ends it by its handle. A process of the service that already
 * runs (one that outlived an earlier supervisor) is adopted rather than
 * started beside (`adopt`).
 *
 * Unlike the fork, the supervisor does not exit when its daemon does: it
 * stays resident while it parents runtime owners, and only its own
 * `shutdown` ends it.
 */

/** A started process: the daemon or the connector. */
export interface SupervisedChild {
  readonly pid: number;
  /** Its creation time as Windows records it; null when unknown. */
  readonly createdAtMs: number | null;
  /**
   * Its exit status; null for a process that was ended, could not run, or
   * was adopted (whose status this process cannot read).
   */
  readonly exited: Promise<number | null>;
  /** Ask it to stop gracefully. Resolves once the request was made, or could not be. */
  requestStop(deadlineMs: number): Promise<void>;
  /** End it by its handle (and, for the connector, what it started). */
  kill(): Promise<void>;
}

/**
 * A start refused before anything was spawned. `transient`: worth an
 * automatic retry with backoff (a selector Windows reported busy, say);
 * otherwise the service stays stopped until it is started explicitly.
 * `restartable`: worth that retry on an automatic restart only (a selector
 * met half-way through an installer's change, which an explicit start
 * refuses at once); `transient` implies it.
 */
export class ServiceRefusal extends Error {
  readonly restartable: boolean;
  constructor(
    message: string,
    readonly transient = false,
    restartable = false,
  ) {
    super(message);
    this.name = 'ServiceRefusal';
    this.restartable = transient || restartable;
  }
}

export interface ServiceTiming {
  failureWindowMs: number;
  failureLimit: number;
  firstBackoffMs: number;
  maxBackoffMs: number;
  /** How long a stopping process may take before it is ended by its handle. */
  stopGraceMs: number;
  /** How long a process ended by its handle may take to exit. */
  killWaitMs: number;
}

export const SERVICE_TIMING: ServiceTiming = {
  failureWindowMs: 10 * 60_000,
  failureLimit: 10,
  firstBackoffMs: 1000,
  maxBackoffMs: 60_000,
  stopGraceMs: 20_000,
  killWaitMs: 5000,
};

/** The clock and timers, injected in tests. */
export interface ServiceClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: ServiceClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref();
    return timer;
  },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface SupervisedServiceOptions {
  /** For log lines: `puddled`, `the connector`. */
  name: string;
  log(line: string): void;
  /** Starts the process, or throws a ServiceRefusal before spawning anything. */
  spawn(): Promise<SupervisedChild>;
  /**
   * A process of this service that already runs and that this supervisor
   * should parent instead of starting another (a daemon an earlier
   * supervisor started, which outlived it), or null. Looked for before every
   * start, and after an exit `yielded` names; a ServiceRefusal refuses the
   * start as `spawn`'s does.
   */
  adopt?(): Promise<SupervisedChild | null>;
  /**
   * Whether an exit with this status means another process serves in this
   * one's place (exit 75), so that `adopt` looks for it. Such an exit is
   * still never restarted.
   */
  yielded?(code: number | null): boolean;
  /** Why an exit with this status is not restarted, or null to restart it. */
  clean(code: number | null): string | null;
  /**
   * Whether the process should run at all (the connector's marker). Checked
   * before every start; a false answer refuses an explicit start and ends
   * automatic restarts.
   */
  wanted?(): boolean;
  /** Before a start: a reason to wait `retryMs` and look again (another connector serves the home). */
  blocked?(): Promise<{ reason: string; retryMs: number } | null>;
  /** Called after the process it started has exited, before anything else happens. */
  exited?(child: SupervisedChild, code: number | null): void;
  clock?: ServiceClock;
  timing?: Partial<ServiceTiming>;
}

export type ServiceOutcome = { outcome: 'accepted' | 'already' | 'refused'; message?: string };

export class SupervisedService {
  private child: SupervisedChild | undefined;
  private state: SupervisorService['state'] = 'stopped';
  private failures: number[] = [];
  private restarts = 0;
  private givenUp = false;
  /** Whether it should be running: set by a start, cleared by a stop. */
  private desired = false;
  private closing = false;
  /** Bumped by every stop: work queued before it must not start or adopt anything. */
  private epoch = 0;
  private timer: unknown;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly clock: ServiceClock;
  private readonly timing: ServiceTiming;

  constructor(private readonly options: SupervisedServiceOptions) {
    this.clock = options.clock ?? systemClock;
    this.timing = { ...SERVICE_TIMING, ...options.timing };
  }

  view(): SupervisorService {
    const child = this.child;
    return {
      state: this.state,
      pid: child?.pid ?? null,
      created_at_ms: child?.createdAtMs ?? null,
      restarts: this.restarts,
      given_up: this.givenUp,
    };
  }

  /**
   * An explicit start (`start-daemon`, `start-connector`, or the
   * supervisor's own start): it clears a give-up and the failure count.
   */
  start(): Promise<ServiceOutcome> {
    return this.serial(async () => {
      if (this.closing) return { outcome: 'refused', message: 'supervisor stopping' };
      if (this.state === 'starting' || this.state === 'running') {
        // Wanted again, should a stop have failed to end it.
        this.desired = true;
        return { outcome: 'already' };
      }
      if (this.options.wanted && !this.options.wanted()) {
        return {
          outcome: 'refused',
          message: `${this.options.name} is not supervised in this home`,
        };
      }
      this.cancelTimer();
      this.failures = [];
      this.restarts = 0;
      this.givenUp = false;
      this.desired = true;
      return this.launch(true);
    });
  }

  /**
   * Stop it: `accepted` once it has exited (gracefully, or by its handle
   * after the grace), `already` when nothing ran. A pending restart is
   * cancelled either way. A process that still runs after being ended by its
   * handle is `refused` and stays this service's (`running`), never
   * reported stopped while it runs.
   */
  stop(): Promise<ServiceOutcome> {
    return this.serial(async () => {
      this.desired = false;
      this.epoch++;
      const pending = this.timer !== undefined;
      this.cancelTimer();
      const child = this.child;
      if (!child) {
        this.state = 'stopped';
        return { outcome: pending ? 'accepted' : 'already' };
      }
      if (await this.end(child)) return { outcome: 'accepted' };
      return {
        outcome: 'refused',
        message: `${this.options.name} (pid ${child.pid}) still runs after being ended`,
      };
    });
  }

  /** Starts nothing more and stops what runs. */
  close(): Promise<void> {
    this.closing = true;
    return this.stop().then(() => undefined);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }

  private cancelTimer(): void {
    if (this.timer === undefined) return;
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    if (this.state === 'restarting') this.state = 'stopped';
  }

  /**
   * Inside the queue. `explicit`: answer a refusal rather than retry it. A
   * start that must wait for another manager is answered `accepted` with a
   * message saying so, and starts once that manager has gone.
   */
  private async launch(explicit: boolean): Promise<ServiceOutcome> {
    let blocked: { reason: string; retryMs: number } | null | undefined;
    try {
      blocked = await this.options.blocked?.();
    } catch (error) {
      // A probe that fails cannot show that the way is clear.
      blocked = {
        reason: `could not look for another manager (${describe(error)})`,
        retryMs: 30_000,
      };
    }
    if (blocked) {
      this.options.log(`${blocked.reason}; looking again in ${blocked.retryMs / 1000} s`);
      this.schedule(blocked.retryMs, false);
      return {
        outcome: 'accepted',
        message: `waiting: ${blocked.reason}; looking again in ${blocked.retryMs / 1000} s`,
      };
    }
    this.state = 'starting';
    let child: SupervisedChild;
    let adopted: SupervisedChild | null;
    try {
      adopted = (await this.options.adopt?.()) ?? null;
      child = adopted ?? (await this.options.spawn());
    } catch (error) {
      const message = describe(error);
      this.options.log(`could not start ${this.options.name}: ${message}`);
      this.state = 'stopped';
      if (!explicit && error instanceof ServiceRefusal && !error.restartable) this.desired = false;
      else if (!explicit) this.failed(null);
      return { outcome: 'refused', message: message.slice(0, 512) };
    }
    this.attach(child, adopted !== null);
    return { outcome: 'accepted' };
  }

  /** Inside the queue: parent `child`, started here or adopted. */
  private attach(child: SupervisedChild, adopted: boolean): void {
    this.child = child;
    this.state = 'running';
    this.options.log(
      adopted
        ? `adopted ${this.options.name} (pid ${child.pid}), which was already running`
        : `started ${this.options.name} (pid ${child.pid})`,
    );
    void child.exited
      .then((code) => this.exited(child, code))
      .catch((error: unknown) =>
        this.options.log(`${this.options.name} (pid ${child.pid}): ${describe(error)}`),
      );
  }

  private exited(child: SupervisedChild, code: number | null): void {
    if (this.child !== child) return;
    this.child = undefined;
    try {
      this.options.exited?.(child, code);
    } catch (error) {
      this.options.log(`${this.options.name} (pid ${child.pid}): ${describe(error)}`);
    }
    if (this.state === 'stopping') return; // end() settles it.
    this.state = 'stopped';
    const clean = this.options.clean(code);
    if (clean !== null) {
      const wanted = this.desired;
      this.desired = false;
      this.options.log(`${this.options.name} (pid ${child.pid}) exited ${String(code)}: ${clean}`);
      if (wanted && !this.closing && this.options.adopt && this.options.yielded?.(code)) {
        const epoch = this.epoch;
        void this.serial(() => this.adoptServing(epoch)).catch((error: unknown) =>
          this.options.log(
            `could not look for the ${this.options.name} serving: ${describe(error)}`,
          ),
        );
      }
      return;
    }
    this.options.log(`${this.options.name} (pid ${child.pid}) exited with status ${String(code)}`);
    this.failed(code);
  }

  /**
   * Inside the queue, after an exit `yielded` names: parent the process that
   * serves in its place when `adopt` can show it is this service's. Nothing
   * is started either way.
   */
  private async adoptServing(epoch: number): Promise<void> {
    const moved = () =>
      this.closing || this.child !== undefined || this.timer !== undefined || epoch !== this.epoch;
    if (moved()) return;
    const found = await this.options.adopt!();
    if (moved()) return;
    if (found === null) {
      this.options.log(
        `another ${this.options.name} serves this home, and it is not one this supervisor can parent`,
      );
      return;
    }
    this.desired = true;
    this.attach(found, true);
  }

  /** Records a failure: a restart after the backoff, or a give-up. */
  private failed(code: number | null): void {
    if (this.closing || !this.desired) return;
    const now = this.clock.now();
    this.failures = this.failures.filter((at) => now - at < this.timing.failureWindowMs);
    this.failures.push(now);
    if (this.failures.length >= this.timing.failureLimit) {
      this.givenUp = true;
      this.desired = false;
      this.state = 'stopped';
      this.options.log(
        `${this.options.name} failed ${this.timing.failureLimit} times in ` +
          `${this.timing.failureWindowMs / 60_000} minutes: giving up until it is started again`,
      );
      return;
    }
    const delay = Math.min(
      this.timing.maxBackoffMs,
      this.timing.firstBackoffMs * 2 ** (this.failures.length - 1),
    );
    this.options.log(
      `restarting ${this.options.name} in ${delay / 1000} s (last status ${String(code)})`,
    );
    this.schedule(delay);
  }

  /** `restart`: whether the start it schedules counts as an automatic restart. */
  private schedule(delay: number, restart = true): void {
    this.state = 'restarting';
    const epoch = this.epoch;
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      void this.serial(async () => {
        if (this.closing || epoch !== this.epoch || !this.desired || this.child) {
          if (!this.child && this.state === 'restarting') this.state = 'stopped';
          return;
        }
        if (this.options.wanted && !this.options.wanted()) {
          this.desired = false;
          this.state = 'stopped';
          this.options.log(`${this.options.name} is no longer supervised: not restarting it`);
          return;
        }
        if (restart) this.restarts++;
        await this.launch(false);
      }).catch((error: unknown) =>
        this.options.log(`could not start ${this.options.name}: ${describe(error)}`),
      );
    }, delay);
  }

  /**
   * Inside the queue: a graceful stop, then the handle after the grace.
   * Whether it exited; one that did not stays the child, `running`.
   */
  private async end(child: SupervisedChild): Promise<boolean> {
    this.state = 'stopping';
    const deadline = this.clock.now() + this.timing.stopGraceMs;
    const stopped = await this.within(
      // A request that failed proves nothing: only the exit does.
      child
        .requestStop(deadline)
        .catch(() => {})
        .then(() => child.exited),
      this.timing.stopGraceMs,
    );
    if (!stopped) {
      this.options.log(`${this.options.name} (pid ${child.pid}) did not stop in time: ending it`);
      await child
        .kill()
        .catch((error: unknown) =>
          this.options.log(
            `could not end ${this.options.name}: ${error instanceof Error ? error.message : error}`,
          ),
        );
      if (!(await this.within(child.exited, this.timing.killWaitMs))) {
        this.options.log(`${this.options.name} (pid ${child.pid}) still runs after being ended`);
        if (this.child === child) {
          this.state = 'running';
          return false;
        }
      }
    }
    if (this.child === child) this.child = undefined;
    this.state = 'stopped';
    return true;
  }

  private within(promise: Promise<unknown>, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = this.clock.setTimeout(() => resolve(false), ms);
      void promise.then(
        () => {
          this.clock.clearTimeout(timer);
          resolve(true);
        },
        () => {
          this.clock.clearTimeout(timer);
          resolve(true);
        },
      );
    });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

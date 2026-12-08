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
 * and then ends it by its handle.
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
  /** Its exit status; null for a process that was ended or could not run. */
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
 */
export class ServiceRefusal extends Error {
  constructor(
    message: string,
    readonly transient = false,
  ) {
    super(message);
    this.name = 'ServiceRefusal';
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
      if (this.state === 'starting' || this.state === 'running') return { outcome: 'already' };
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
   * cancelled either way.
   */
  stop(): Promise<ServiceOutcome> {
    return this.serial(async () => {
      this.desired = false;
      const pending = this.timer !== undefined;
      this.cancelTimer();
      const child = this.child;
      if (!child) {
        this.state = 'stopped';
        return { outcome: pending ? 'accepted' : 'already' };
      }
      await this.end(child);
      return { outcome: 'accepted' };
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

  /** Inside the queue. `explicit`: answer a refusal rather than retry it. */
  private async launch(explicit: boolean): Promise<ServiceOutcome> {
    const blocked = await this.options.blocked?.();
    if (blocked) {
      this.options.log(`${blocked.reason}; looking again in ${blocked.retryMs / 1000} s`);
      this.schedule(blocked.retryMs);
      return { outcome: 'refused', message: blocked.reason };
    }
    this.state = 'starting';
    let child: SupervisedChild;
    try {
      child = await this.options.spawn();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log(`could not start ${this.options.name}: ${message}`);
      this.state = 'stopped';
      if (!explicit && error instanceof ServiceRefusal && !error.transient) this.desired = false;
      else if (!explicit) this.failed(null);
      return { outcome: 'refused', message: message.slice(0, 512) };
    }
    this.child = child;
    this.state = 'running';
    this.options.log(`started ${this.options.name} (pid ${child.pid})`);
    void child.exited.then((code) => this.exited(child, code));
    return { outcome: 'accepted' };
  }

  private exited(child: SupervisedChild, code: number | null): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.options.exited?.(child, code);
    if (this.state === 'stopping') return; // end() settles it.
    this.state = 'stopped';
    const clean = this.options.clean(code);
    if (clean !== null) {
      this.desired = false;
      this.options.log(`${this.options.name} (pid ${child.pid}) exited ${String(code)}: ${clean}`);
      return;
    }
    this.options.log(`${this.options.name} (pid ${child.pid}) exited with status ${String(code)}`);
    this.failed(code);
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

  private schedule(delay: number): void {
    this.state = 'restarting';
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      void this.serial(async () => {
        if (this.closing || !this.desired || this.child) {
          if (!this.child && this.state === 'restarting') this.state = 'stopped';
          return;
        }
        if (this.options.wanted && !this.options.wanted()) {
          this.desired = false;
          this.state = 'stopped';
          this.options.log(`${this.options.name} is no longer supervised: not restarting it`);
          return;
        }
        this.restarts++;
        await this.launch(false);
      });
    }, delay);
  }

  /** Inside the queue: a graceful stop, then the handle after the grace. */
  private async end(child: SupervisedChild): Promise<void> {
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
      }
    }
    if (this.child === child) this.child = undefined;
    this.state = 'stopped';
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

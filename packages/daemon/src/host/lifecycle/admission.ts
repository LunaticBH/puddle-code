import { ApiError } from '../../http/errors.js';

const unavailable = () =>
  new ApiError(
    503,
    'host_maintenance',
    'The host is pausing requests for maintenance; inspect the outcome before retrying a write.',
  );

/** Drains admitted work only; each caller must include all of the writers it owns. */
export class HostAdmission {
  private held = false;
  private closed = false;
  private active = 0;
  private readonly changed = new Set<() => void>();
  private readonly awaiting = new Set<() => void>();
  /** Aborted while a pause that stops long work is held, and from close on. */
  private stopping = new AbortController();
  /** Aborted while any pause is held, and from close on. */
  private paused = new AbortController();

  /**
   * Aborts when admission closes (shutdown) or a pause taken with
   * `stopLongWork` (a host update) is held, so admitted work that could run
   * for minutes, such as removing a deleted profile's folder, stops in time
   * for the drain. Release collection's routine pause does not stop it. A
   * fresh signal follows that pause's release.
   */
  draining(): AbortSignal {
    return this.stopping.signal;
  }

  /**
   * Aborts while any pause is held, the routine one included, and from close
   * on. Only for admitted work that can end early with nothing lost, such as a
   * peer long-poll that then answers the current status, so no pause waits
   * out its wait. A fresh signal follows the pause's release.
   */
  pausing(): AbortSignal {
    return this.paused.signal;
  }

  assertOpen(): void {
    if (this.held || this.closed) throw unavailable();
  }

  enter(): () => void {
    this.assertOpen();
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.notify();
    };
  }

  async run<T>(action: () => Promise<T>): Promise<T> {
    const release = this.enter();
    try {
      return await action();
    } finally {
      release();
    }
  }

  /** Existing programme RPCs may await admission once; HTTP/user commands still use enter(). */
  async waitForOpen(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (!this.held || this.closed) return this.enter();
    // At most 16 programmes with 64 pending operations each. No work is dispatched here.
    if (this.awaiting.size >= 1024) throw unavailable();
    return new Promise((resolve, reject) => {
      const finish = (error?: unknown) => {
        this.awaiting.delete(check);
        signal.removeEventListener('abort', check);
        if (error !== undefined) reject(error);
        else {
          try {
            resolve(this.enter());
          } catch (failure) {
            reject(failure);
          }
        }
      };
      const check = () => {
        if (signal.aborted) finish(signal.reason);
        else if (this.closed) finish(unavailable());
        else if (!this.held) finish();
      };
      this.awaiting.add(check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });
  }

  /** A single coordinator holds the pause; a stale release cannot reopen a later hold. */
  pause(options: { stopLongWork?: boolean } = {}): {
    drain(timeoutMs?: number): Promise<void>;
    release(): void;
  } {
    this.assertOpen();
    this.held = true;
    this.paused.abort(unavailable());
    if (options.stopLongWork) this.stopping.abort(unavailable());
    let released = false;
    return {
      drain: (timeoutMs = 30_000) => this.wait(timeoutMs, () => !released),
      release: () => {
        if (released) return;
        released = true;
        this.held = false;
        if (!this.closed) this.paused = new AbortController();
        if (this.stopping.signal.aborted && !this.closed) this.stopping = new AbortController();
        this.notify();
      },
    };
  }

  /** Shutdown is irreversible even when a preceding coordinator releases its pause. */
  close(): void {
    this.closed = true;
    this.paused.abort(unavailable());
    this.stopping.abort(unavailable());
    this.notify();
  }

  drain(timeoutMs = 30_000): Promise<void> {
    if (!this.closed) throw new Error('Close admission or hold a pause before draining');
    return this.wait(timeoutMs, () => this.closed);
  }

  private wait(timeoutMs: number, valid: () => boolean): Promise<void> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000)
      return Promise.reject(new Error('Invalid admission drain deadline'));
    if (this.changed.size >= 8) return Promise.reject(new Error('Too many admission waiters'));
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        this.changed.delete(check);
        if (error) reject(error);
        else resolve();
      };
      const check = () => {
        if (!valid()) finish(new Error('Admission pause was released before draining'));
        else if (this.active === 0) finish();
      };
      const timer = setTimeout(
        () => finish(new Error('Host requests did not drain before the deadline')),
        timeoutMs,
      );
      timer.unref();
      this.changed.add(check);
      check();
    });
  }

  private notify(): void {
    for (const check of [...this.awaiting]) check();
    for (const check of [...this.changed]) check();
  }
}

import type { FrontendStatus } from '@puddle/shared';
import type { HostStoppingEvent } from '../../lib/transport/ws';

/**
 * `stopping`: a Shut down announced its services step (host-stopping, or this window's own
 * attempt). `stopped`: this window shows Puddle stopped, and nothing reconnects or polls.
 */
export type HostPhase = 'running' | 'stopping' | 'stopped';

export interface HostStoppedState {
  phase: HostPhase;
  /** A Start that could not bring Puddle back. Cleared by the next Start. */
  startFailed: boolean;
  starting: boolean;
  /**
   * Windows: the daemon is proven stopped but the home's supervisor did not exit. A Start can be
   * refused until it does, and so can puddle refresh. Cleared once Puddle runs again.
   */
  supervisorLeft: boolean;
}

export interface HostStoppedDeps {
  /** One GET /frontend/status of this window's own frontend, null when it fails. */
  readStatus(probe: boolean): Promise<FrontendStatus | null>;
  connected(): boolean;
  /** Hold or release the socket's reconnection and React Query's network. */
  hold(): void;
  release(): void;
  /** The existing frontend refresh, used only when the daemon is really down. */
  refresh(): Promise<boolean>;
  now(): number;
}

/** A stopped window that becomes visible probes once, at most this often. Never on a timer. */
export const VISIBLE_PROBE_MS = 30_000;

/**
 * After the socket dropped and stayed down, the single status read decides (2.7): a host
 * this frontend stopped, or one announced as stopping whose frontend lost its daemon, is
 * stopped. Anything else is an ordinary lost connection.
 */
export function droppedHostStopped(noticed: boolean, status: FrontendStatus | null): boolean {
  if (status?.stopped_on_request) return true;
  return noticed && status?.upstream !== 'ready';
}

/** The window-wide stopped state. Every transition is explicit; nothing here polls. */
export class HostStoppedStore {
  private state: HostStoppedState = {
    phase: 'running',
    startFailed: false,
    starting: false,
    supervisorLeft: false,
  };
  private attempt: string | null = null;
  private readonly listeners = new Set<() => void>();
  private confirming: Promise<boolean> | null = null;
  private start_: Promise<'resumed' | 'refreshing' | 'failed'> | null = null;
  private lastProbe: number | null = null;

  constructor(private readonly deps: HostStoppedDeps) {}

  snapshot = (): HostStoppedState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(next: Partial<HostStoppedState>): void {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }

  /** host-stopping and host-stopping-cancelled. A cancellation can come alone, or twice. */
  notice(event: HostStoppingEvent): void {
    if (event.stopping) {
      if (this.state.phase !== 'running') return;
      this.attempt = event.attempt_id;
      this.set({ phase: 'stopping' });
      return;
    }
    if (this.state.phase !== 'stopping' || this.attempt !== event.attempt_id) return;
    this.attempt = null;
    this.set({ phase: 'running' });
  }

  /**
   * This window's own attempt proved the daemon stopped. A dropped socket can confirm the stop
   * first, so a supervisor that did not exit is still noted on an already stopped window.
   */
  stopped(opts: { supervisorLeft?: boolean } = {}): void {
    if (this.state.phase === 'stopped') {
      if (opts.supervisorLeft && !this.state.supervisorLeft) this.set({ supervisorLeft: true });
      return;
    }
    this.attempt = null;
    this.deps.hold();
    this.set({ phase: 'stopped', startFailed: false, supervisorLeft: !!opts.supervisorLeft });
  }

  /** The socket dropped and stayed down past its grace: one status read, never repeated. */
  confirmDrop(): Promise<boolean> {
    if (this.state.phase === 'stopped') return Promise.resolve(true);
    this.confirming ??= (async () => {
      const noticed = this.state.phase === 'stopping';
      const status = await this.deps.readStatus(false);
      if (this.state.phase === 'stopped') return true;
      if (this.deps.connected()) return false;
      if (droppedHostStopped(noticed, status)) {
        // Every window and every reload learns a Windows supervisor that did not exit here,
        // from the read a drop already makes (fork 75), not only the window that followed it.
        this.stopped({ supervisorLeft: !!status?.supervisor_left });
        return true;
      }
      // The frontend still reaches its daemon: reconnect as normal and forget the notice.
      if (noticed && status?.upstream === 'ready') {
        this.attempt = null;
        this.set({ phase: 'running' });
      }
      return false;
    })().finally(() => {
      this.confirming = null;
    });
    return this.confirming;
  }

  /**
   * Start Puddle: one probe first. A daemon that answers is resumed without a refresh. Only a
   * daemon that is really down runs the existing refresh, which starts it.
   */
  start(): Promise<'resumed' | 'refreshing' | 'failed'> {
    this.start_ ??= (async () => {
      this.set({ starting: true, startFailed: false });
      this.lastProbe = this.deps.now();
      const status = await this.deps.readStatus(true);
      if (this.state.phase !== 'stopped') return 'resumed' as const;
      if (status?.upstream === 'ready') {
        this.resume();
        return 'resumed' as const;
      }
      if (await this.deps.refresh()) return 'refreshing' as const;
      this.set({ startFailed: true });
      return 'failed' as const;
    })().finally(() => {
      this.start_ = null;
      this.set({ starting: false });
    });
    return this.start_;
  }

  /** A stopped window became visible: notice a daemon started elsewhere, at most once in 30 s. */
  async visible(): Promise<void> {
    if (this.state.phase !== 'stopped' || this.start_) return;
    const now = this.deps.now();
    if (this.lastProbe !== null && now - this.lastProbe < VISIBLE_PROBE_MS) return;
    this.lastProbe = now;
    const status = await this.deps.readStatus(true);
    if (this.state.phase === 'stopped' && status?.upstream === 'ready') this.resume();
  }

  private resume(): void {
    this.attempt = null;
    this.deps.release();
    this.set({ phase: 'running', startFailed: false, supervisorLeft: false });
  }
}

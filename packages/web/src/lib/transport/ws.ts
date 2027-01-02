import { overSsh, sshTraffic } from './ssh-traffic';
import { requestTiming } from './request-timing';
import { WheelBatch } from './wheel';
import { toast } from 'sonner';
import {
  TRANSCRIPT_SUBSCRIPTION_LIMIT,
  type AgentNotification,
  type HistoryImport,
  type HistoryIndexCoverage,
  type LoginState,
  type SessionPrompt,
  type SessionStatus,
  type TranscriptResetReason,
  type WsClientMessage,
  type WsServerMessage,
} from '@puddle/shared';
import { recordLimitRefusal } from '../../features/chat/limit-refusal';
import { clearToken, tokenStore } from './auth';
import { browserTransport, type FrontendSocket } from './browser-transport';

/**
 * Singleton WebSocket manager. One socket carries every terminal and the
 * status feed; the first message after connect MUST be auth. On reconnect it
 * re-authenticates, re-attaches every registered terminal (the daemon replies
 * with a canonical screen/scrollback snapshot), and re-subscribes to status
 * and to every followed transcript.
 */

export interface StatusEvent {
  session: string;
  status: SessionStatus;
  last_activity_at: string | null;
  /**
   * An account switch in progress (fork 77): the status the session showed when
   * the switch was decided. Absent when none runs, or from an older host.
   */
  account_switching?: SessionStatus;
}

export interface RenameEvent {
  session: string;
  title: string | null;
  /** The agent's own name; present when the daemon also tracks it. */
  agent_title?: string | null;
  /** The terminal-title "sequence" name; present when the daemon also tracks it. */
  osc_title?: string | null;
}

/** A session's pending prompt changed (fork 60). Absent is unknown, null is none open. */
export interface PromptEvent {
  session: string;
  pending_prompt?: SessionPrompt | null;
}

/** An account's login state changed (protocol 15.1) — see the shared message. */
export interface AccountEvent {
  account_id: number;
  profile_id: string;
  logged_in: boolean;
  /** How a login ended (fork 83): for the login dialog only. */
  login_state?: LoginState;
}

export interface SessionSwitchEvent {
  source_session: string;
  target_session: string;
  target_project: string;
  cause: 'clear' | 'resume' | 'fork';
  outcome: 'rebound' | 'focused-existing';
}

export interface SessionsChangedEvent {
  project_ids: string[];
}

/**
 * A Claude app export import moved (`history-import`, fork 87), an import that
 * ended changed a profile's archive (`history-changed`), or the profile's
 * search index coverage moved (`history-index`, fork 89), or a continue's
 * state, step or progress changed (`history-continue`, fork 96). Local/SSH only.
 */
export type HistoryEvent =
  | { t: 'history-import'; profile_id: string; import: HistoryImport }
  | { t: 'history-changed'; profile_id: string }
  | { t: 'history-index'; profile_id: string; coverage: HistoryIndexCoverage }
  | HistoryContinueEvent;

/** A continue's `history-continue` message, as the shared WS schema infers it. */
export type HistoryContinueEvent = Extract<WsServerMessage, { t: 'history-continue' }>;

/** A Shut down announced its services step (`stopping`), or withdrew it. */
export interface HostStoppingEvent {
  stopping: boolean;
  attempt_id: string;
}

export interface TerminalHandlers {
  /**
   * Called for both the initial replay chunk and live output. A replay that
   * answers an observe attach carries the PTY's size when the daemon knows it.
   */
  onData(
    data: string,
    kind: 'replay' | 'output',
    before?: string,
    checkpoint?: string,
    continued?: boolean,
    size?: { cols: number; rows: number },
  ): void;
  resume?(): Extract<WsClientMessage, { t: 'attach' }>['resume'];
  pageHistory?(): boolean;
  onHistory?(id: string, data: string, before?: string): void;
  onExit?(code: number): void;
}

/** A followed transcript's hints (fork 57). */
export interface TranscriptHintHandlers {
  /**
   * The daemon confirmed the subscription: first, after a reconnect, when it
   * leaves the queue and after a retry. Hints may have been missed before it,
   * so the listener catches up. A listener joining a followed session hears it
   * at once.
   */
  onSubscribed?(): void;
  /**
   * The session is not followed (any more): the daemon refused it, or the
   * socket closed after it was confirmed. No hints come until `onSubscribed`.
   */
  onUnavailable?(): void;
  /** Complete lines were appended: pull `after=<newer>`. */
  onChanged(): void;
  /** What was read no longer holds: reload the newest page. */
  onReset(reason: TranscriptResetReason): void;
}

/**
 * Retries of a subscription the daemon refused as `busy`: after 5, 10, 20, 40
 * and 80 seconds, then not again until the next reconnect.
 */
export const TRANSCRIPT_RETRY_LIMITS = Object.freeze({ baseMs: 5_000, attempts: 5 });

interface TranscriptRegistration {
  handlers: Set<TranscriptHintHandlers>;
  /**
   * `waiting` to be sent, `sent` on the current socket and awaiting its reply,
   * `live` once confirmed, `refused` until a retry or the next reconnect.
   */
  state: 'waiting' | 'sent' | 'live' | 'refused';
  /** Busy refusals since the last confirmation or reconnect. */
  attempts: number;
  retry: ReturnType<typeof setTimeout> | null;
}

interface Registration {
  session: string;
  term: string;
  cols: number;
  rows: number;
  /**
   * Attach without claiming the PTY's size (fork 56). True until the viewer's
   * first real fit, and again after it yields its size by being hidden.
   */
  observe: boolean;
  handlers: TerminalHandlers;
  wheel: WheelBatch;
  release?: () => void;
  observed?: () => void;
  ready: boolean;
  live: boolean;
  pendingResize: boolean;
}

type WorktreeListener = (
  message: Extract<WsServerMessage, { t: 'worktree-changed' | 'worktrees-watched' }>,
) => void;
type ConnectionListener = (connected: boolean) => void;

const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;

function key(session: string, term: string): string {
  return `${session} ${term}`;
}

export class WsManager {
  private ws: FrontendSocket | null = null;
  private open = false;
  private backoff = INITIAL_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The resolved terminal colours to report (protocol 14.1) — the daemon
   * answers agents' OSC 10/11 colour queries from the last report, so
   * auto-theming agents match the app theme even though they query at spawn,
   * before any viewer attaches. Null until the shell learns the daemon speaks
   * 14.1 (ShellLayout wires it): a 14.0 daemon would reject the message.
   */
  private theme: { fg: string; bg: string } | null = null;
  private readonly terminals = new Map<string, Registration>();
  /** Followed transcripts by session, in subscription order (fork 57). */
  private readonly transcripts = new Map<string, TranscriptRegistration>();
  /**
   * Replies still due on this socket for subscriptions released before their
   * reply, by session. The daemon answers each subscription once, in order, so
   * these are skipped and never reach a later subscription of the session.
   */
  private readonly staleTranscriptReplies = new Map<string, number>();
  private readonly notificationListeners = new Set<(e: AgentNotification) => void>();
  private readonly statusListeners = new Set<(e: StatusEvent) => void>();
  private readonly renameListeners = new Set<(e: RenameEvent) => void>();
  private readonly promptListeners = new Set<(e: PromptEvent) => void>();
  private readonly accountListeners = new Set<(e: AccountEvent) => void>();
  private readonly switchListeners = new Set<(e: SessionSwitchEvent) => void>();
  private readonly sessionsChangedListeners = new Set<(e: SessionsChangedEvent) => void>();
  private readonly worktreeListeners = new Set<WorktreeListener>();
  private readonly hostUpdatesListeners = new Set<() => void>();
  private readonly hostStoppingListeners = new Set<(e: HostStoppingEvent) => void>();
  private readonly historyListeners = new Set<(e: HistoryEvent) => void>();
  /** Set while this window shows the host stopped by Shut down: nothing reconnects. */
  private suspended = false;
  private readonly connectionListeners = new Set<ConnectionListener>();
  private readonly readyListeners = new Set<() => void>();
  private readonly shellWaiters = new Map<
    string,
    Array<{ resolve(term: string): void; reject(error: Error): void }>
  >();

  /**
   * Registers a terminal and attaches it (now, or on the next connect). With
   * `observe` (a fork 56 host only) it attaches without claiming the PTY's size
   * until its first `resize`.
   */
  attach(
    session: string,
    term: string,
    cols: number,
    rows: number,
    handlers: TerminalHandlers,
    options: { observe?: boolean } = {},
  ): () => void {
    const registration: Registration = {
      session,
      term,
      cols,
      rows,
      observe: options.observe === true,
      handlers,
      wheel: new WheelBatch((data) => this.send({ t: 'stdin', session, term, data })),
      ready: false,
      live: false,
      pendingResize: false,
    };
    const prior = this.terminals.get(key(session, term));
    const replaced = prior?.ready === true;
    prior?.wheel.cancel();
    if (!this.open && overSsh()) registration.release = sshTraffic.attachingTerminal();
    this.terminals.set(key(session, term), registration);
    this.ensureConnected();
    if (this.open) this.attachViewer(registration);
    prior?.release?.();
    if (replaced) this.readyChanged();
    return () => {
      if (this.terminals.get(key(session, term)) === registration) this.detach(session, term);
    };
  }

  /**
   * Sends the attach for a viewer and marks it not ready until its replay. An
   * observer (fork 56) names no size: the daemon keeps the PTY's own grid.
   */
  private attachViewer(view: Registration) {
    const { session, term, cols, rows } = view;
    this.setReady(view, false);
    view.pendingResize = false;
    view.wheel.cancel();
    const ssh = overSsh();
    const release = view.release;
    view.release = ssh ? sshTraffic.attachingTerminal() : undefined;
    release?.();
    view.observed = ssh ? requestTiming.start() : undefined;
    const paged = ssh && requestTiming.link() !== 'fast' && view.handlers.pageHistory?.();
    this.send({
      t: 'attach',
      session,
      term,
      ...(view.observe ? { observe: true as const } : { cols, rows }),
      ...(paged ? { paged: true as const } : {}),
      ...(ssh && view.handlers.resume ? { resume: view.handlers.resume() } : {}),
    });
  }

  history(session: string, term: string, before: string, pages = 1) {
    if (!this.open || !this.terminals.has(key(session, term))) return;
    sshTraffic.interaction();
    this.send({ t: 'history', session, term, before, ...(pages > 1 ? { pages } : {}) });
  }

  detach(session: string, term: string): void {
    const registration = this.terminals.get(key(session, term));
    registration?.wheel.cancel();
    registration?.release?.();
    if (this.terminals.delete(key(session, term)) && this.open) {
      this.send({ t: 'detach', session, term });
    }
    if (registration?.ready) this.readyChanged();
  }

  /**
   * Whether input to this terminal would be delivered now: the socket is open
   * and its canonical screen has arrived. False through every re-attach (a
   * resume, restart, migration or reconnect) until its replay.
   */
  inputReady(session: string, term: string): boolean {
    return this.open && this.terminals.get(key(session, term))?.ready === true;
  }

  /** Called whenever any terminal's readiness may have changed. */
  onReadyChange(listener: () => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  /**
   * Sends input only to a ready terminal and says whether it did. Keystrokes
   * are never queued across a process replacement or sent to an attachment
   * whose canonical screen has not arrived yet. Callers that must not lose
   * input check `inputReady` first and refuse with a reason. Over a slow link a
   * burst of wheel reports is batched, never typed input.
   */
  write(session: string, term: string, data: string): boolean {
    const view = this.terminals.get(key(session, term));
    if (!this.open || !view?.ready) return false;
    const ssh = overSsh();
    if (ssh) sshTraffic.interaction();
    const link = requestTiming.link();
    view.wheel.write(data, !ssh || link === 'fast' ? 0 : link === 'slow' ? 100 : 48);
    return true;
  }

  private setReady(registration: Registration, ready: boolean): void {
    if (registration.ready === ready) return;
    registration.ready = ready;
    this.readyChanged();
  }

  private readyChanged(): void {
    for (const listener of [...this.readyListeners]) listener();
  }

  resize(session: string, term: string, cols: number, rows: number): void {
    const registration = this.terminals.get(key(session, term));
    // Fits also run before attachment and while a snapshot is in flight. Keep
    // only the latest geometry until the runtime has restored this viewer.
    if (!registration) return;
    registration.wheel.flush();
    registration.cols = cols;
    registration.rows = rows;
    registration.observe = false;
    if (this.open && registration.ready) this.send({ t: 'resize', session, term, cols, rows });
    else registration.pendingResize = true;
  }

  /**
   * A hidden viewer gives up the PTY's size: its next attach (after a
   * reconnect or resume) observes, and a resize still waiting for a replay is
   * dropped. Sends nothing now. Only for a fork 56 host.
   */
  yieldSize(session: string, term: string): void {
    const registration = this.terminals.get(key(session, term));
    if (!registration) return;
    registration.observe = true;
    registration.pendingResize = false;
  }

  spawnShell(session: string): Promise<string> {
    this.ensureConnected();
    if (!this.open) return Promise.reject(new Error('Connection is unavailable'));
    return new Promise((resolve, reject) => {
      const waiters = this.shellWaiters.get(session) ?? [];
      waiters.push({ resolve, reject });
      this.shellWaiters.set(session, waiters);
      if (this.open) this.send({ t: 'spawn-shell', session });
    });
  }

  /** Terminate a shell PTY; attached viewers learn through the `exit` event. */
  killShell(session: string, term: string): void {
    if (this.open) this.send({ t: 'kill-shell', session, term });
  }

  /**
   * Follow a session's transcript (fork 57 hosts only: an older daemon refuses
   * the message). One subscription per session however many listeners, at
   * most 16 out at once, the rest waiting in order until one is released or
   * refused. Subscriptions are sent again on every reconnect, like terminal
   * attaches. The daemon answers each one: a refusal names the session, so it
   * raises no toast, and a `busy` one is tried again a few times.
   */
  subscribeTranscript(session: string, handlers: TranscriptHintHandlers): () => void {
    let registration = this.transcripts.get(session);
    if (!registration) {
      registration = { handlers: new Set(), state: 'waiting', attempts: 0, retry: null };
      this.transcripts.set(session, registration);
    }
    const held = registration;
    held.handlers.add(handlers);
    this.ensureConnected();
    if (held.state === 'live') handlers.onSubscribed?.();
    else this.sendTranscriptSubscriptions();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.handlers.delete(handlers);
      if (held.handlers.size > 0 || this.transcripts.get(session) !== held) return;
      this.transcripts.delete(session);
      if (held.retry) clearTimeout(held.retry);
      held.retry = null;
      if (held.state === 'sent' || held.state === 'live') {
        if (held.state === 'sent')
          this.staleTranscriptReplies.set(
            session,
            (this.staleTranscriptReplies.get(session) ?? 0) + 1,
          );
        this.send({ t: 'unsubscribe-transcript', session });
        this.sendTranscriptSubscriptions();
      }
    };
  }

  /** Sends waiting subscriptions in order while fewer than 16 are out. */
  private sendTranscriptSubscriptions(): void {
    if (!this.open) return;
    let out = 0;
    for (const { state } of this.transcripts.values())
      if (state === 'sent' || state === 'live') out += 1;
    for (const [session, registration] of this.transcripts) {
      if (out >= TRANSCRIPT_SUBSCRIPTION_LIMIT) break;
      if (registration.state !== 'waiting') continue;
      registration.state = 'sent';
      out += 1;
      this.send({ t: 'subscribe-transcript', session });
    }
  }

  /** The daemon's reply to the oldest subscription of `session` still due, or null. */
  private transcriptReply(session: string): TranscriptRegistration | null {
    const stale = this.staleTranscriptReplies.get(session) ?? 0;
    if (stale > 0) {
      if (stale === 1) this.staleTranscriptReplies.delete(session);
      else this.staleTranscriptReplies.set(session, stale - 1);
      return null;
    }
    const registration = this.transcripts.get(session);
    return registration?.state === 'sent' ? registration : null;
  }

  private transcriptRefused(session: string, busy: boolean): void {
    const registration = this.transcriptReply(session);
    if (!registration) return;
    registration.state = 'refused';
    if (busy && registration.attempts < TRANSCRIPT_RETRY_LIMITS.attempts) {
      const delay = TRANSCRIPT_RETRY_LIMITS.baseMs * 2 ** registration.attempts;
      registration.attempts += 1;
      registration.retry = setTimeout(() => {
        registration.retry = null;
        if (this.transcripts.get(session) !== registration || registration.state !== 'refused')
          return;
        registration.state = 'waiting';
        this.sendTranscriptSubscriptions();
      }, delay);
    }
    for (const handlers of [...registration.handlers]) handlers.onUnavailable?.();
    // Its slot is free for a waiting session.
    this.sendTranscriptSubscriptions();
  }

  /** The socket went: every subscription goes out again on the next one. */
  private resetTranscripts(): void {
    this.staleTranscriptReplies.clear();
    for (const registration of this.transcripts.values()) {
      const wasLive = registration.state === 'live';
      if (registration.retry) clearTimeout(registration.retry);
      registration.retry = null;
      registration.state = 'waiting';
      registration.attempts = 0;
      if (wasLive) for (const handlers of [...registration.handlers]) handlers.onUnavailable?.();
    }
  }

  /** Status broadcasts for every session; also implies subscribe-status. */
  onStatus(listener: (e: StatusEvent) => void): () => void {
    this.statusListeners.add(listener);
    this.ensureConnected();
    return () => this.statusListeners.delete(listener);
  }

  onAgentNotification(listener: (e: AgentNotification) => void): () => void {
    this.notificationListeners.add(listener);
    this.ensureConnected();
    return () => this.notificationListeners.delete(listener);
  }

  /** Rename broadcasts for every session (UI renames and agent self-naming). */
  onRenamed(listener: (e: RenameEvent) => void): () => void {
    this.renameListeners.add(listener);
    this.ensureConnected();
    return () => this.renameListeners.delete(listener);
  }

  /** Pending prompt broadcasts (fork 60); also implies subscribe-status. */
  onPrompt(listener: (e: PromptEvent) => void): () => void {
    this.promptListeners.add(listener);
    this.ensureConnected();
    return () => this.promptListeners.delete(listener);
  }

  /** Account login-state broadcasts (15.1) — how the accounts UI goes green live. */
  onAccount(listener: (e: AccountEvent) => void): () => void {
    this.accountListeners.add(listener);
    this.ensureConnected();
    return () => this.accountListeners.delete(listener);
  }

  onSessionSwitched(listener: (e: SessionSwitchEvent) => void): () => void {
    this.switchListeners.add(listener);
    this.ensureConnected();
    return () => this.switchListeners.delete(listener);
  }

  onSessionsChanged(listener: (e: SessionsChangedEvent) => void): () => void {
    this.sessionsChangedListeners.add(listener);
    this.ensureConnected();
    return () => this.sessionsChangedListeners.delete(listener);
  }

  onConnectionChange(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  onWorktreeEvent(listener: WorktreeListener) {
    this.worktreeListeners.add(listener);
    return () => {
      this.worktreeListeners.delete(listener);
    };
  }

  watchWorktrees(sessions: string[]) {
    if (overSsh()) this.send({ t: 'watch-worktrees', sessions });
  }

  onHostUpdatesChanged(listener: () => void): () => void {
    this.hostUpdatesListeners.add(listener);
    this.ensureConnected();
    return () => this.hostUpdatesListeners.delete(listener);
  }

  /** Shut down notices (fork 67): `stopping` true on host-stopping, false on its cancellation. */
  onHostStopping(listener: (e: HostStoppingEvent) => void): () => void {
    this.hostStoppingListeners.add(listener);
    this.ensureConnected();
    return () => this.hostStoppingListeners.delete(listener);
  }

  /**
   * History import progress and archive changes (fork 87), for the archive views
   * while they are mounted and an upload while it is sent.
   */
  onHistory(listener: (e: HistoryEvent) => void): () => void {
    this.historyListeners.add(listener);
    this.ensureConnected();
    return () => this.historyListeners.delete(listener);
  }

  isConnected(): boolean {
    return this.open;
  }

  /**
   * The host was stopped by Shut down: no reconnection is scheduled or opened until
   * `resume`, whatever listeners register meanwhile. An open socket is left as it is.
   */
  suspend(): void {
    this.suspended = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  /** The host answers again: reconnect once now, with the first backoff after it. */
  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    this.backoff = INITIAL_BACKOFF_MS;
    if (this.ws || this.reconnectTimer || !this.dependants()) return;
    this.connect();
  }

  /** Report the terminal colours (14.1) — now, and again on every reconnect. */
  reportTheme(fg: string, bg: string): void {
    if (this.theme && this.theme.fg === fg && this.theme.bg === bg) return;
    this.theme = { fg, bg };
    if (this.open) this.send({ t: 'theme', fg, bg });
  }

  /** Drops the socket (e.g. token change); registrations survive a reconnect. */
  reset(): void {
    this.ws?.close();
  }

  /** A different host must never inherit terminal registrations or uncertain writes. */
  switchHost(): void {
    const socket = this.ws;
    this.ws = null;
    this.open = false;
    // Another host was never stopped by this window's Shut down.
    this.suspended = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.releaseViewers();
    this.terminals.clear();
    for (const { retry } of this.transcripts.values()) if (retry) clearTimeout(retry);
    this.transcripts.clear();
    this.staleTranscriptReplies.clear();
    for (const waiters of this.shellWaiters.values())
      for (const waiter of waiters) waiter.reject(new Error('Host changed'));
    this.shellWaiters.clear();
    socket?.close();
    for (const listener of this.connectionListeners) listener(false);
    this.readyChanged();
  }

  private releaseViewers() {
    for (const view of this.terminals.values()) {
      view.wheel.cancel();
      view.release?.();
      view.ready = false;
    }
  }

  private ensureConnected(): void {
    if (this.ws || this.reconnectTimer || this.suspended) return;
    this.connect();
  }

  /** Whether anything depends on the socket, so a dropped one is worth reopening. */
  private dependants(): boolean {
    return (
      this.terminals.size > 0 ||
      this.transcripts.size > 0 ||
      this.statusListeners.size > 0 ||
      this.notificationListeners.size > 0 ||
      this.renameListeners.size > 0 ||
      this.promptListeners.size > 0 ||
      this.accountListeners.size > 0 ||
      this.switchListeners.size > 0 ||
      this.sessionsChangedListeners.size > 0 ||
      this.historyListeners.size > 0
    );
  }

  private connect(): void {
    const token = tokenStore.get();
    const remote = browserTransport();
    if (!token && !remote) return; // the token gate is showing; nothing to do yet
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws: FrontendSocket = remote
      ? remote.socket()
      : new WebSocket(`${proto}://${window.location.host}/ws`);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) {
        ws.close();
        return;
      }
      if (!remote) ws.send(JSON.stringify({ t: 'auth', token }));
    });
    ws.addEventListener('message', (evt) => {
      if (this.ws !== ws) return;
      let message: WsServerMessage;
      try {
        message = JSON.parse(String(evt.data)) as WsServerMessage;
      } catch {
        return;
      }
      if (message.t === 'authenticated') {
        if (this.open) return;
        this.open = true;
        this.backoff = INITIAL_BACKOFF_MS;
        this.send({ t: 'subscribe-status' });
        if (this.theme) this.send({ t: 'theme', ...this.theme });
        for (const registration of this.terminals.values()) {
          this.attachViewer(registration);
        }
        // Hints sent while the socket was down are lost: each listener catches
        // up when the daemon confirms its subscription again.
        this.resetTranscripts();
        this.sendTranscriptSubscriptions();
        for (const listener of this.connectionListeners) listener(true);
      } else if (this.open) this.handle(message);
    });
    ws.addEventListener('close', (event) => {
      if (this.ws !== ws) return;
      const wasOpen = this.open;
      this.releaseViewers();
      this.open = false;
      this.ws = null;
      this.resetTranscripts();
      for (const waiters of this.shellWaiters.values())
        for (const waiter of waiters)
          waiter.reject(new Error('Connection lost; operation outcome is unknown'));
      this.shellWaiters.clear();
      // Nothing is ready until each terminal's next replay on a new socket.
      for (const registration of this.terminals.values()) registration.ready = false;
      if (wasOpen) for (const listener of this.connectionListeners) listener(false);
      if (wasOpen) this.readyChanged();
      if (event.code === 4401 && event.reason === 'browser_rejected') {
        clearToken();
        return;
      }
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    // Suspended by Shut down: only `resume` opens the next socket.
    if (this.reconnectTimer || this.suspended) return;
    // Nothing depends on the socket → let it stay down until something does.
    if (!this.dependants()) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
  }

  private send(msg: WsClientMessage): void {
    if (this.open && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private handle(msg: WsServerMessage): void {
    switch (msg.t) {
      case 'worktree-changed':
      case 'worktrees-watched':
        for (const listener of this.worktreeListeners) listener(msg);
        break;
      case 'agent-notification':
        for (const listener of this.notificationListeners) listener(msg);
        break;
      case 'replay': {
        const registration = this.terminals.get(key(msg.session, msg.term));
        if (!registration) break;
        registration.wheel.cancel();
        registration.observed?.();
        registration.release?.();
        this.setReady(registration, true);
        if (registration.pendingResize) {
          registration.pendingResize = false;
          const { session, term, cols, rows } = registration;
          this.send({ t: 'resize', session, term, cols, rows });
        }
        const size =
          msg.cols !== undefined && msg.rows !== undefined
            ? { cols: msg.cols, rows: msg.rows }
            : undefined;
        if (size)
          registration.handlers.onData(
            msg.data,
            msg.t,
            msg.before,
            msg.checkpoint,
            msg.continued,
            size,
          );
        else if (msg.checkpoint)
          registration.handlers.onData(msg.data, msg.t, msg.before, msg.checkpoint, msg.continued);
        else registration.handlers.onData(msg.data, msg.t, msg.before);
        break;
      }
      case 'history':
        this.terminals
          .get(key(msg.session, msg.term))
          ?.handlers.onHistory?.(msg.id, msg.data, msg.before);
        break;
      case 'output':
        this.terminals.get(key(msg.session, msg.term))?.handlers.onData(msg.data, msg.t);
        break;
      case 'exit': {
        const registration = this.terminals.get(key(msg.session, msg.term));
        if (registration) {
          this.setReady(registration, false);
          registration.wheel.cancel();
          registration.release?.();
          registration.handlers.onExit?.(msg.code);
        }
        // An agent exit can precede (or be coalesced out of) the status feed.
        // Shell exits alone do not replace the session's runtime.
        if (msg.term === 'agent' && registration) registration.live = false;
        break;
      }
      case 'status': {
        const live = ['starting', 'running', 'waiting_input'].includes(msg.status);
        for (const registration of this.terminals.values()) {
          // Auxiliary shells are not recreated by a session restart. Keep
          // their ended transcripts; attaching nonexistent shells is an error.
          if (registration.session !== msg.session || registration.term !== 'agent') continue;
          if (live && !registration.live) {
            // Independent owners pin attachments to one terminal generation.
            // A resume must resolve a new attachment, even on the same socket.
            this.attachViewer(registration);
          }
          registration.live = live;
        }
        for (const listener of this.statusListeners) {
          listener({
            session: msg.session,
            status: msg.status,
            last_activity_at: msg.last_activity_at,
            ...(msg.account_switching === undefined
              ? {}
              : { account_switching: msg.account_switching }),
          });
        }
        break;
      }
      case 'renamed':
        for (const listener of this.renameListeners) {
          listener({
            session: msg.session,
            title: msg.title,
            agent_title: msg.agent_title,
            osc_title: msg.osc_title,
          });
        }
        break;
      case 'agent-prompt':
        for (const listener of this.promptListeners)
          listener(
            msg.pending_prompt === undefined
              ? { session: msg.session }
              : { session: msg.session, pending_prompt: msg.pending_prompt },
          );
        break;
      case 'account':
        for (const listener of this.accountListeners) {
          listener({
            account_id: msg.account_id,
            profile_id: msg.profile_id,
            logged_in: msg.logged_in,
            ...(msg.login_state !== undefined ? { login_state: msg.login_state } : {}),
          });
        }
        break;
      case 'session-switched':
        for (const listener of this.switchListeners) listener(msg);
        break;
      case 'sessions-changed':
        for (const listener of this.sessionsChangedListeners) listener(msg);
        break;
      case 'host-updates-changed':
        for (const listener of this.hostUpdatesListeners) listener();
        break;
      case 'host-stopping':
      case 'host-stopping-cancelled':
        for (const listener of this.hostStoppingListeners)
          listener({ stopping: msg.t === 'host-stopping', attempt_id: msg.attempt_id });
        break;
      case 'history-import':
        for (const listener of this.historyListeners)
          listener({ t: msg.t, profile_id: msg.profile_id, import: msg.import });
        break;
      case 'history-changed':
        for (const listener of this.historyListeners)
          listener({ t: msg.t, profile_id: msg.profile_id });
        break;
      case 'history-index':
        for (const listener of this.historyListeners)
          listener({ t: msg.t, profile_id: msg.profile_id, coverage: msg.coverage });
        break;
      case 'history-continue':
        for (const listener of this.historyListeners)
          listener({
            t: msg.t,
            profile_id: msg.profile_id,
            id: msg.id,
            state: msg.state,
            step: msg.step,
            progress: msg.progress,
          });
        break;
      case 'transcript-changed':
        for (const handlers of [...(this.transcripts.get(msg.session)?.handlers ?? [])])
          handlers.onChanged();
        break;
      case 'transcript-reset':
        for (const handlers of [...(this.transcripts.get(msg.session)?.handlers ?? [])])
          handlers.onReset(msg.reason);
        break;
      case 'transcript-subscribed': {
        const registration = this.transcriptReply(msg.session);
        if (!registration) break;
        registration.state = 'live';
        registration.attempts = 0;
        for (const handlers of [...registration.handlers]) handlers.onSubscribed?.();
        break;
      }
      case 'transcript-unavailable':
        this.transcriptRefused(msg.session, msg.reason === 'busy');
        break;
      case 'shell-spawned': {
        const waiters = this.shellWaiters.get(msg.session);
        const next = waiters?.shift();
        if (next) next.resolve(msg.term);
        break;
      }
      // Failures are never swallowed: the daemon raises these precisely
      // because the user needs to see them, and they arrive whichever tab is
      // open. `detail` is the process's own last output, shown verbatim.
      case 'notice':
        // Why automatic continue did not move a session (fork 77), for its limit banner.
        if (msg.session !== undefined && msg.auto_continue_reason !== undefined)
          recordLimitRefusal(msg.session, msg.auto_continue_reason);
        (msg.level === 'warning' ? toast.warning : toast.error)(msg.title, {
          ...(msg.detail !== undefined ? { description: msg.detail } : {}),
          duration: 12_000, // long enough to read an error and act on it
        });
        break;
      case 'error':
        toast.error('Connection error', {
          id: `ws-error:${msg.message}`,
          description: msg.message,
        });
        break;
    }
  }
}

export const wsManager = new WsManager();

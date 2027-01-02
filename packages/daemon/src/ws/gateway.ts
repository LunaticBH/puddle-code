import type { RuntimeTerminals, RuntimeTerminalView } from '../runtime/controller/terminals.js';
import type { PromptEvent } from '../runtime/controller/prompts.js';
import type { ProfileAccess } from '../security/profile-access.js';
import type { AuthorityResource, LeaseRegistry } from '../security/leases.js';
import { homedir } from 'node:os';
import type { WSContext } from 'hono/ws';
import {
  HOME_STREAM,
  TRANSCRIPT_SUBSCRIPTION_LIMIT,
  wsClientMessageSchema,
  wsTerminalSizeSchema,
  type Account,
  type LoginState,
  type AgentNotification,
  type WsServerMessage,
} from '@puddle/shared';
import type { LogStore } from '../logs/log-store.js';
import type { PtyDataEvent, PtyExitEvent, PtyManager } from '../pty/pty-manager.js';
import type { TerminalTheme } from '../pty/terminal-theme.js';
import type {
  NoticeEvent,
  RenameEvent,
  SessionService,
  SessionSwitchEvent,
  StatusEvent,
  AccountSwitchEvent,
} from '../sessions/service.js';
import type {
  ConversationCatalogue,
  SessionsChangedEvent,
} from '../sessions/conversation-catalogue.js';
import type { FollowerEvent } from '../sessions/transcript/follower.js';
import { ApiError } from '../http/errors.js';
import { HostAdmission } from '../host/lifecycle/admission.js';
import { stripDeviceReplies } from './device-replies.js';
import { defaultShell } from '../pty/shell.js';
import { WorktreeWatch } from './worktree-watch.js';
import { TerminalPacing } from './pacing.js';
import { RedrawEncoder } from './redraw.js';
import { ReplayHistory } from './history.js';
import { RuntimeBufferBudget } from '../runtime/resources/budget.js';
import { isTerminalSubmission } from '../pty/submission.js';

/** The live transcript followers (`TranscriptFollowers`), as the gateway uses them. */
export interface TranscriptHintSource {
  /** Follow a session. The release, or null when no more sessions can be followed. */
  acquire(sessionId: string, listener: (event: FollowerEvent) => void): (() => void) | null;
  /** Bring a followed session's next pass forward, after a status change. */
  wake(sessionId: string): void;
}

/** Transcript hints are held this long and sent as one per session per connection (fork 57). */
export const TRANSCRIPT_HINT_MS = 100;

interface TranscriptSubscription {
  release: () => void;
  timer: NodeJS.Timeout | null;
  pending: WsServerMessage | null;
}

export interface WsGatewayDeps {
  admission?: HostAdmission;
  terminalIO?: HostAdmission;
  runtimeTerminals?: RuntimeTerminals;
  authority: LeaseRegistry;
  profileAccess?: ProfileAccess;
  ptys: PtyManager;
  logs: LogStore;
  service: SessionService;
  catalogue?: ConversationCatalogue;
  /** The last client-reported terminal colours (14.1) — see terminal-theme.ts. */
  theme: TerminalTheme;
  /** Live transcript followers for `subscribe-transcript` (fork 57). */
  transcripts?: TranscriptHintSource;
  /**
   * What a viewer sent to one of a session's terminals, before it is
   * forwarded: the owner's use, which withdraws automatic continue's second
   * decision (K13, `owner-activity.ts`), and a typed line may open a
   * conversation the daemon captures itself (K23 review).
   */
  ownerInput?(sessionId: string, data: string, term: string): void;
}

interface WsEventHandlers {
  onMessage: (evt: { data: unknown }, ws: WSContext) => void;
  onClose: (evt: unknown, ws: WSContext) => void;
}

/**
 * A TUI may redraw far faster than a browser can paint (Codex has been
 * observed emitting more than 100 synchronised redraws per second). Coalesce
 * the tiny node-pty chunks into approximately one browser-frame message while
 * bounding how much output can wait in memory. The bytes and their order stay
 * exact; only the WebSocket envelope cadence changes.
 */
const OUTPUT_BATCH_MS = 16;
const OUTPUT_BATCH_MAX_CHARS = 64 * 1024;

interface PendingOutput {
  stream: string;
  term: string;
  chunks: string[];
  chars: number;
  timer: NodeJS.Timeout;
}

interface PendingAttach {
  messages: WsServerMessage[];
}

/**
 * WebSocket hub (SPEC §6). Any number of viewers may attach to the same
 * (stream, term); output/status/exit broadcast to all of them and stdin is
 * accepted from any (last-writer-wins, like tmux). Auth is the mandatory
 * first message — browsers cannot set WS headers.
 */
export class WsGateway {
  hostUpdatesChanged(): void {
    this.hostNotice({ t: 'host-updates-changed' });
  }
  /** Shut down's notices (fork 67): host-wide, so the profile filter drops them for remote leases. */
  hostStopping(attemptId: string): void {
    this.hostNotice({ t: 'host-stopping', attempt_id: attemptId });
  }
  hostStoppingCancelled(attemptId: string): void {
    this.hostNotice({ t: 'host-stopping-cancelled', attempt_id: attemptId });
  }
  private hostNotice(message: WsServerMessage): void {
    for (const ws of this.statusSubs) {
      try {
        this.send(ws, message);
      } catch {
        /* A lost viewer must not change the result of a committed host operation. */
      }
    }
  }
  private readonly admission: HostAdmission;
  private readonly terminalIO: HostAdmission;
  private readonly externalViews = new Map<string, Map<WSContext, RuntimeTerminalView>>();
  private readonly historyBudget = new RuntimeBufferBudget({ bytes: 32 * 1024 * 1024, count: 128 });
  private readonly histories = new WeakMap<WSContext, Map<string, ReplayHistory>>();
  private readonly resources = new Map<WSContext, AuthorityResource>();
  private readonly viewers = new Map<string, Set<WSContext>>();
  private readonly statusSubs = new Set<WSContext>();
  private readonly pendingOutput = new Map<string, PendingOutput>();
  /** Live messages held until a new viewer has received its snapshot. */
  private readonly pendingAttaches = new Map<string, Map<WSContext, PendingAttach>>();
  /**
   * The one viewer per (stream, term) whose device-query answers reach the
   * PTY (see device-replies.ts): the most recent attacher/resizer — the same
   * viewer whose grid won the PTY size, so its cursor reports are the
   * authoritative ones. Other viewers' reply-shaped stdin is stripped; with
   * a single viewer nothing ever is.
   */
  private readonly responders = new Map<string, WSContext>();

  constructor(private readonly deps: WsGatewayDeps) {
    this.admission = deps.admission ?? new HostAdmission();
    this.terminalIO = deps.terminalIO ?? this.admission;
    deps.ptys.on('data', (e: PtyDataEvent) => {
      this.queueOutput(e.stream, e.term, e.data);
    });
    deps.ptys.on('exit', (e: PtyExitEvent) => {
      this.flushOutput(this.key(e.stream, e.term));
      this.broadcast(this.key(e.stream, e.term), {
        t: 'exit',
        session: e.stream,
        term: e.term,
        code: e.exitCode,
      });
    });
    deps.service.on('agent-notification', (event: AgentNotification) => {
      for (const ws of this.statusSubs) this.send(ws, event);
    });
    deps.service.on('status', (e: StatusEvent) => {
      // A session that starts running is polled at once, not after its idle interval.
      deps.transcripts?.wake(e.session);
      // An account switch in progress (fork 77) rides on every status meanwhile.
      const switching = deps.service.accountSwitching?.(e.session);
      for (const ws of this.statusSubs) {
        this.send(ws, {
          t: 'status',
          session: e.session,
          status: e.status,
          last_activity_at: e.last_activity_at,
          ...(switching === undefined ? {} : { account_switching: switching }),
        });
      }
    });
    // An account switch began or ended (fork 77): a status message with the
    // session's current status, without `account_switching` once it ended.
    deps.service.on('account-switch', (e: AccountSwitchEvent) => {
      for (const ws of this.statusSubs) {
        this.send(ws, {
          t: 'status',
          session: e.session,
          status: e.status,
          last_activity_at: e.last_activity_at,
          ...(e.account_switching === undefined ? {} : { account_switching: e.account_switching }),
        });
      }
    });
    // An open permission prompt (fork 60). Profile access drops it for remote
    // leases until chat-mode C33.
    deps.service.on('agent-prompt', (e: PromptEvent) => {
      for (const ws of this.statusSubs)
        this.send(ws, {
          t: 'agent-prompt',
          session: e.session,
          ...(e.pending_prompt !== undefined ? { pending_prompt: e.pending_prompt } : {}),
        });
    });
    // Failures go to EVERY status subscriber, not just a client attached to the
    // stream — the user is usually looking at another tab when one happens.
    deps.service.on('notice', (e: NoticeEvent) => {
      for (const ws of this.statusSubs) {
        this.send(ws, {
          t: 'notice',
          level: e.level,
          title: e.title,
          ...(e.detail !== undefined ? { detail: e.detail } : {}),
          ...(e.session !== undefined ? { session: e.session } : {}),
          ...(e.term !== undefined ? { term: e.term } : {}),
          ...(e.auto_continue_reason !== undefined
            ? { auto_continue_reason: e.auto_continue_reason.slice(0, 500) }
            : {}),
        });
      }
    });
    deps.service.on('renamed', (e: RenameEvent) => {
      for (const ws of this.statusSubs) {
        this.send(ws, {
          t: 'renamed',
          session: e.session,
          title: e.title,
          agent_title: e.agent_title,
          osc_title: e.osc_title,
        });
      }
    });
    const sessionsChanged = (e: SessionsChangedEvent) => {
      for (const ws of this.statusSubs) {
        this.send(ws, { t: 'sessions-changed', project_ids: e.projectIds });
      }
    };
    deps.catalogue?.on('sessions-changed', sessionsChanged);
    deps.service.on('sessions-changed', sessionsChanged);
    deps.service.on('session-switched', (e: SessionSwitchEvent) => {
      for (const ws of this.statusSubs) {
        this.send(ws, {
          t: 'session-switched',
          source_session: e.sourceSession,
          target_session: e.targetSession,
          target_project: e.targetProject,
          cause: e.cause,
          outcome: e.outcome,
        });
      }
    });
  }

  /**
   * An account's login state changed (protocol 15.1) — to every status
   * subscriber, like notices: the settings dialog showing the badge is a
   * status subscriber wherever it is open, and login verification lands
   * asynchronously after the login PTY exits, when no request is in flight
   * to carry the answer back.
   */
  accountChanged(account: Account, loginState?: LoginState): void {
    for (const ws of this.statusSubs) {
      this.send(ws, {
        t: 'account',
        account_id: account.id,
        profile_id: account.profile_id,
        logged_in: account.logged_in,
        // How a login ended (fork 83): the login dialog says so and closes.
        ...(loginState ? { login_state: loginState } : {}),
      });
    }
  }

  /**
   * An import's progress, the end of an import that changed the archive
   * (fork 87), the search index's coverage (fork 89) or a continue's change
   * (fork 96), to every status subscriber. Profile-scoped with no session:
   * `send` drops it for every remote lease, so only local/SSH connections,
   * which are host-wide, receive it.
   */
  historyEvent(
    message: Extract<
      WsServerMessage,
      | { t: 'history-import' }
      | { t: 'history-changed' }
      | { t: 'history-index' }
      | { t: 'history-continue' }
    >,
  ): void {
    for (const ws of this.statusSubs) {
      try {
        this.send(ws, message);
      } catch {
        /* A lost viewer must not change an import. */
      }
    }
  }

  /** Terminal views attached to a stream's terminal (the login watch, K21). */
  viewerCount(stream: string, term: string): number {
    return this.viewers.get(this.key(stream, term))?.size ?? 0;
  }

  /** Per-connection handler factory for upgradeWebSocket. */
  connection(): WsEventHandlers {
    let resource: AuthorityResource | null = null;
    const attached = new Set<string>();
    const transcripts = new Map<string, TranscriptSubscription>();
    const redraw = new RedrawEncoder();
    const pacing = new TerminalPacing();
    let watch: WorktreeWatch | undefined;

    const onMessage = (evt: { data: unknown }, ws: WSContext): void => {
      const parsed = wsClientMessageSchema.safeParse(this.decode(evt.data));
      if (!parsed.success) {
        this.send(ws, { t: 'error', message: 'malformed message' });
        return;
      }
      const msg = parsed.data;
      if (msg.t === 'auth') {
        if (resource) {
          ws.close(4401, 'already authenticated');
          return;
        }
        resource = this.deps.authority.attach(msg.token, msg.resource ?? '', () =>
          ws.close(4401, 'upstream_expired'),
        );
        if (!resource) {
          ws.close(4401, 'upstream_expired');
          return;
        }
        this.resources.set(ws, resource);
        this.send(ws, { t: 'authenticated' });
        return;
      }
      if (!resource?.valid()) {
        ws.close(4401, 'upstream_expired');
        return;
      }
      try {
        if (
          resource.profile &&
          'session' in msg &&
          !this.deps.profileAccess?.session(resource.profile, msg.session)
        )
          throw new ApiError(
            403,
            'profile_scope',
            'This session is outside the registered profile',
          );
        if (msg.t === 'received') {
          if (!resource.profile) pacing.received(msg.frame);
          return;
        }
        const admission =
          msg.t === 'attach' ||
          msg.t === 'history' ||
          msg.t === 'stdin' ||
          msg.t === 'resize' ||
          msg.t === 'theme'
            ? this.terminalIO
            : this.admission;
        // Following a transcript holds no writers, so maintenance does not refuse it.
        if (
          msg.t !== 'detach' &&
          msg.t !== 'subscribe-status' &&
          msg.t !== 'subscribe-transcript' &&
          msg.t !== 'unsubscribe-transcript'
        )
          admission.assertOpen();
        switch (msg.t) {
          case 'watch-worktrees': {
            if (resource.profile) throw ApiError.badRequest('profile_scope', 'Unavailable');
            watch ??= new WorktreeWatch(
              (id) => this.deps.service.get(id).worktree_path,
              (session) => this.send(ws, { t: 'worktree-changed', session }),
            );
            this.send(ws, { t: 'worktrees-watched', sessions: watch.set(msg.sessions) });
            break;
          }
          case 'history': {
            if (resource.profile) throw ApiError.badRequest('profile_scope', 'Unavailable');
            const key = this.key(msg.session, msg.term);
            const history = this.histories.get(ws)?.get(key);
            const page = history?.take(msg.before, msg.pages);
            if (!page) break; // stale attachment or duplicate request
            if (!page.before) this.dropHistory(ws, key);
            this.send(ws, { t: 'history', session: msg.session, term: msg.term, ...page });
            break;
          }
          case 'attach': {
            const external = this.deps.runtimeTerminals?.hasSession(msg.session) ?? false;
            if (external) this.deps.service.get(msg.session);
            else this.assertStream(msg.session);
            const key = this.key(msg.session, msg.term);
            // The canonical terminal has already parsed output waiting in our
            // WS batch. Deliver that batch only to the OLD viewers first, or
            // this new viewer would receive it once in the snapshot and once
            // as live output.
            this.flushOutput(key);
            this.dropHistory(ws, key);
            const paged = msg.paged && !resource.profile;
            const viewer = msg.redraw && !resource.profile ? Symbol() : null;
            const paced = !!viewer && !!msg.pace;
            const send = (message: WsServerMessage) => {
              if (paged && message.t === 'replay' && !message.continued) {
                // An observer (fork 56) has no size of its own: page by the PTY's.
                const rows = msg.rows ?? message.rows;
                const history =
                  rows === undefined
                    ? null
                    : ReplayHistory.create(message.data, rows, this.historyBudget);
                if (history) {
                  let histories = this.histories.get(ws);
                  if (!histories) this.histories.set(ws, (histories = new Map()));
                  histories.set(key, history);
                  message = { ...message, ...history.initial() };
                }
              }
              if (viewer && message.t === 'output') {
                message = redraw.encode(viewer, message, paced);
                const frame = paced && pacing.sample();
                if (frame && (message.t === 'redraw' || message.t === 'output'))
                  message = { ...message, frame };
              }
              this.send(ws, message);
            };
            let set = this.viewers.get(key);
            if (!set) this.viewers.set(key, (set = new Set()));
            set.add(ws);
            attached.add(key);
            // Device replies follow the size the PTY has. An observer claims no
            // size, so it answers only when no other viewer does.
            if (!msg.observe || !this.responders.has(key)) this.responders.set(key, ws);
            if (external) {
              this.externalViews.get(key)?.get(ws)?.dispose();
              let views = this.externalViews.get(key);
              if (!views) this.externalViews.set(key, (views = new Map()));
              this.pendingAttaches.get(key)?.delete(ws);
              let view: RuntimeTerminalView;
              try {
                view = this.deps.runtimeTerminals!.open(msg.session, msg.term, {
                  valid: () =>
                    ws.readyState === 1 &&
                    !!this.resources.get(ws)?.valid() &&
                    (!resource?.profile ||
                      !!this.deps.profileAccess?.session(resource.profile, msg.session)),
                  send,
                  pacing: paced ? pacing : undefined,
                  resume: resource.profile ? undefined : msg.resume,
                  takeHistory: () => {
                    const histories = this.histories.get(ws);
                    const history = histories?.get(key);
                    histories?.delete(key);
                    return history;
                  },
                  restoreHistory: (history) => {
                    let histories = this.histories.get(ws);
                    if (!histories) this.histories.set(ws, (histories = new Map()));
                    histories.set(key, history);
                  },
                  reconnect: () => ws.close(1012, 'runtime_terminal_changed'),
                });
              } catch (error) {
                this.dropViewer(key, ws);
                attached.delete(key);
                throw error;
              }
              views.set(ws, view);
              void admission
                .run(() => view.start(msg.cols, msg.rows))
                .catch(() => {
                  if (this.externalViews.get(key)?.get(ws) !== view) return;
                  this.dropViewer(key, ws);
                  attached.delete(key);
                  this.send(ws, { t: 'error', message: 'could not restore runtime terminal' });
                });
              break;
            }
            const oldExternal = this.externalViews.get(key);
            oldExternal?.get(ws)?.dispose();
            oldExternal?.delete(ws);
            if (oldExternal?.size === 0) this.externalViews.delete(key);
            let pendingForKey = this.pendingAttaches.get(key);
            if (!pendingForKey) this.pendingAttaches.set(key, (pendingForKey = new Map()));
            // A duplicate attach supersedes the earlier snapshot attempt but
            // inherits any live messages already held behind its boundary.
            const pending: PendingAttach = {
              messages: pendingForKey.get(ws)?.messages ?? [],
            };
            pendingForKey.set(ws, pending);
            void admission
              .run(() =>
                this.finishAttach(
                  key,
                  msg.session,
                  msg.term,
                  msg.cols,
                  msg.rows,
                  ws,
                  pending,
                  attached,
                  send,
                ),
              )
              .catch(() => {
                this.dropViewer(key, ws);
                attached.delete(key);
              });
            break;
          }
          case 'stdin': {
            const external =
              this.externalViews.get(this.key(msg.session, msg.term))?.has(ws) ||
              (this.deps.runtimeTerminals?.hasSession(msg.session) ?? false);
            if (!external) this.assertStream(msg.session);
            const responder = this.responders.get(this.key(msg.session, msg.term));
            const data =
              responder === undefined || responder === ws ? msg.data : stripDeviceReplies(msg.data);
            if (data !== '') {
              this.deps.ownerInput?.(msg.session, data, msg.term);
              const promptAt =
                msg.term === 'agent' && isTerminalSubmission(data)
                  ? new Date().toISOString()
                  : null;
              if (external) {
                this.externalCommand(admission, ws, msg.session, msg.term, async (view) => {
                  await view.input(data);
                  if (promptAt) this.deps.service.recordPrompt(msg.session, promptAt);
                });
              } else {
                const submittedAt =
                  promptAt && this.deps.ptys.has(msg.session, msg.term) ? promptAt : null;
                this.deps.ptys.write(msg.session, msg.term, data);
                if (submittedAt) this.deps.service.recordPrompt(msg.session, submittedAt);
              }
            }
            break;
          }
          case 'resize': {
            const external =
              this.externalViews.get(this.key(msg.session, msg.term))?.has(ws) ||
              (this.deps.runtimeTerminals?.hasSession(msg.session) ?? false);
            if (!external) this.assertStream(msg.session);
            // The resize that wins the PTY size also wins the responder role:
            // this viewer's grid is now the one the PTY believes in.
            const key = this.key(msg.session, msg.term);
            if (this.viewers.get(key)?.has(ws)) this.responders.set(key, ws);
            if (external)
              this.externalCommand(admission, ws, msg.session, msg.term, (view) =>
                view.resize(msg.cols, msg.rows),
              );
            else this.deps.ptys.resize(msg.session, msg.term, msg.cols, msg.rows);
            break;
          }
          case 'detach': {
            const key = this.key(msg.session, msg.term);
            this.flushOutput(key);
            this.dropViewer(key, ws);
            attached.delete(key);
            break;
          }
          case 'spawn-shell': {
            const valid = () =>
              !!resource?.valid() &&
              (!resource.profile ||
                !!this.deps.profileAccess?.session(resource.profile, msg.session));
            const pending = this.admission.run(() =>
              msg.session === HOME_STREAM
                ? Promise.resolve(this.spawnHomeShell())
                : this.deps.service.spawnShell(msg.session, valid),
            );
            void pending.then(
              (term) => this.send(ws, { t: 'shell-spawned', session: msg.session, term }),
              (error: unknown) =>
                this.send(ws, {
                  t: 'error',
                  message:
                    error instanceof ApiError
                      ? error.message
                      : 'Could not confirm shell creation; reconnect to inspect the runtime before trying again.',
                }),
            );
            break;
          }
          case 'kill-shell': {
            if (msg.term === 'agent') {
              throw ApiError.badRequest('agent_term', 'the agent PTY is killed via its session');
            }
            if (
              this.externalViews.get(this.key(msg.session, msg.term))?.has(ws) ||
              this.deps.runtimeTerminals?.hasSession(msg.session)
            ) {
              this.externalCommand(admission, ws, msg.session, msg.term, (view) => view.kill());
              break;
            }
            this.assertStream(msg.session);
            this.deps.service.expectExit(msg.session, msg.term); // asked for: no notice
            this.deps.ptys.kill(msg.session, msg.term);
            break;
          }
          case 'subscribe-status':
            this.statusSubs.add(ws);
            break;
          case 'subscribe-transcript':
            this.subscribeTranscript(ws, resource, transcripts, msg.session);
            break;
          case 'unsubscribe-transcript':
            this.endTranscript(transcripts, msg.session);
            break;
          case 'theme':
            // Last report wins, like stdin — one person's frontend in practice.
            this.deps.theme.set(msg.fg, msg.bg);
            break;
        }
      } catch (e) {
        if (msg.t === 'subscribe-transcript') {
          // The one reply to a subscription names its session, so the client
          // knows which one failed and whether to try again later (fork 57).
          const busy =
            e instanceof ApiError &&
            (e.code === 'transcript_busy' || e.code === 'transcript_subscriptions');
          this.send(ws, {
            t: 'transcript-unavailable',
            session: msg.session,
            reason: busy ? 'busy' : 'refused',
          });
          return;
        }
        const message = e instanceof ApiError ? e.message : 'internal error';
        this.send(ws, { t: 'error', message });
      }
    };

    const onClose = (_evt: unknown, ws: WSContext): void => {
      watch?.dispose();
      resource?.release();
      this.resources.delete(ws);
      for (const key of attached) this.dropViewer(key, ws);
      for (const session of [...transcripts.keys()]) this.endTranscript(transcripts, session);
      this.statusSubs.delete(ws);
    };

    return { onMessage, onClose };
  }

  /**
   * Follow one session's transcript for this connection (fork 57). Local and SSH
   * leases only: remote devices get live transcripts in one reviewed package
   * (roadmap chat-mode C33). A repeated subscription is kept as it is. Each
   * subscription gets one reply, `transcript-subscribed` here or
   * `transcript-unavailable` from the caller when this throws. Hints
   * are held for 100 ms and sent as one per session, a reset winning over
   * changes, so a burst of writes costs the browser one pull.
   */
  private subscribeTranscript(
    ws: WSContext,
    resource: AuthorityResource,
    transcripts: Map<string, TranscriptSubscription>,
    session: string,
  ): void {
    if (resource.profile)
      throw new ApiError(
        403,
        'profile_scope',
        'Live transcripts are not available to remote devices.',
      );
    const followers = this.deps.transcripts;
    if (!followers)
      throw new ApiError(
        404,
        'transcript_unsupported',
        'Live transcripts are not available on this host.',
      );
    this.deps.service.get(session); // throws 404 for unknown sessions
    if (transcripts.has(session)) {
      this.send(ws, { t: 'transcript-subscribed', session });
      return;
    }
    if (transcripts.size >= TRANSCRIPT_SUBSCRIPTION_LIMIT)
      throw ApiError.conflict(
        'transcript_subscriptions',
        'Too many live transcripts on this connection.',
      );
    const subscription: TranscriptSubscription = {
      release: () => undefined,
      timer: null,
      pending: null,
    };
    const release = followers.acquire(session, (event) => {
      if (transcripts.get(session) !== subscription) return;
      const message: WsServerMessage =
        event.type === 'reset'
          ? { t: 'transcript-reset', session, reason: event.reason }
          : { t: 'transcript-changed', session };
      // A reset means "reload the newest page", which also covers any change.
      if (subscription.pending?.t !== 'transcript-reset' || message.t === 'transcript-reset')
        subscription.pending = message;
      if (subscription.timer) return;
      subscription.timer = setTimeout(() => {
        subscription.timer = null;
        const pending = subscription.pending;
        subscription.pending = null;
        if (pending && transcripts.get(session) === subscription) this.send(ws, pending);
      }, TRANSCRIPT_HINT_MS);
      subscription.timer.unref?.();
    });
    if (!release)
      throw new ApiError(
        503,
        'transcript_busy',
        'Too many transcripts are being followed. Try again shortly.',
      );
    subscription.release = release;
    transcripts.set(session, subscription);
    this.send(ws, { t: 'transcript-subscribed', session });
  }

  private endTranscript(transcripts: Map<string, TranscriptSubscription>, session: string): void {
    const subscription = transcripts.get(session);
    if (!subscription) return;
    transcripts.delete(session);
    if (subscription.timer) clearTimeout(subscription.timer);
    subscription.timer = null;
    subscription.pending = null;
    subscription.release();
  }

  private externalCommand(
    admission: HostAdmission,
    ws: WSContext,
    stream: string,
    term: string,
    command: (view: RuntimeTerminalView) => Promise<void>,
  ): void {
    const view = this.externalViews.get(this.key(stream, term))?.get(ws);
    if (!view)
      throw ApiError.conflict(
        'terminal_not_attached',
        'Attach the runtime terminal before sending input.',
      );
    void admission
      .run(() => command(view))
      .catch(() =>
        this.send(ws, {
          t: 'error',
          message:
            'Runtime terminal command failed; reconnect before trying again. Input was not replayed.',
        }),
      );
  }

  /** Session uuids must exist; `login-<id>` and `home` streams attach like sessions (SPEC §6). */
  private assertStream(stream: string): void {
    if (stream === HOME_STREAM || /^login-[0-9]+$/.test(stream)) return;
    this.deps.service.get(stream); // throws 404 for unknown sessions
    this.deps.service.assertLegacyRuntime(stream);
  }

  /**
   * The homescreen shell (SPEC §11): a plain shell in the daemon host's home
   * directory, on the project-less `home` stream. One at a time — while a
   * shell is live, spawn requests return its term instead of adding another.
   * Term numbering skips old log files so replay never mixes dead scrollback
   * into a fresh shell.
   */
  private spawnHomeShell(): string {
    const [live] = this.deps.ptys.liveTerms(HOME_STREAM);
    if (live) return live;
    const used = new Set(this.deps.logs.listTerms(HOME_STREAM));
    let n = 1;
    while (used.has(`shell-${n}`)) n++;
    const term = `shell-${n}`;
    const shell = process.platform === 'win32' ? defaultShell() : (process.env.SHELL ?? 'bash');
    this.deps.ptys.spawn(HOME_STREAM, term, shell, [], { cwd: homedir() });
    return term;
  }

  private decode(data: unknown): unknown {
    try {
      return JSON.parse(String(data));
    } catch {
      return null;
    }
  }

  private send(ws: WSContext, msg: WsServerMessage): void {
    const resource = this.resources.get(ws);
    if (ws.readyState !== 1 || !resource?.valid()) return;
    const allowed = resource.profile ? this.deps.profileAccess?.event(resource.profile, msg) : msg;
    if (allowed) ws.send(JSON.stringify(allowed));
  }

  /**
   * Removes a viewer and, crucially, the (stream, term) entry once its last
   * viewer is gone — a lingering empty Set would keep `broadcast` JSON-encoding
   * every output chunk of a stream nobody watches, forever.
   */
  private dropViewer(key: string, ws: WSContext): void {
    const external = this.externalViews.get(key);
    external?.get(ws)?.dispose(true);
    this.dropHistory(ws, key);
    external?.delete(ws);
    if (external?.size === 0) this.externalViews.delete(key);
    const pendingForKey = this.pendingAttaches.get(key);
    pendingForKey?.delete(ws);
    if (pendingForKey?.size === 0) this.pendingAttaches.delete(key);
    const set = this.viewers.get(key);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) {
      this.viewers.delete(key);
      this.responders.delete(key);
      return;
    }
    // The answering viewer left: pass the role to the most recently attached
    // of the rest (Sets iterate in insertion order), so queries keep getting
    // exactly one answer.
    if (this.responders.get(key) === ws) {
      let last: WSContext | undefined;
      for (const viewer of set) last = viewer;
      if (last) this.responders.set(key, last);
    }
  }

  private dropHistory(ws: WSContext, key: string): void {
    const histories = this.histories.get(ws);
    histories?.get(key)?.release();
    histories?.delete(key);
  }

  private broadcast(key: string, msg: WsServerMessage): void {
    const set = this.viewers.get(key);
    if (!set) return;
    const encoded = JSON.stringify(msg);
    for (const ws of set) {
      const resource = this.resources.get(ws);
      if (!resource?.valid()) continue;
      if (resource.profile && !this.deps.profileAccess?.event(resource.profile, msg)) continue;
      const pending = this.pendingAttaches.get(key)?.get(ws);
      if (pending) pending.messages.push(msg);
      else if (ws.readyState === 1) ws.send(encoded);
    }
  }

  /**
   * Establish an exact snapshot boundary for a new viewer. Output arriving
   * while the headless terminal serialises is held for this viewer only, then
   * delivered after replay so no bytes are missed or applied twice.
   */
  private async finishAttach(
    key: string,
    stream: string,
    term: string,
    cols: number | undefined,
    rows: number | undefined,
    ws: WSContext,
    pending: PendingAttach,
    attached: Set<string>,
    send: (message: WsServerMessage) => void,
  ): Promise<void> {
    try {
      // An observer (fork 56) gets the screen as it is and never resizes the PTY.
      const observe = cols === undefined || rows === undefined;
      const snapshot = await this.deps.ptys.snapshot(stream, term, cols, rows);
      if (this.pendingAttaches.get(key)?.get(ws) !== pending) return;
      if (!this.viewers.get(key)?.has(ws) || !this.resources.get(ws)?.valid()) return;
      this.assertStream(stream);
      const size = observe
        ? wsTerminalSizeSchema.safeParse(this.deps.ptys.size(stream, term))
        : null;
      send({
        t: 'replay',
        session: stream,
        term,
        data: snapshot,
        ...(size?.success ? size.data : {}),
      });
      this.pendingAttaches.get(key)?.delete(ws);
      if (this.pendingAttaches.get(key)?.size === 0) this.pendingAttaches.delete(key);
      for (const message of pending.messages) this.send(ws, message);
      // A genuine PTY resize now asks a full-screen TUI for a fresh frame. It
      // occurs after the snapshot boundary and is therefore ordinary output.
      if (cols !== undefined && rows !== undefined) this.deps.ptys.resize(stream, term, cols, rows);
    } catch (error) {
      if (this.pendingAttaches.get(key)?.get(ws) !== pending) return;
      this.dropViewer(key, ws);
      attached.delete(key);
      console.error(`Could not attach terminal ${stream}/${term}:`, error);
      this.send(ws, { t: 'error', message: 'could not restore terminal' });
    }
  }

  private queueOutput(stream: string, term: string, data: string): void {
    const key = this.key(stream, term);
    // Do no batching or timer work for a PTY nobody is viewing.
    if (!this.viewers.has(key)) return;
    const pending = this.pendingOutput.get(key);
    if (pending) {
      pending.chunks.push(data);
      pending.chars += data.length;
      if (pending.chars >= OUTPUT_BATCH_MAX_CHARS) this.flushOutput(key);
      return;
    }
    const timer = setTimeout(() => this.flushOutput(key), OUTPUT_BATCH_MS);
    timer.unref?.();
    this.pendingOutput.set(key, { stream, term, chunks: [data], chars: data.length, timer });
    if (data.length >= OUTPUT_BATCH_MAX_CHARS) this.flushOutput(key);
  }

  private flushOutput(key: string): void {
    const pending = this.pendingOutput.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingOutput.delete(key);
    this.broadcast(key, {
      t: 'output',
      session: pending.stream,
      term: pending.term,
      data: pending.chunks.join(''),
    });
  }

  private key(stream: string, term: string): string {
    return `${stream} ${term}`;
  }
}

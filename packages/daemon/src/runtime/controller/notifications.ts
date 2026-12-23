import type { AgentNotification, NotificationContent, Session } from '@puddle/shared';
import type {
  RuntimeAttentionStore,
  PendingRuntimeAttention,
} from '../../db/stores/runtime-attention.js';
import type { RuntimeStore } from '../../db/stores/runtimes.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import {
  limitNotificationBody,
  notificationSnippet,
  notificationTitle,
} from '../../sessions/notification-content.js';
import type { LimitAlert, LimitAlerts } from '../../sessions/migration/limit-alert.js';
import type { RuntimeReconciler } from './reconcile.js';
import type { PeerAttentionHooks } from '../../peers/attention.js';
import { HostAdmission } from '../../host/lifecycle/admission.js';

/** Older conditions remain inspectable, but never become a backlog of toasts/pushes. */
export const RUNTIME_ATTENTION_MAX_AGE_MS = 5 * 60_000;

export class RuntimeNotifications {
  private closed = false;
  private paused = false;
  private readonly admission = new HostAdmission();
  private timer: NodeJS.Timeout | null = null;
  private active: Promise<void> | null = null;
  private retryMs = 0;
  private after = '';
  constructor(
    private readonly deps: {
      store: RuntimeAttentionStore;
      runtimes: RuntimeStore;
      sessions: SessionStore;
      accounts: Pick<AccountStore, 'get' | 'list'>;
      reconciler: RuntimeReconciler;
      ready(runtimeId: string): boolean;
      content(session: Session, row: PendingRuntimeAttention): Promise<NotificationContent>;
      /**
       * What a usage limit's notification does while automatic continue decides
       * it, and the held ones a switch's stop cleared that are now to be told
       * (`limit-alert.ts`). Absent: every notification goes out as it comes.
       */
      limitAlerts?: Pick<LimitAlerts, 'alert' | 'released'>;
      /**
       * Chats another chat started (peer agents X17): an idle attention that
       * only says a peer ask's turn ended is claimed and never told, and every
       * other notification names the starting chat. Absent: no peer chats.
       */
      peer?: PeerAttentionHooks;
      emit(event: AgentNotification): void;
    },
  ) {
    deps.reconciler.on('changed', this.schedule);
    this.schedule();
  }

  private schedule = (): void => {
    if (this.closed || this.paused || this.timer || this.active) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.retryMs || 25);
    this.timer.unref();
  };

  flush(): Promise<void> {
    if (this.closed || this.paused) return Promise.resolve();
    if (this.active) return this.active;
    this.active = this.admission.run(() =>
      this.drain()
        .then(
          () => {
            this.retryMs = 0;
          },
          () => {
            this.retryMs = Math.min(this.retryMs ? this.retryMs * 2 : 1000, 30_000);
          },
        )
        .finally(() => {
          this.active = null;
          if (this.closed || this.paused) return;
          try {
            if (this.deps.store.pending().length) {
              this.retryMs ||= 1000;
              this.schedule();
            }
          } catch {
            this.retryMs = Math.min(this.retryMs ? this.retryMs * 2 : 1000, 30_000);
            this.schedule();
          }
        }),
    );
    return this.active;
  }

  private current(row: PendingRuntimeAttention): Session | null {
    const age = Date.now() - Date.parse(row.attention.created_at);
    const owner = this.deps.runtimes.selectedOwner(row.sessionId);
    if (
      age < 0 ||
      age > RUNTIME_ATTENTION_MAX_AGE_MS ||
      !owner ||
      owner.runtime_id !== row.runtimeId ||
      owner.active_session_id !== row.sessionId ||
      owner.active_segment_id !== row.attention.segment_id ||
      !['running', 'exited', 'failed'].includes(owner.state) ||
      this.deps.runtimes.stopRequested(row.runtimeId)
    )
      return null;
    const session = this.deps.sessions.get(row.sessionId);
    if (session.kind === 'terminal')
      return session.status === 'running' ||
        (row.attention.reason === 'exited' && session.status === 'exited')
        ? session
        : null;
    return session.status === row.attention.reason ? session : null;
  }

  /**
   * The session a held limit alert with a reason is delivered for: its attention
   * is still fresh and the session is not archived. The owner may have changed,
   * since a failed switch resumes the session or leaves it on the target.
   */
  private held(row: PendingRuntimeAttention): Session | null {
    if (this.stale(row)) return null;
    const session = this.deps.sessions.get(row.sessionId);
    return session.status === 'archived' ? null : session;
  }

  private stale(row: PendingRuntimeAttention): boolean {
    const age = Date.now() - Date.parse(row.attention.created_at);
    return !(age >= 0 && age <= RUNTIME_ATTENTION_MAX_AGE_MS);
  }

  private async drain(): Promise<void> {
    let pending = this.deps.store.pending(this.after);
    if (!pending.length && this.after) {
      this.after = '';
      pending = this.deps.store.pending();
    }
    // Unavailable owners must not permanently occupy the first bounded page.
    this.after = pending.at(-1)?.runtimeId ?? '';
    let index = 0;
    const worker = async () => {
      while (!this.closed && !this.paused && index < pending.length) {
        const row = pending[index++]!;
        if (!this.deps.ready(row.runtimeId)) continue;
        // A held alert that became stale is dropped, never sent late.
        const alert: LimitAlert = this.stale(row)
          ? { kind: 'now' }
          : (this.deps.limitAlerts?.alert(row) ?? { kind: 'now' });
        if (alert.kind === 'hold') continue;
        if (alert.kind === 'drop') {
          this.deps.store.claim(row);
          continue;
        }
        const pick = () => (alert.kind === 'reason' ? this.held(row) : this.current(row));
        const session = pick();
        if (!session || (alert.kind === 'now' && this.quiet(session, row))) {
          this.deps.store.claim(row);
          continue;
        }
        let content: NotificationContent;
        try {
          content =
            alert.kind === 'reason'
              ? {
                  title: notificationTitle(session),
                  body: notificationSnippet(alert.body),
                  project: session.project_id,
                  session: session.id,
                }
              : await this.deps.content(session, row);
        } catch {
          content = {
            title: notificationTitle(session),
            body: session.limit_reached_at
              ? limitNotificationBody(session, this.deps.accounts)
              : row.attention.reason === 'exited'
                ? 'Agent finished running'
                : 'Waiting for your input',
            project: session.project_id,
            session: session.id,
          };
        }
        content = this.peerPreview(session, content);
        if (this.closed || this.paused) return;
        if (!this.deps.ready(row.runtimeId)) continue;
        const current = pick();
        if (!this.deps.store.claim(row) || !current) continue;
        this.deps.emit({
          t: 'agent-notification',
          id: row.attention.id,
          session: session.id,
          reason: row.attention.reason,
          content,
        });
      }
    };
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(4, pending.length) }, worker),
    );
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    this.release();
  }

  /**
   * Held limit alerts whose attention a switch's stop cleared, told once with
   * the reason when the switch was refused or failed (`limit-alert.ts`). No row
   * is left to claim, so the hold's memory is the claim, and a restart forgets it.
   * `released` forgets each alert it returns, so a pause or a close is checked
   * first: a paused pass leaves them held for the pass after the pause, and a
   * closed notifier tells nothing (K4). The loop below is synchronous.
   */
  private release(): void {
    if (this.closed || this.paused) return;
    const released = this.deps.limitAlerts?.released((runtimeId, attentionId) =>
      this.deps.store.isPending(runtimeId, attentionId),
    );
    for (const alert of released ?? []) {
      let session: Session;
      try {
        session = this.deps.sessions.get(alert.sessionId);
      } catch {
        continue;
      }
      if (session.status === 'archived') continue;
      this.deps.emit({
        t: 'agent-notification',
        id: alert.attention.id,
        session: session.id,
        reason: alert.attention.reason,
        content: this.peerPreview(session, {
          title: notificationTitle(session),
          body: notificationSnippet(alert.body),
          project: session.project_id,
          session: session.id,
        }),
      });
    }
  }

  /** Whether a peer ask's ended turn is all this attention says. A failed read notifies. */
  private quiet(session: Session, row: PendingRuntimeAttention): boolean {
    try {
      return this.deps.peer?.quiet(session, row) === true;
    } catch {
      return false;
    }
  }

  /** The content naming the chat that started this one, or as it was. */
  private peerPreview(session: Session, content: NotificationContent): NotificationContent {
    try {
      return this.deps.peer?.preview(session, content) ?? content;
    } catch {
      return content;
    }
  }

  /** Looks again soon: a decision may have released a held limit alert. */
  wake(): void {
    this.schedule();
  }

  /** Do not claim or deliver attention while maintenance checkpoints application state. */
  pause(): ReturnType<HostAdmission['pause']> {
    const hold = this.admission.pause();
    this.paused = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    let released = false;
    return {
      drain: (timeoutMs) => hold.drain(timeoutMs),
      release: () => {
        if (released) return;
        released = true;
        hold.release();
        this.paused = false;
        this.schedule();
      },
    };
  }

  close(): void {
    this.closed = true;
    this.admission.close();
    this.deps.reconciler.off('changed', this.schedule);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // Outstanding bounded preview reads cannot access the database or emit after close.
  }
}

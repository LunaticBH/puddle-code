import type { SessionStatus } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { EventStore } from '../../db/stores/events.js';
import type { RuntimeStore } from '../../db/stores/runtimes.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import { notificationTitle } from '../notification-content.js';
import type { NoticeEvent, SessionSwitchEvent, StatusEvent } from '../service.js';

/**
 * How long after its launch an exit still counts as a target that could not
 * start. Only an exit counts: a target still loading a long conversation when
 * this ends is never called failed, so a slow healthy resume is safe whatever
 * its length. Assumed about Claude Code 2.1.303 (unconfirmed on a real
 * account): a target that cannot start (signed out, a trust dialog it leaves,
 * a refused flag) ends within seconds of its launch, well inside this.
 */
export const SWITCH_WATCH_WINDOW_MS = 2 * 60_000;
/**
 * How long after the launch a native switch to another conversation means
 * that `--resume` did not keep the conversation (F18), rather than a `/clear`
 * or `/resume` the owner typed, which needs a ready agent first.
 */
export const NEW_CONVERSATION_WINDOW_MS = 60_000;

interface Watch {
  from: number;
  to: number | null;
  prompt: string | undefined;
  /** A stored model or effort: an early exit belongs to the model fallback. */
  choice: boolean;
  failed?: () => void;
  armedAt: number;
  /** Set once the launch returned, with the owner it selected (null without one). */
  runtimeId?: string | null;
  boundAt?: number;
}

export interface SwitchWatchDeps {
  sessions: Pick<SessionStore, 'get' | 'keepContinue'>;
  accounts: Pick<AccountStore, 'get'>;
  runtimes?: Pick<RuntimeStore, 'selectedOwner' | 'get' | 'stopRequested'>;
  events: Pick<EventStore, 'record'>;
  notice(event: NoticeEvent): void;
  now?: () => number;
}

/**
 * The watch on every switch's launch on the target account (SPEC §5, "A
 * switch that does not start"; continuity fixes F3 and F18). The launcher
 * counts a binding that already exited as launched, so without this a target
 * that cannot start reads as a successful switch.
 *
 * First readiness is the session's first `waiting_input`: Claude's Stop or
 * idle Notification hook, or its idle composer on screen. A target that ends
 * (`exited`, its owner record `exited` or `failed`) before that, inside
 * `SWITCH_WATCH_WINDOW_MS`, is a failed switch: one warning naming the
 * session and both accounts, the switch's continue message kept once on the
 * session for the next explicit Resume (`keepContinue`), the `switch_failed`
 * event, and the caller's `failed` (automatic continue records `failed`).
 * Nothing is launched again. Status events are coalesced, so a readiness that
 * lasted less than one reconcile pass before an exit is not seen: assumed
 * never to happen to a healthy target, since a person or a turn stands between
 * its readiness and any exit.
 *
 * A native switch to another conversation before readiness, inside
 * `NEW_CONVERSATION_WINDOW_MS`, means `--resume` did not keep the conversation
 * (F18). The native switch bookkeeping stays as the reconciler made it. The
 * watch reports a failed switch and keeps no message, since the new
 * conversation may have received it.
 *
 * Held in memory, with no timer: it looks again on a status event, on
 * `changed` (an owner's binding may finish after its exit status) and on a
 * native switch, and each watch acts at most once. It ends with the daemon.
 * A pause holds its decisions until release.
 */
export class SwitchWatch {
  private readonly watches = new Map<string, Watch>();
  private closed = false;
  private paused = 0;

  constructor(private readonly deps: SwitchWatchDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Before the target's launch: the session already names the target account. */
  arm(id: string, options: { from: number; prompt: string | undefined; failed?: () => void }) {
    if (this.closed) return;
    const row = this.deps.sessions.get(id);
    this.watches.set(id, {
      from: options.from,
      to: row.account_id,
      prompt: options.prompt?.trim() ? options.prompt : undefined,
      choice: (row.agent_model ?? null) !== null || (row.agent_effort ?? null) !== null,
      ...(options.failed ? { failed: options.failed } : {}),
      armedAt: this.now(),
    });
  }

  /** The launch returned: remember its owner and look at what already happened. */
  bind(id: string): void {
    const watch = this.watches.get(id);
    if (!watch || this.closed) return;
    watch.runtimeId = this.deps.runtimes?.selectedOwner(id)?.runtime_id ?? null;
    watch.boundAt = this.now();
    this.evaluate(id, watch);
  }

  /** The launch failed: the switch's own error handling applies. */
  disarm(id: string): void {
    this.watches.delete(id);
  }

  observe(event: StatusEvent): void {
    const watch = this.watches.get(event.session);
    if (!watch || this.closed) return;
    const status: SessionStatus = event.status;
    if (status === 'waiting_input' || status === 'interrupted' || status === 'archived') {
      this.watches.delete(event.session);
      return;
    }
    if (status === 'exited') this.evaluate(event.session, watch);
  }

  /** A runtime binding may have finished: look again at every bound watch. */
  changed(): void {
    if (this.closed) return;
    for (const [id, watch] of [...this.watches])
      if (this.watches.get(id) === watch) this.evaluate(id, watch);
  }

  /** A native conversation switch left the session (F18). */
  switched(event: Pick<SessionSwitchEvent, 'sourceSession' | 'outcome'>): void {
    const watch = this.watches.get(event.sourceSession);
    if (!watch || this.closed || this.paused || event.outcome !== 'rebound') return;
    this.watches.delete(event.sourceSession);
    if (this.now() - (watch.boundAt ?? watch.armedAt) > NEW_CONVERSATION_WINDOW_MS) return;
    const names = this.names(event.sourceSession, watch);
    if (!names) return;
    this.fail(event.sourceSession, watch, 'new_conversation', false, {
      title: `The switch to ${names.to} started a new conversation`,
      detail:
        `Claude did not keep ${names.session} when it started on ${names.to}. ` +
        'The chat continues in a new conversation file, shown as its own session. ' +
        'The earlier conversation is unchanged.',
    });
  }

  /** Holds every decision until the returned release. */
  pause(): () => void {
    this.paused++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.paused--;
      if (!this.paused) this.changed();
    };
  }

  close(): void {
    this.closed = true;
    this.watches.clear();
  }

  private evaluate(id: string, watch: Watch): void {
    if (watch.boundAt === undefined || this.paused || this.closed) return;
    if (this.now() - watch.boundAt > SWITCH_WATCH_WINDOW_MS) {
      this.watches.delete(id);
      return;
    }
    let row;
    try {
      row = this.deps.sessions.get(id);
    } catch {
      this.watches.delete(id);
      return;
    }
    if (row.status === 'waiting_input') {
      this.watches.delete(id);
      return;
    }
    if (row.status !== 'exited') return;
    const runtimes = this.deps.runtimes;
    const owner = watch.runtimeId ? runtimes?.get(watch.runtimeId) : null;
    // The status can run ahead of the owner's own record, and a native switch
    // leaves the old placement exited while its owner runs: wait for the end.
    if (owner && !['exited', 'failed'].includes(owner.state) && !this.stopped(watch)) return;
    this.watches.delete(id);
    if (
      row.account_id !== watch.to ||
      watch.choice ||
      (watch.runtimeId &&
        (!owner ||
          this.stopped(watch) ||
          (runtimes!.selectedOwner(id)?.runtime_id ?? null) !== watch.runtimeId))
    )
      return;
    const names = this.names(id, watch, row);
    if (!names) return;
    const kept = watch.prompt !== undefined;
    // Kept before anything is said, so a Resume after the notice finds it.
    if (kept) this.deps.sessions.keepContinue(id, watch.prompt!);
    this.fail(id, watch, 'exited_before_ready', kept, {
      title: `The switch to ${names.to} did not start`,
      detail:
        `${names.session} ended on ${names.to} before it was ready, so it is not running there. ` +
        `Choose Resume to try ${names.to} again` +
        (kept ? ', which sends the continue message once' : '') +
        `, or Continue on ${names.from}.`,
    });
  }

  private fail(
    id: string,
    watch: Watch,
    reason: 'exited_before_ready' | 'new_conversation',
    kept: boolean,
    notice: { title: string; detail: string },
  ): void {
    this.deps.events.record(id, 'switch_failed', {
      reason,
      from_account: watch.from,
      to_account: watch.to,
      kept_message: kept,
    });
    this.deps.notice({ level: 'warning', ...notice, session: id });
    try {
      watch.failed?.();
    } catch (error) {
      console.warn(
        `switch watch: recording the failed switch of ${id} failed (${errorName(error)})`,
      );
    }
  }

  private names(
    id: string,
    watch: Watch,
    row?: ReturnType<SwitchWatchDeps['sessions']['get']>,
  ): { session: string; from: string; to: string } | null {
    try {
      const session = row ?? this.deps.sessions.get(id);
      return {
        session: `“${notificationTitle(session)}”`,
        from: this.label(watch.from),
        to: this.label(watch.to),
      };
    } catch {
      return null;
    }
  }

  private stopped(watch: Watch): boolean {
    return !!watch.runtimeId && !!this.deps.runtimes?.stopRequested(watch.runtimeId);
  }

  private label(accountId: number | null): string {
    try {
      return accountId === null
        ? 'the other account'
        : `account ${this.deps.accounts.get(accountId).label}`;
    } catch {
      return 'the other account';
    }
  }
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

import type { SessionStatus } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { EventStore } from '../../db/stores/events.js';
import type { RuntimeStore } from '../../db/stores/runtimes.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import { notificationTitle } from '../notification-content.js';
import type { NoticeEvent, SessionSwitchEvent, StatusEvent } from '../service.js';
import type { ConversationActivity } from './activity.js';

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

/**
 * How a watched switch ended: `ready` (the target first waited for input),
 * `failed` (the watch reported it) or `none` (stopped, interrupted, archived,
 * past the window, or no watch at all).
 */
export type SwitchVerdict = 'ready' | 'failed' | 'none';

/**
 * How a switch failed, as recorded in `switch_failed`: the target ended before
 * it was ready, or `--resume` started a new conversation, where the chat runs on.
 */
export type SwitchFailure = 'exited_before_ready' | 'new_conversation';

interface Watch {
  session: string;
  from: number;
  to: number | null;
  prompt: string | undefined;
  failed?: (reason: SwitchFailure) => void;
  /** The switch's `migrated` chat marker, named by its failure (K4). */
  marker?: number;
  armedAt: number;
  /** Set once the launch returned, with the owner it selected (null without one). */
  runtimeId?: string | null;
  boundAt?: number;
  /** The model fallback is launching again on the target, in this switch. */
  relaunching?: boolean;
  /** The model fallback launched again, without the stored model and effort. */
  relaunched?: boolean;
  /** The owner the first launch selected, kept while the fallback launches again. */
  firstRuntimeId?: string | null;
  /** The owner selected when the fallback's launch failed (K4 review). */
  failedRuntimeId?: string | null;
  /** The fallback's failed launch reached the launcher's guard, so may have recorded intent. */
  mayHaveLaunched?: boolean;
  /** Cancels the second launch's one-shot window timer. */
  cancel?: () => void;
  /** That timer fired: the window is over, whatever the wall clock reads (K6). */
  expired?: boolean;
  /**
   * The session read `exited` inside the window, with the watched owner's
   * record still to end. That exit still counts when the record ends later.
   */
  exitSeen?: boolean;
  waiters: Array<(verdict: SwitchVerdict) => void>;
}

export interface SwitchWatchDeps {
  sessions: Pick<SessionStore, 'get' | 'keepContinue'>;
  accounts: Pick<AccountStore, 'get'>;
  runtimes?: Pick<RuntimeStore, 'selectedOwner' | 'get' | 'stopRequested'>;
  events: Pick<EventStore, 'record'>;
  /**
   * Runs the failure's writes in one SQLite transaction (`EventStore`). Absent
   * in unit tests with no database: the writes then run one by one.
   */
  atomic?: <T>(work: () => T) => T;
  /**
   * Whether the session's conversation gained a record at or after `since`
   * (`activity.ts`). Without it nothing is known, so no message is kept.
   */
  activitySince?: (id: string, since: number) => Promise<ConversationActivity>;
  notice(event: NoticeEvent): void;
  now?: () => number;
  /** One-shot timer, injected by tests. Returns its cancel. */
  schedule?: (run: () => void, ms: number) => () => void;
}

const defaultSchedule = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

/**
 * The watch on every switch's launch on the target account (SPEC §5, "A
 * switch that does not start"; continuity fixes F3 and F18). The launcher
 * counts a binding that already exited as launched, so without this a target
 * that cannot start reads as a successful switch.
 *
 * First readiness is the session's first `waiting_input`: Claude's Stop or
 * idle Notification hook, or its idle composer on screen. A `running` status
 * is not readiness: before the first hook it means only that the agent wrote
 * output, and a target that cannot start writes its error too. A target that
 * ends (`exited`, its owner record `exited` or `failed`) before readiness,
 * inside `SWITCH_WATCH_WINDOW_MS`, is a failed switch. The exit must be seen
 * inside the window, and its owner record may end after it. An owner lost
 * without its final state (`interrupted`) ends the watch quietly. A failed
 * switch gives one warning naming the
 * session and both accounts, the `switch_failed` event, and the caller's
 * `failed` with the reason (automatic continue records `failed`, and words
 * its held limit notification by that reason). Nothing is launched again.
 * The event, the kept message below and the caller's record commit in one
 * SQLite transaction, and the warning follows the commit. A caller record
 * that throws is logged and the rest still commits.
 *
 * The switch's continue message is kept once on the session for the next
 * explicit Resume (`keepContinue`) only when the conversation's transcript
 * shows no record written since the switch's launch: a prompt Claude
 * submitted, or a message the owner typed, is a record, and keeping either
 * would send a prompt twice. A transcript that cannot say keeps nothing. So is
 * a session launched again before that answer came. A record also means the
 * target started, so the warning's title then says the chat ended on the
 * target right after it started there, never that the switch did not start.
 * After the fallback's unconfirmed second launch it adds that the chat may be
 * starting again, since the record may be that launch's own.
 * The title says that only where nothing shows a start: no record, a
 * transcript that cannot say, or no message to ask about. Assumed about Claude Code
 * 2.1.303: it writes a submitted prompt to the transcript as it submits it,
 * and a target that cannot start writes nothing there.
 *
 * With a stored model or effort, the model fallback (`launch-options.ts`)
 * acts first on an early exit and launches once more on the target. The watch
 * follows that launch in the same switch (`relaunching`, `rebind`), and the
 * fallback's own notice waits for its `verdict`. An early exit the fallback
 * does not act on is reported here.
 *
 * A native switch to another conversation before readiness, inside
 * `NEW_CONVERSATION_WINDOW_MS`, means `--resume` did not keep the conversation
 * (F18). The native switch bookkeeping stays as the reconciler made it. The
 * watch reports a failed switch and keeps no message, since the new
 * conversation may have received it.
 *
 * Held in memory: it looks again on a status event, on `changed` (an owner's
 * binding may finish after its exit status) and on a native switch, and each
 * watch acts at most once. The only timer is one per model fallback launch,
 * which ends that watch at its window when no event does. It is cancelled at
 * every other end. Once that launch's exit was seen inside the window, the
 * timer no longer ends the watch: the verdict then waits for the owner's
 * record, which ends when its last terminal ends (on Windows a kept console
 * record holds it for at most `CONSOLE_REAP_HOLD_MS`). The switch hold's own
 * bound (`SWITCH_HOLD_MAX_MS`) still ends the switch shown. A transcript read
 * finishes on its own bounded wait. A pause holds every decision, and so every
 * write, until release: a native switch is parked with the time it happened,
 * and an exit seen during the pause is noted, a read and no write. It ends
 * with the daemon: a restart inside the window forgets the watch.
 */
export class SwitchWatch {
  private readonly watches = new Map<string, Watch>();
  /** Failed switches waiting for their transcript answer. */
  private readonly deciding = new Set<Watch>();
  /** Decisions held by a pause. */
  private readonly parked: Array<() => void> = [];
  private closed = false;
  private paused = 0;

  constructor(private readonly deps: SwitchWatchDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Before the target's launch: the session already names the target account. */
  arm(
    id: string,
    options: {
      from: number;
      prompt: string | undefined;
      failed?: (reason: SwitchFailure) => void;
      marker?: number;
    },
  ) {
    if (this.closed) return;
    const row = this.deps.sessions.get(id);
    this.end(id, 'none');
    this.watches.set(id, {
      session: id,
      from: options.from,
      to: row.account_id,
      prompt: options.prompt?.trim() ? options.prompt : undefined,
      ...(options.failed ? { failed: options.failed } : {}),
      ...(Number.isSafeInteger(options.marker) ? { marker: options.marker } : {}),
      armedAt: this.now(),
      waiters: [],
    });
  }

  /** The launch returned: remember its owner and look at what already happened. */
  bind(id: string): void {
    const watch = this.watches.get(id);
    if (!watch || this.closed || watch.relaunching) return;
    watch.runtimeId = this.deps.runtimes?.selectedOwner(id)?.runtime_id ?? null;
    watch.boundAt = this.now();
    // The fallback's launch has a caller waiting on its verdict and a switch
    // shown until then. A launch that runs and never waits for input sends no
    // further event, so one timer ends its watch at the window (K4 review).
    // It runs only during that launch's window and is cancelled at every end.
    // Its firing itself ends the window: the timer runs on the monotonic
    // clock, and a wall clock stepped back would otherwise read inside the
    // window with no second timer to follow (K6). A pause still holds the
    // decision, and its release looks again. After an exit seen inside the
    // window the firing ends nothing: the owner's record decides (`evaluate`).
    if (watch.relaunched && !watch.cancel)
      watch.cancel = (this.deps.schedule ?? defaultSchedule)(() => {
        if (this.watches.get(id) !== watch) return;
        watch.expired = true;
        this.evaluate(id, watch);
      }, SWITCH_WATCH_WINDOW_MS + 1);
    this.evaluate(id, watch);
  }

  /**
   * The model fallback launches again on the target. True when a switch is
   * watched: its first launch no longer decides, the next `rebind` does.
   */
  relaunching(id: string): boolean {
    const watch = this.watches.get(id);
    if (!watch || this.closed || watch.relaunching || watch.relaunched) return false;
    watch.relaunching = true;
    // Read before the fallback's launch can record its intent, which selects its owner.
    watch.firstRuntimeId =
      watch.runtimeId !== undefined
        ? watch.runtimeId
        : (this.deps.runtimes?.selectedOwner(id)?.runtime_id ?? null);
    delete watch.runtimeId;
    delete watch.boundAt;
    // The first launch's exit says nothing about the fallback's own launch.
    delete watch.exitSeen;
    return true;
  }

  /** The fallback's launch returned: watch its owner, in the same switch. */
  rebind(id: string): void {
    const watch = this.watches.get(id);
    if (!watch || !watch.relaunching) return;
    watch.relaunching = false;
    watch.relaunched = true;
    this.bind(id);
  }

  /**
   * The fallback's launch failed: the target did not start. True when reported
   * here. `mayHaveLaunched` is false only when the launch never reached the
   * launcher's guard, so it recorded no intent. Unknown counts as reached.
   */
  relaunchFailed(id: string, mayHaveLaunched = true): boolean {
    const watch = this.watches.get(id);
    if (!watch || !watch.relaunching || this.closed) return false;
    watch.relaunching = false;
    watch.relaunched = true;
    watch.mayHaveLaunched = mayHaveLaunched;
    // Read at once: a later launch selects another owner, and is not the fallback's.
    watch.failedRuntimeId = this.deps.runtimes?.selectedOwner(id)?.runtime_id ?? null;
    this.watches.delete(id);
    this.decide(id, watch, true);
    return true;
  }

  /** Resolves once the watched switch of `id` ends, at once without one. */
  verdict(id: string): Promise<SwitchVerdict> {
    const watch = this.watches.get(id);
    if (!watch || this.closed) return Promise.resolve('none');
    return new Promise((resolve) => watch.waiters.push(resolve));
  }

  /**
   * Whether a switch of `id` is still watched or its failure is being decided,
   * so the held limit notification waits for the verdict (`limit-alert.ts`).
   */
  watching(id: string): boolean {
    if (this.closed) return false;
    if (this.watches.has(id)) return true;
    for (const watch of this.deciding) if (watch.session === id) return true;
    return false;
  }

  /** The launch failed: the switch's own error handling applies. */
  disarm(id: string): void {
    this.end(id, 'none');
  }

  observe(event: StatusEvent): void {
    const watch = this.watches.get(event.session);
    if (!watch || this.closed) return;
    const status: SessionStatus = event.status;
    if (status === 'waiting_input') return this.end(event.session, 'ready');
    if (status === 'interrupted' || status === 'archived') return this.end(event.session, 'none');
    if (status === 'exited') this.evaluate(event.session, watch);
  }

  /** A runtime binding may have finished: look again at every bound watch. */
  changed(): void {
    if (this.closed) return;
    for (const [id, watch] of [...this.watches])
      if (this.watches.get(id) === watch) this.evaluate(id, watch);
  }

  /**
   * A native conversation switch left the session (F18). A pause holds the
   * decision, never drops it: the switch leaves the old placement exited while
   * its owner runs on, and without it the watch would take that exit for a
   * target that ended. It is decided by the time the switch happened.
   */
  switched(event: Pick<SessionSwitchEvent, 'sourceSession' | 'outcome'>): void {
    const id = event.sourceSession;
    const watch = this.watches.get(id);
    if (!watch || this.closed || event.outcome !== 'rebound') return;
    const late = this.now() - (watch.boundAt ?? watch.armedAt) > NEW_CONVERSATION_WINDOW_MS;
    if (this.paused) this.parked.push(() => this.rebound(id, watch, late));
    else this.rebound(id, watch, late);
  }

  private rebound(id: string, watch: Watch, late: boolean): void {
    // Ended, or armed again for a newer switch, while a pause held this.
    if (this.closed || this.watches.get(id) !== watch) return;
    if (late) return this.end(id, 'none');
    this.watches.delete(id);
    const names = this.names(id, watch);
    if (!names) return settle(watch, 'none');
    this.fail(id, watch, 'new_conversation', false, {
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
      if (this.paused) return;
      for (const decision of this.parked.splice(0)) decision();
      this.changed();
    };
  }

  close(): void {
    this.closed = true;
    this.parked.length = 0;
    for (const watch of [...this.watches.values(), ...this.deciding]) settle(watch, 'none');
    this.watches.clear();
    this.deciding.clear();
  }

  private end(id: string, verdict: SwitchVerdict): void {
    const watch = this.watches.get(id);
    if (!watch) return;
    this.watches.delete(id);
    settle(watch, verdict);
  }

  private evaluate(id: string, watch: Watch): void {
    if (watch.boundAt === undefined || this.closed) return;
    let row;
    try {
      row = this.deps.sessions.get(id);
    } catch {
      // A pause holds this decision too: its release looks again.
      return this.paused ? undefined : this.end(id, 'none');
    }
    const inside = !watch.expired && this.now() - watch.boundAt <= SWITCH_WATCH_WINDOW_MS;
    // An exit seen inside the window counts however late the owner's record
    // ends, on every platform: the owner retires only when its last terminal
    // ends, and a Windows owner whose console record the reap kept stays
    // running for up to `CONSOLE_REAP_HOLD_MS` after its agent ended. A pause
    // still notes the exit, a read and no write, so a release after the
    // window decides it.
    if (row.status !== 'exited') delete watch.exitSeen;
    else if (inside) watch.exitSeen = true;
    if (this.paused) return;
    if (!watch.exitSeen && !inside) return this.end(id, 'none');
    if (row.status === 'waiting_input') return this.end(id, 'ready');
    if (row.status !== 'exited') return;
    const owner = watch.runtimeId ? this.deps.runtimes?.get(watch.runtimeId) : null;
    // An owner lost without its final state proves nothing about the target.
    if (owner?.state === 'interrupted') return this.end(id, 'none');
    // The status can run ahead of the owner's own record, and a native switch
    // leaves the old placement exited while its owner runs (`switched` ends
    // the watch then): wait for the end.
    if (owner && !['exited', 'failed'].includes(owner.state) && !this.stopped(watch)) return;
    if (!this.current(id, watch, row)) return this.end(id, 'none');
    this.watches.delete(id);
    this.decide(id, watch, false);
  }

  /** The same target, its watched owner still selected, and no stop requested. */
  private current(
    id: string,
    watch: Watch,
    row: ReturnType<SwitchWatchDeps['sessions']['get']>,
  ): boolean {
    if (row.status !== 'exited' || row.account_id !== watch.to) return false;
    if (!watch.runtimeId) return true;
    return (
      !!this.deps.runtimes?.get(watch.runtimeId) &&
      !this.stopped(watch) &&
      (this.deps.runtimes.selectedOwner(id)?.runtime_id ?? null) === watch.runtimeId
    );
  }

  /** A failed switch: asks the transcript first when there is a message to keep. */
  private decide(id: string, watch: Watch, launchFailed: boolean): void {
    if (watch.prompt === undefined) return this.apply(id, watch, 'none', launchFailed);
    this.deciding.add(watch);
    const read = this.deps.activitySince?.(id, watch.armedAt) ?? Promise.resolve('unknown');
    void read
      .catch((): ConversationActivity => 'unknown')
      .then((activity) => {
        if (!this.deciding.delete(watch) || this.closed) return;
        if (this.paused) this.parked.push(() => this.apply(id, watch, activity, launchFailed));
        else this.apply(id, watch, activity, launchFailed);
      });
  }

  private apply(
    id: string,
    watch: Watch,
    activity: ConversationActivity,
    launchFailed: boolean,
  ): void {
    if (this.closed) return settle(watch, 'none');
    let row;
    try {
      row = this.deps.sessions.get(id);
    } catch {
      return settle(watch, 'none');
    }
    if (row.status === 'archived') return settle(watch, 'none');
    // Launched again (or stopped) meanwhile: the failure is recorded, but the
    // message is not kept and nothing is said over the newer launch. After the
    // fallback's launch failed, the same account with no proof that nothing
    // started is uncertain: the failure is recorded and told without keeping
    // the message or saying the session is not running (K4).
    const unchanged = launchFailed
      ? this.notLaunched(id, watch, row)
      : this.current(id, watch, row);
    const uncertain =
      launchFailed && !unchanged && row.account_id === watch.to && this.ownLaunch(id, watch);
    const names = this.names(id, watch, row);
    if (!names) return settle(watch, 'none');
    const kept = unchanged && watch.prompt !== undefined && activity === 'none';
    // A refused second launch never ran, so it did not end as well.
    const retried = !watch.relaunched
      ? ''
      : launchFailed
        ? ' It could not be started again without its stored model and effort, which are now cleared.'
        : ' It also ended when tried again without its stored model and effort, which are now cleared.';
    const unsent =
      watch.prompt !== undefined && !kept
        ? ' The continue message is not kept, since Claude may already have received it. ' +
          'Send it yourself if Claude did not answer it.'
        : '';
    // A target that wrote to the conversation since the launch did start (the
    // owner may have quit it inside Claude), so its title says it ended there.
    // Only where nothing shows that, it says the switch did not start (or, with
    // the fallback's launch unconfirmed, may not have). With that launch
    // unconfirmed, the record may be its own and it may still be running, so
    // the title says so too.
    const started = activity === 'new';
    const ended = `The chat ended on ${names.to} right after it started there`;
    const endedUncertain = `The chat on ${names.to} ended right after it started and may be starting again`;
    this.fail(
      id,
      watch,
      'exited_before_ready',
      kept,
      unchanged
        ? {
            title: started ? ended : `The switch to ${names.to} did not start`,
            detail:
              `${names.session} ended on ${names.to} right after it started, so it is not running there.` +
              retried +
              ` Choose Resume to try ${names.to} again` +
              (kept ? ', which sends the continue message once' : '') +
              `, or Continue on ${names.from}.` +
              unsent,
          }
        : uncertain
          ? {
              title: started ? endedUncertain : `The switch to ${names.to} may not have started`,
              detail:
                `${names.session} ended on ${names.to} right after it started. ` +
                'Starting it again without its stored model and effort, which are now cleared, ' +
                'was not confirmed, so it may still be starting there. Check the chat, then ' +
                `choose Resume or Continue on ${names.from} if it stopped.` +
                unsent,
            }
          : null,
    );
  }

  /**
   * Proof that the fallback's failed launch started nothing: the session is
   * still `exited` on the target, and the owner selected is still the first
   * launch's, which ended. Durable launch intent selects a new owner, so a
   * launch whose reply was lost or unconfirmed, or a Resume that launched
   * meanwhile, fails this. A launch error alone proves nothing (K4).
   */
  private notLaunched(
    id: string,
    watch: Watch,
    row: ReturnType<SwitchWatchDeps['sessions']['get']>,
  ): boolean {
    if (row.status !== 'exited' || row.account_id !== watch.to) return false;
    const runtimes = this.deps.runtimes;
    if (!runtimes) return true;
    const first = watch.firstRuntimeId ?? null;
    if ((runtimes.selectedOwner(id)?.runtime_id ?? null) !== first) return false;
    if (first === null) return true;
    const owner = runtimes.get(first);
    return !!owner && ['exited', 'failed'].includes(owner.state);
  }

  /**
   * Whether a launch that may be under way can only be the fallback's own: it
   * reached the launcher's guard, and no other launch selected an owner since
   * it failed. Otherwise the owner's own Resume started the session, and
   * nothing is said over it (K4 review).
   */
  private ownLaunch(id: string, watch: Watch): boolean {
    if (watch.mayHaveLaunched === false) return false;
    const runtimes = this.deps.runtimes;
    if (!runtimes || watch.failedRuntimeId === undefined) return true;
    return (runtimes.selectedOwner(id)?.runtime_id ?? null) === watch.failedRuntimeId;
  }

  private fail(
    id: string,
    watch: Watch,
    reason: SwitchFailure,
    kept: boolean,
    notice: { title: string; detail: string } | null,
  ): void {
    // One commit: the kept message, the event and the caller's own record
    // (automatic continue's attempt), so no reader on another connection, and
    // no daemon that stops between them, sees the failure half recorded. The
    // one exception: a caller record that throws is logged below and the event
    // and kept message still commit without it.
    const atomic = this.deps.atomic ?? (<T>(work: () => T) => work());
    atomic(() => {
      // Kept before anything is said, so a Resume after the notice finds it.
      if (kept && watch.prompt !== undefined) this.deps.sessions.keepContinue(id, watch.prompt);
      this.deps.events.record(id, 'switch_failed', {
        reason,
        from_account: watch.from,
        to_account: watch.to,
        kept_message: kept,
        // The chat then shows the switch's marker without its continue digest,
        // so a message the target wrote shows as the owner's own (K4).
        ...(watch.marker === undefined ? {} : { migrated: watch.marker }),
      });
      try {
        watch.failed?.(reason);
      } catch (error) {
        console.warn(
          `switch watch: recording the failed switch of ${id} failed (${errorName(error)})`,
        );
      }
    });
    // Said once the failure is committed.
    if (notice) this.deps.notice({ level: 'warning', ...notice, session: id });
    settle(watch, 'failed');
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

function settle(watch: Watch, verdict: SwitchVerdict): void {
  watch.cancel?.();
  for (const resolve of watch.waiters.splice(0)) resolve(verdict);
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

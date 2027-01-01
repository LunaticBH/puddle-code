import {
  continuePromptRefusal,
  continueTemplate,
  type AgentModel,
  type MigrationPreflight,
  type Session,
} from '@puddle/shared';
import type {
  AutoContinueOutcome,
  AutoContinueStore,
  PendingAutoContinue,
} from '../../db/stores/auto-continue.js';
import { PENDING_PAGE } from '../../db/stores/auto-continue.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import { ApiError } from '../../http/errors.js';
import { HostAdmission } from '../../host/lifecycle/admission.js';
import { canContinueElsewhere } from '../notification-content.js';
import type { NoticeEvent } from '../service.js';
import type {
  CancelledRedecision,
  RedecisionKey,
} from '../../db/stores/auto-continue-redecisions.js';
import {
  GUARD_INTERVAL,
  INVALID_TEMPLATE,
  REVIEW_CHANGED_MOVE,
  UNCHECKED,
  WITHDRAWN_TITLE,
  blocked,
  guardDaily,
  noTarget,
  withdrawn,
  type WithdrawnReason,
} from './auto-continue-text.js';
import type { ConversationActivityReader } from './activity.js';
import type { OwnerActivity } from './owner-activity.js';
import { Redecisions, type MoveOptions } from './redecision.js';
import type { ResetScope } from './reset-time.js';
import { preflightInterrupts } from './service.js';
import type { SwitchFailure } from './switch-watch.js';
import type {
  ContinueCandidate,
  ContinueTargetOptions,
  ContinueTargetSelection,
} from './target.js';

/**
 * The auto-continue coordinator (SPEC §5, "Auto-continue"). It reads the usage
 * limits runtime owners reported (`runtime_limits`), and when the profile turned
 * `autoContinue` on, moves a limited session to the account `selectContinueTarget`
 * picks, with the profile's continue message.
 *
 * A chat a peer started is never moved while open question 14 of the peer
 * agents plan stands at its default (D16, X28): the store's eligibility rule
 * reads `peer_links` and never lists its limits, so its caller decides.
 *
 * It never acts on a plain screen match, waits until the limited turn has ended
 * (`waiting_input` or `exited`), and never stops anything the migration
 * preflight lists: any background command, whatever its age, or a process table
 * it cannot read in time (`ps`, or the shared Windows table). The preflight runs
 * once per limit, after its turn has ended, never on the wait poll. Each limit
 * is decided once. The claim
 * is written before anything acts, so a restart never repeats a switch or a
 * notice. A refusal emits one notice and leaves the session alone.
 *
 * A session that runs without permission prompts moves only to an account
 * that would run it the same way (K12), or the continued turn would stall at
 * the first prompt with nobody there. Without one it is refused like any
 * other missing target, and the migration checks it again before it stops
 * anything (`keepPermissions`).
 *
 * The same holds for the agent's folder trust question (SPEC §5, "Folder
 * trust"): an account that would ask is no target, and the migration refuses
 * before it stops anything when the answer cannot reach the target after all
 * (`requireFolderTrust`).
 *
 * A limit refused only because no account had capacity is decided once more
 * at the earliest known reset (K13, `redecision.ts`), on the source when it
 * reset first. One host timer waits for the earliest due entry. It takes part
 * in pause and close like the pass itself, and nothing polls for it.
 */

/** A limit older than this is not acted on, as attention (`notifications.ts`). */
export const LIMIT_MAX_AGE_MS = 5 * 60_000;
/** A limit first seen while its turn was still wrapping up may wait this long. */
export const WRAP_UP_MAX_MS = 30 * 60_000;
/** How long the boot pass waits for limits a reboot left undecided (K26.1). */
export const BOOT_DECIDE_MS = 30_000;
/** The pause between the boot pass's passes while one still waits. */
const BOOT_RETRY_MS = 500;
/** At most one automatic switch per session in this window... */
export const SWITCH_INTERVAL_MS = 30 * 60_000;
/** ...and at most this many per session in a day. */
export const SWITCHES_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60_000;
const FUTURE_SKEW_MS = 60_000;
/** How often limits that are waiting for their turn to end are looked at again. */
const POLL_MS = 2_000;
/** The longest delay a host timer takes. A later due time is armed again on waking. */
const TIMER_MAX_MS = 2 ** 31 - 1;
type Decision = 'decided' | 'waiting';

/** The one host timer for the earliest due second decision, injectable for tests. */
export interface AutoContinueTimers {
  setTimeout(fire: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const HOST_TIMERS: AutoContinueTimers = {
  setTimeout: (fire, ms) => {
    const timer = setTimeout(fire, ms);
    timer.unref();
    return timer;
  },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface AutoContinueDeps {
  store: AutoContinueStore;
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get' | 'list'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  reconciler: {
    on(event: 'changed', listener: () => void): unknown;
    off(event: 'changed', listener: () => void): unknown;
  };
  /** Whether the owner's observations are settled, as for notifications. */
  ready(runtimeId: string): boolean;
  selectTarget(
    sourceAccountId: number,
    options: ContinueTargetOptions,
  ): Promise<ContinueTargetSelection>;
  preflight(sessionId: string): Promise<MigrationPreflight>;
  migrate(
    sessionId: string,
    targetAccountId: number,
    authorised: () => boolean,
    options: {
      expectedPreflight: string;
      prompt?: string;
      refuseInterruption: true;
      /** Never move a session that runs without permission prompts to one that asks (K12). */
      keepPermissions: true;
      /** Never move it to an account whose agent would ask to trust the folder (SPEC §5). */
      requireFolderTrust: true;
      /**
       * The stored model whose windows chose the target, null for none (K19
       * review). A model changed since is refused before anything stops.
       */
      expectedModel: AgentModel | null;
      /**
       * Called once, with how it failed, when the switch failed after all (the
       * switch watch, K2), before or after the migration returned. Its notice
       * is the watch's, so the coordinator raises none.
       */
      failed: (reason: SwitchFailure) => void;
      /**
       * Called once when the switch got past its own refusals, just before it
       * stops the source or starts the target: only such a switch counts
       * toward the 30 minute guard (K13).
       */
      committed: () => void;
    },
  ): Promise<unknown>;
  notice(event: NoticeEvent): void;
  /**
   * The wording of a refusal or failure for the held limit notification
   * (`limit-alert.ts`), which is delivered once with it, and the model the
   * limit was for when its text named one (K19).
   */
  explain?(
    row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>,
    detail: string,
    limitModel: string | undefined,
  ): void;
  /**
   * The model a limit was for, when the agent's text named it (K19,
   * `limit-model.ts`). Read once per decision, bounded. Absent or failing: none.
   */
  limitModel?(sessionId: string, observedAt: string): Promise<string | null>;
  now?: () => number;
  pollMs?: number;
  /**
   * Why this host's launch would refuse `prompt` as the continue message for a
   * session of `accountId`'s agent, or null (`windows-continue.ts` on Windows).
   * Absent where the launch refuses nothing more than `continuePromptRefusal`.
   */
  continueRefusal?(prompt: string, accountId: number): string | null;
  /**
   * When an account stops holding a session of `scope` at its limit, from the
   * live report (`reset-time.ts`), or null when unknown (K13). Without it, and
   * without `sourceCapacity` and `continueSession`, nothing is decided again.
   */
  resetTime?(accountId: number, scope: ResetScope, heldAt?: number): number | null;
  /**
   * The source account's capacity at the reset, by the target rule
   * (`sourceContinueCapacity`), with usage read after `freshAfter`, the reset.
   */
  sourceCapacity?(
    accountId: number,
    scope: ResetScope,
    freshAfter: number,
  ): Promise<ContinueCandidate>;
  /**
   * Continues the session on its own account with the continue message
   * (`continue-source.ts`): no switch, no account change.
   */
  continueSession?(
    sessionId: string,
    authorised: () => boolean,
    options: {
      expectedPreflight: string;
      prompt?: string;
      expectedAccount: number;
      expectedRef: string;
      expectedModel: AgentModel | null;
    },
  ): Promise<unknown>;
  /** The owner's use of a session (`owner-activity.ts`): a later use withdraws a second decision. */
  activity?: Pick<OwnerActivity, 'since'> & Partial<Pick<OwnerActivity, 'during'>>;
  /**
   * Whether the session's native conversation gained a record at or after a
   * moment (`activity.ts`), read once at a reset before the continue (K13
   * review). A turn the owner added outside Puddle, such as `claude --resume`
   * in his own terminal, withdraws the second decision. Without it, or when
   * the page cannot say, nothing is known and the decision goes on.
   */
  conversationActivity?: ConversationActivityReader;
  timers?: AutoContinueTimers;
  /**
   * Whether the runtime stopped for a signal with its evidence written during
   * the current boot (K26.18, `signalShutdownThisBoot`): the computer is
   * shutting down or restarting, and the limit it kept (K26.13) is decided
   * after the reboot. Nothing acts on it before then. Absent reads false.
   */
  signalShutdown?(runtimeId: string): boolean;
  /** The current kernel boot id: a reboot mark of this boot is not a reboot yet. */
  hostBootId?: string | null;
  /**
   * Built by the daemon before its boot pass (account switching K26.1): no
   * pass runs by itself until `start`, so the boot decisions and the boot
   * resumes come in one order. `flush` still runs a pass when asked.
   */
  deferStart?: boolean;
  /** The time zone the notice names a reset in. The host's when absent. */
  timeZone?: string;
}

export class AutoContinue {
  private closed = false;
  private paused = false;
  /** Shut down stopped every session (K26.16): no act cut off by the close goes back to pending. */
  private stoppedByShutDown = false;
  /** False until `start` when built deferred (K26.1). */
  private started: boolean;
  private readonly admission = new HostAdmission();
  private timer: NodeJS.Timeout | null = null;
  /** The one host timer for the earliest due second decision (K13). */
  private dueTimer: unknown = null;
  private readonly timers: AutoContinueTimers;
  private readonly redecisions: Redecisions;
  private active: Promise<void> | null = null;
  private waiting = false;
  /** A change arrived that the current pass may not have seen. */
  private dirty = false;
  private after = '';
  /** Limits seen while their turn was still running, within `LIMIT_MAX_AGE_MS`. */
  private readonly wrapping = new Set<string>();
  /** Limits whose reads failed, logged once each. */
  private readonly unreadable = new Set<string>();
  /** The model each limit named (K19), read once per limit however many passes it waits. */
  private readonly limitModels = new Map<string, string | null>();

  constructor(private readonly deps: AutoContinueDeps) {
    this.timers = deps.timers ?? HOST_TIMERS;
    this.redecisions = new Redecisions(deps, {
      closed: () => this.closed,
      shutDown: () => this.stoppedByShutDown,
      halted: () => this.closed || this.paused,
      notify: (session, title, detail) => this.notify(session, title, detail),
      templateRefusal: (template, accountId) => this.templateRefusal(template, accountId),
      guard: (sessionId, now) => this.guard(sessionId, now),
      move: (row, session, target, options) => this.move(row, session, target, options),
      withdrawn: (sessionId, entries, reason) => this.withdrawn(sessionId, entries, reason),
    });
    this.started = !deps.deferStart;
    deps.reconciler.on('changed', this.onChanged);
    this.schedule();
  }

  /** Lets passes run by themselves, after the daemon's boot pass (K26.1). */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.schedule();
    this.arm();
  }

  /**
   * The boot pass's step (K26.1): runs passes until no limit whose owner a
   * reboot took is still undecided (K26.10), at most for `boundMs`. A limit
   * left waiting then gets the ordinary boot resume.
   */
  async decideAtBoot(boundMs = BOOT_DECIDE_MS): Promise<void> {
    const until = Date.now() + boundMs;
    for (;;) {
      await this.flush();
      if (this.closed || this.paused || !this.deps.store.rebootUndecided(this.deps.hostBootId))
        return;
      if (Date.now() >= until) return;
      await new Promise<void>((resolve) => setTimeout(resolve, BOOT_RETRY_MS).unref());
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private readonly onChanged = (): void => {
    // A change during a pass is remembered, so the pass that ends looks again.
    this.dirty = true;
    this.schedule();
  };

  private schedule(delay = 25): void {
    if (!this.started || this.closed || this.paused || this.timer || this.active) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
    this.timer.unref();
  }

  /** Decides every eligible limit once. Resolves when the pass is over. */
  flush(): Promise<void> {
    if (this.closed || this.paused) return Promise.resolve();
    if (this.active) return this.active;
    this.waiting = false;
    this.dirty = false;
    this.active = this.admission
      .run(() => this.drain())
      .catch((error: unknown) => {
        const kind = error instanceof Error ? error.name : typeof error;
        console.warn(`auto-continue pass failed (${kind})`);
        this.waiting = true;
      })
      .finally(() => {
        this.active = null;
        if (this.dirty) this.schedule();
        else if (this.waiting) this.schedule(this.deps.pollMs ?? POLL_MS);
        this.arm();
      });
    return this.active;
  }

  /**
   * Arms the one host timer for the earliest second decision the last pass did
   * not read, at once when it fell due meanwhile. A due one that the pass left
   * waiting rides the wait poll instead, so nothing spins.
   */
  private arm(): void {
    if (this.dueTimer !== null) this.timers.clearTimeout(this.dueTimer);
    this.dueTimer = null;
    if (!this.started || this.closed || this.paused) return;
    let due: number | null;
    try {
      due = this.redecisions.nextDue();
    } catch {
      return;
    }
    if (due === null) return;
    const delay = Math.min(Math.max(due - this.now(), 0), TIMER_MAX_MS);
    this.dueTimer = this.timers.setTimeout(() => {
      this.dueTimer = null;
      // A pass under way looks again when it ends.
      this.dirty = true;
      void this.flush();
    }, delay);
  }

  private async drain(): Promise<void> {
    // Due second decisions first: their time is the reset's, not the poll's.
    if (await this.redecisions.drain()) this.waiting = true;
    if (this.closed || this.paused) return;
    let pending = this.deps.store.pending(this.after);
    if (!pending.length && this.after) {
      this.after = '';
      pending = this.deps.store.pending();
    }
    // Limits that wait for their turn must not occupy the first page forever.
    this.after = pending.at(-1)?.runtimeId ?? '';
    // A full page may have rows after it, which the next poll reads.
    if (pending.length >= PENDING_PAGE) this.waiting = true;
    for (const row of pending) {
      if (this.closed || this.paused) return;
      let decision: Decision;
      try {
        decision = this.deps.ready(row.runtimeId) ? await this.decide(row) : 'waiting';
      } catch (error) {
        decision = this.failed(row, error);
      }
      if (decision === 'waiting') this.waiting = true;
      else {
        this.wrapping.delete(key(row));
        this.unreadable.delete(key(row));
      }
    }
  }

  /**
   * A row that cannot be read (its session just went away, or its profile's
   * settings no longer parse) is looked at again until its deadline, then
   * recorded as expired like any old limit, so the poll has an end.
   */
  private failed(row: PendingAutoContinue, error: unknown): Decision {
    if (!this.unreadable.has(key(row))) {
      this.unreadable.add(key(row));
      const kind = error instanceof Error ? error.name : typeof error;
      console.warn(`auto-continue: limit of runtime ${row.runtimeId} not decided (${kind})`);
    }
    const age = this.now() - Date.parse(row.observedAt);
    const deadline = this.wrapping.has(key(row)) ? WRAP_UP_MAX_MS : LIMIT_MAX_AGE_MS;
    if (Number.isFinite(age) && age <= deadline) return 'waiting';
    try {
      return this.record(row, 'expired');
    } catch {
      return 'waiting';
    }
  }

  private async decide(row: PendingAutoContinue): Promise<Decision> {
    const session = this.deps.sessions.get(row.sessionId);
    const account = this.deps.accounts.get(row.accountId);
    const settings = this.deps.profiles.getSettings(account.profile_id);
    if (!settings.autoContinue) return this.record(row, 'disabled');

    const now = this.now();
    const observed = Date.parse(row.observedAt);
    // A reboot ended the owner's turn at the loss (K26.10): the age runs to its
    // last owner-stamped evidence of life, so a limit seen just before the
    // computer went off is decided at boot and an older one still expires.
    const age = (row.rebooted ? Date.parse(row.aliveAt ?? row.observedAt) : now) - observed;
    const running = session.status === 'starting' || session.status === 'running';
    if (running && age <= LIMIT_MAX_AGE_MS) this.wrapping.add(key(row));
    const deadline = this.wrapping.has(key(row)) ? WRAP_UP_MAX_MS : LIMIT_MAX_AGE_MS;
    // Old limits are dropped without a notice, so a restart never raises a backlog.
    if (!Number.isFinite(age) || now - observed < -FUTURE_SKEW_MS || age > deadline)
      return this.record(row, 'expired');
    // Claude may keep "wrapping up" after the limit text. Never cut that turn short.
    const ended =
      session.status === 'waiting_input' ||
      session.status === 'exited' ||
      (row.rebooted === true && session.status === 'interrupted');
    if (!ended) return 'waiting';
    // The owner stopped for a signal this boot: the computer is going down, and
    // the limit is decided after the reboot (K26.18). It waits, with its age
    // counted to now, so one that was no reboot expires as any old limit does.
    if (this.deps.signalShutdown?.(row.runtimeId))
      return now - observed > LIMIT_MAX_AGE_MS ? this.record(row, 'expired') : 'waiting';
    // Which model the limit was for, so every reason names it (K19).
    const limitModel = (await this.readLimitModel(row)) ?? undefined;
    const refuse = (outcome: AutoContinueOutcome, detail: string) =>
      this.refuse(row, session, outcome, detail, limitModel);

    const template = continueTemplate(settings.autoContinueTemplate);
    // A message the launch would refuse never stops the session (a Windows host
    // whose agent starts through cmd.exe, say). No process table is read.
    const refusal = this.templateRefusal(template, account.id);
    if (refusal !== null) return refuse('invalid_template', refusal);
    const guard = this.guard(session.id, now);
    if (guard) return refuse(guard.outcome, guard.detail);

    let preflight: MigrationPreflight;
    try {
      preflight = await this.deps.preflight(session.id);
    } catch {
      return refuse('blocked', UNCHECKED);
    }
    if (preflight.busy && preflight.reason === null) return 'waiting';
    if (preflightInterrupts(preflight)) return refuse('blocked', blocked(preflight));

    let selection: ContinueTargetSelection;
    try {
      // The session's stored flag is how its launch ran. The unattended turn
      // must not stall at a prompt on the other account (K12).
      selection = await this.deps.selectTarget(account.id, {
        skipPermissions: session.skip_permissions,
        // Nobody is there to answer the agent's folder trust question.
        folder: session.worktree_path,
        // The model the switch passes on: only its usage windows count (K19).
        ...(session.agent_model ? { model: session.agent_model } : {}),
        // A limit that names another model leaves every window counting.
        ...(limitModel ? { limitModel } : {}),
      });
    } catch {
      // Capacity unknown: refused, and never decided again at a reset.
      return refuse('no_target', noTarget('no_eligible'));
    }
    if (!selection.target) return this.refuseForCapacity(row, session, selection, limitModel);

    // The session may have moved on while the checks ran (a new turn clears its limit).
    if (this.closed || this.paused) return 'waiting';
    if (!this.deps.store.isPending(row)) return 'decided';
    const target = selection.target.account_id;
    if (!this.deps.store.claim(row, 'switching', target, new Date(this.now()))) return 'decided';
    await this.move(row, session, target, {
      fingerprint: preflight.fingerprint,
      prompt: template.trim() ? template : undefined,
      // The model selection counted, read when this decision began, not the
      // stored one at launch: the picker may change it meanwhile (K19 review).
      model: session.agent_model ?? null,
      limitModel,
      authorised: () => !this.closed,
      quiet: false,
    });
    return 'decided';
  }

  /** Why the continue message cannot be sent for this account, or null. */
  private templateRefusal(template: string, accountId: number): string | null {
    if (continuePromptRefusal(template)) return INVALID_TEMPLATE;
    const refusal = this.deps.continueRefusal?.(template, accountId) ?? null;
    return refusal === null ? null : `${refusal} Change it in Settings, Sessions.`;
  }

  /**
   * The guards on automatic switches: one that ran in the last 30 minutes (a
   * refusal before it stopped anything does not count, K13), and the daily
   * cap, which counts every attempt.
   */
  private guard(
    sessionId: string,
    now: number,
  ): { outcome: AutoContinueOutcome; detail: string } | null {
    if (this.deps.store.switchesSince(sessionId, new Date(now - SWITCH_INTERVAL_MS)) > 0)
      return { outcome: 'guard_interval', detail: GUARD_INTERVAL };
    if (this.deps.store.attemptsSince(sessionId, new Date(now - DAY_MS)) >= SWITCHES_PER_DAY)
      return { outcome: 'guard_daily', detail: guardDaily(SWITCHES_PER_DAY) };
    return null;
  }

  /**
   * No account has capacity. When a reset could change that and its time is
   * known, the refusal is stored with a second decision at that reset, and
   * its notice says when Puddle tries again (K13).
   */
  private refuseForCapacity(
    row: PendingAutoContinue,
    session: Session,
    selection: ContinueTargetSelection,
    limitModel: string | undefined,
  ): Decision {
    const detail = noTarget(selection.reason, selection.model);
    let plan: ReturnType<Redecisions['plan']>;
    try {
      plan = this.redecisions.plan(row, session, selection, limitModel);
    } catch {
      plan = null;
    }
    // A limit cleared while the checks ran needs no second decision.
    if (!plan || !this.deps.store.isPending(row))
      return this.refuse(row, session, 'no_target', detail, limitModel);
    const { claimed, held } = this.deps.store.claimHeld(row, plan.entry, new Date(this.now()));
    if (claimed) {
      const shown = held ? this.redecisions.promise(detail, plan.resetAt) : detail;
      this.deps.explain?.(row, shown, limitModel);
      this.notify(session, 'Auto-continue did not switch', shown);
    }
    return 'decided';
  }

  /** The claimed automatic switch, from the first decision or the second (K13). */
  private async move(
    row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>,
    session: Session,
    target: number,
    options: MoveOptions,
  ): Promise<void> {
    try {
      await this.deps.migrate(session.id, target, options.authorised, {
        expectedPreflight: options.fingerprint,
        ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
        refuseInterruption: true,
        keepPermissions: true,
        requireFolderTrust: true,
        expectedModel: options.model,
        // Nothing is tried again: the next limit decides afresh, under the guards.
        failed: (reason) => {
          // A new conversation runs on, so it is never called ended.
          this.deps.explain?.(
            row,
            reason === 'new_conversation'
              ? 'The chat continues on the other account in a new conversation.'
              : 'The other account ended right after it started.',
            options.limitModel,
          );
          this.deps.store.fail(row);
        },
        committed: () => this.deps.store.ran(row),
      });
      this.deps.store.settle(row, 'switched');
    } catch (error) {
      // ApiError messages are fixed text. Anything else may hold a path or output.
      const reason =
        error instanceof ApiError && error.code === 'migration_review_changed'
          ? REVIEW_CHANGED_MOVE
          : error instanceof ApiError
            ? error.message
            : 'The move failed.';
      this.deps.explain?.(row, reason, options.limitModel);
      this.deps.store.settle(row, 'failed');
      // A second decision whose owner took over, or a daemon that stops, says nothing.
      if (options.quiet && !options.authorised()) return;
      this.notify(this.currentOr(session), 'Auto-continue could not move the session', reason);
    }
  }

  /** The model the limit named, or null: a failed or absent reader names none. */
  private async readLimitModel(row: PendingAutoContinue): Promise<string | null> {
    const known = this.limitModels.get(key(row));
    if (known !== undefined) return known;
    let model: string | null;
    try {
      model = (await this.deps.limitModel?.(row.sessionId, row.observedAt)) ?? null;
    } catch {
      model = null;
    }
    this.limitModels.set(key(row), model);
    // Bounded: the oldest limits are long decided.
    while (this.limitModels.size > KEPT_MODELS)
      this.limitModels.delete(this.limitModels.keys().next().value!);
    return model;
  }

  private record(row: PendingAutoContinue, outcome: AutoContinueOutcome): Decision {
    this.deps.store.claim(row, outcome, null, new Date(this.now()));
    return 'decided';
  }

  private refuse(
    row: PendingAutoContinue,
    session: Session,
    outcome: AutoContinueOutcome,
    detail: string,
    limitModel: string | undefined,
  ): Decision {
    // The claim comes first, so a restart never repeats the notice. The held
    // limit notification learns why in the same turn, before it can be read.
    if (this.deps.store.claim(row, outcome, null, new Date(this.now()))) {
      this.deps.explain?.(row, detail, limitModel);
      this.notify(session, 'Auto-continue did not switch', detail);
    }
    return 'decided';
  }

  private notify(session: Session, title: string, detail: string): void {
    // Name the manual action only where the session menu offers it.
    const offer = canContinueElsewhere(session, this.deps.accounts)
      ? ' Choose Continue on… to move it yourself.'
      : '';
    // The reason alone, for the chat's limit banner, which offers the action itself.
    this.deps.notice({
      level: 'warning',
      title,
      detail: detail + offer,
      session: session.id,
      auto_continue_reason: detail,
    });
  }

  private currentOr(session: Session): Session {
    try {
      return this.deps.sessions.get(session.id);
    } catch {
      return session;
    }
  }

  /**
   * Second decisions withdrawn without acting (K13 review): by the owner's
   * use, the setting turned off, or a change found at the reset. Each one's
   * notice promised a retry, which the chat's limit banner keeps showing while
   * the session shows that limit. So while it does, one more notice says
   * Puddle will not continue the session, and the banner shows that instead.
   * Nothing is said once the limit no longer shows. Never throws: it runs
   * on the owner's input and from microtasks.
   */
  withdrawn(
    sessionId: string,
    entries: readonly (RedecisionKey & { shown?: boolean })[],
    reason: WithdrawnReason,
  ): void {
    if (this.closed) return;
    try {
      // `shown` was read before the cancel cleared a reboot hold's mark (K26.16).
      if (!entries.some((entry) => entry.shown ?? this.deps.store.redecisions.limitShown(entry)))
        return;
      const session = this.deps.sessions.get(sessionId);
      this.notify(session, WITHDRAWN_TITLE, withdrawn(reason));
    } catch (error) {
      // The session went away, or cannot be read: there is nothing to address.
      const kind = error instanceof Error ? error.name : typeof error;
      console.warn(`auto-continue: withdrawal notice not sent (${kind})`);
    }
  }

  /**
   * Automatic continue was turned off for a profile (`ProfileStore`): its
   * stored second decisions are cancelled, durably, and each session whose
   * banner promised a retry is told it will not happen.
   */
  turnedOff(profileId: string): void {
    const cancelled = this.deps.store.redecisions.cancelProfile(
      profileId,
      'disabled',
      new Date(this.now()),
    );
    const bySession = new Map<string, CancelledRedecision[]>();
    for (const entry of cancelled)
      bySession.set(entry.sessionId, [...(bySession.get(entry.sessionId) ?? []), entry]);
    for (const [sessionId, entries] of bySession) this.withdrawn(sessionId, entries, 'disabled');
  }

  /**
   * Shut down stopped every session (K26.16). It promises that sessions stay
   * stopped and are resumed one by one from the sidebar, so every pending
   * second decision is cancelled durably, a reboot hold's included, and each
   * session whose banner promised a retry is told it will not happen.
   */
  shutDown(): void {
    this.stoppedByShutDown = true;
    const cancelled = this.deps.store.redecisions.cancelAll('shutdown', new Date(this.now()));
    const bySession = new Map<string, CancelledRedecision[]>();
    for (const entry of cancelled)
      bySession.set(entry.sessionId, [...(bySession.get(entry.sessionId) ?? []), entry]);
    for (const [sessionId, entries] of bySession) this.withdrawn(sessionId, entries, 'shutdown');
  }

  /** Decide nothing while maintenance checkpoints application state. */
  pause(): ReturnType<HostAdmission['pause']> {
    const hold = this.admission.pause();
    this.paused = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.arm();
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
    this.deps.reconciler.off('changed', this.onChanged);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.arm();
  }
}

/** Limit models kept at once: far more than one pass decides. */
const KEPT_MODELS = 256;

const key = (row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>) =>
  `${row.runtimeId}\u0000${row.limitId}`;

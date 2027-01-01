import { continueTemplate, type MigrationPreflight, type Session } from '@puddle/shared';
import type { AutoContinueOutcome, PendingAutoContinue } from '../../db/stores/auto-continue.js';
import type {
  NewRedecision,
  Redecision,
  RedecisionKey,
} from '../../db/stores/auto-continue-redecisions.js';
import { ApiError } from '../../http/errors.js';
import type { ConversationActivity } from './activity.js';
import type { AutoContinueDeps } from './auto-continue.js';
import {
  LATE,
  REVIEW_CHANGED_CONTINUE,
  UNCHECKED,
  blocked,
  noTarget,
  type WithdrawnReason,
} from './auto-continue-text.js';
import { tryAgainText } from './reset-time.js';
import { preflightInterrupts } from './service.js';
import type { ContinueCandidate, ContinueTargetSelection } from './target.js';

/**
 * The second decision on a limit refused only for capacity (SPEC §5,
 * "Auto-continue"; continuity fix F17, K13). The first decision stores one
 * entry for the earliest known reset of the accounts that held it. When that
 * reset has passed (plus a margin, so the agent's own usage reads it too), the
 * limit is decided once more: on the source when it reset first, with the
 * normal continue message and no switch, or by the normal switch otherwise.
 *
 * Everything the first decision checks is checked again: the setting, the same
 * placement, native conversation and model, the session still stopped at that
 * limit with no use by its owner since, the continue message, the guards and
 * the preflight. The entry is consumed in the same transaction as the last of
 * those checks, before any launch or input intent, and never goes back to
 * pending once its act may have done anything, so an uncertain reply is never
 * retried and a restart never fires it twice. Only an act the closing daemon
 * cut off before it recorded a switch or launched returns it to pending, with
 * the refusal it checks, so the next boot decides once more (K26.30). A second
 * refusal for capacity stores nothing more.
 */

/** A reset further ahead than the weekly window stores nothing. */
export const REDECIDE_MAX_AHEAD_MS = 7 * 24 * 60 * 60_000;
/** The second decision waits this long past the reset. */
export const REDECIDE_MARGIN_MS = 60_000;
/**
 * A due entry whose owner's observations are not settled waits at most this
 * long, then is refused, so the wait poll has an end. It counts from the due
 * time or, when later, from the pass that first read the entry.
 */
export const REDECIDE_LATE_MS = 5 * 60_000;
/** Due entries decided in one pass. Any more wait for the next. */
const DUE_PAGE = 16;

/** Refusals a reset could change: no account had capacity, whatever else held some back. */
const CAPACITY_REASONS: readonly ContinueTargetSelection['reason'][] = [
  'no_eligible',
  'no_unattended',
  'no_trusted_capacity',
];
/** Candidates a reset frees: those refused for capacity, never for login or a question. */
const CAPACITY_OUTCOMES: readonly ContinueCandidate['outcome'][] = [
  'exhausted',
  'recently_limited',
];

type Decision = 'decided' | 'waiting';

/** What the coordinator lends the second decision. */
export interface RedecisionHost {
  /** Closed: authority is withdrawn from any act under way. */
  closed(): boolean;
  /** Shut down stopped every session: nothing held continues one at the next start (K26.16). */
  shutDown(): boolean;
  /** Closed or paused: no act starts. */
  halted(): boolean;
  notify(session: Session, title: string, detail: string): void;
  /** Why the continue message cannot be sent for this account, or null. */
  templateRefusal(template: string, accountId: number): string | null;
  /** The guard refusing an automatic switch for the session now, or null. */
  guard(sessionId: string, now: number): { outcome: AutoContinueOutcome; detail: string } | null;
  /** Says that the retry an entry's notice promised will not happen (K13 review). */
  withdrawn(
    sessionId: string,
    entries: readonly (RedecisionKey & { shown?: boolean })[],
    reason: WithdrawnReason,
  ): void;
  /** The automatic switch, already claimed, run as the first decision runs it. */
  move(
    row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>,
    session: Session,
    target: number,
    options: MoveOptions,
  ): Promise<void>;
}

/** How a claimed automatic switch runs. */
export interface MoveOptions {
  /** The reviewed preflight fingerprint. */
  fingerprint: string;
  prompt: string | undefined;
  /** The stored model whose windows chose the target (K19). */
  model: string | null;
  limitModel: string | undefined;
  authorised: () => boolean;
  /** A failure raises no notice once `authorised` is withdrawn: the owner took over. */
  quiet: boolean;
}

export class Redecisions {
  /**
   * The time the last pass read due entries at, or null before the first. The
   * timer is armed for every entry due after it, so one that fell due while
   * the pass ran is not missed: a host timer can fire a little early by the
   * wall clock, and the pass takes time.
   */
  private drainedAt: number | null = null;
  /**
   * When this coordinator first read each due entry of the last pass, by
   * `runtimeId:limitId`, at most `DUE_PAGE` of them. The late bound counts
   * from the later of this and the due time (K13 review), so a daemon back
   * long after a reset still waits the full bound for its observations to
   * settle. A gap between passes longer than the bound means the host slept
   * or maintenance paused the passes (a waiting entry is polled far more
   * often), so the count starts again.
   */
  private firstRead = new Map<string, number>();

  constructor(
    private readonly deps: AutoContinueDeps,
    private readonly host: RedecisionHost,
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Whether this host stores second decisions at all. */
  private get enabled(): boolean {
    return Boolean(this.deps.resetTime && this.deps.sourceCapacity && this.deps.continueSession);
  }

  /**
   * The entry to store with a refusal for capacity, and the reset it waits
   * for, or null when none may be stored: another kind of refusal, no exact
   * conversation, use by the owner since the limit, or no known reset within
   * `REDECIDE_MAX_AHEAD_MS`. The resets read are the source's and those of
   * the accounts refused for capacity, for the session's model (K19).
   */
  plan(
    row: PendingAutoContinue,
    session: Session,
    selection: ContinueTargetSelection,
    limitModel: string | undefined,
  ): { entry: NewRedecision; resetAt: number } | null {
    const read = this.deps.resetTime;
    if (!this.enabled || !read || !CAPACITY_REASONS.includes(selection.reason)) return null;
    const ref = session.agent_session_ref ?? null;
    if (ref === null || session.conversation_missing || row.segmentId === undefined) return null;
    if (this.deps.activity?.since(session.id, Date.parse(row.observedAt))) return null;
    const scope = { model: session.agent_model ?? null, limitModel: limitModel ?? null };
    const accounts = [
      row.accountId,
      ...selection.candidates
        .filter((candidate) => CAPACITY_OUTCOMES.includes(candidate.outcome))
        .map((candidate) => candidate.account_id),
    ];
    const now = this.now();
    // A reboot took the owner (K26.15): the source's reset is read as it held
    // the account at the owner's last evidence of life. One that passed while
    // no daemon ran makes the entry due at once, so the chat continues on the
    // source with the continue message under every check below.
    if (row.rebooted) {
      let passed: number | null;
      try {
        passed = read(row.accountId, scope, Date.parse(row.aliveAt ?? row.observedAt));
      } catch {
        passed = null;
      }
      if (passed !== null && Number.isFinite(passed) && passed <= now)
        return this.entryFor(row, session, limitModel, passed, now);
    }
    let earliest: number | null = null;
    for (const id of accounts) {
      let reset: number | null;
      try {
        reset = read(id, scope);
      } catch {
        reset = null;
      }
      if (reset === null || !Number.isFinite(reset) || reset <= now) continue;
      earliest = earliest === null ? reset : Math.min(earliest, reset);
    }
    if (earliest === null || earliest > now + REDECIDE_MAX_AHEAD_MS) return null;
    return this.entryFor(row, session, limitModel, earliest, earliest + REDECIDE_MARGIN_MS);
  }

  private entryFor(
    row: PendingAutoContinue,
    session: Session,
    limitModel: string | undefined,
    resetAt: number,
    dueAt: number,
  ): { entry: NewRedecision; resetAt: number } {
    return {
      resetAt,
      entry: {
        runtimeId: row.runtimeId,
        limitId: row.limitId,
        sessionId: session.id,
        accountId: row.accountId,
        segmentId: row.segmentId!,
        conversationId: session.conversation_id ?? null,
        agentSessionRef: session.agent_session_ref!,
        agentModel: session.agent_model ?? null,
        limitModel: limitModel ?? null,
        eventMark: this.deps.store.redecisions.eventMark(session.id),
        resetAt: new Date(resetAt).toISOString(),
        dueAt: new Date(dueAt).toISOString(),
      },
    };
  }

  /** The refusal's wording with the time Puddle tries again. */
  promise(detail: string, resetAt: number): string {
    return `${detail} ${tryAgainText(resetAt, this.now(), this.deps.timeZone)}`;
  }

  /**
   * The earliest due time the last pass did not read, for the one host timer,
   * or null. It may already have passed: the timer then fires at once. An
   * entry the pass read and left waiting rides the wait poll instead.
   */
  nextDue(): number | null {
    const due = this.deps.store.redecisions.nextDue(new Date(this.drainedAt ?? this.now()));
    return due === null ? null : Date.parse(due);
  }

  /** Decides each due entry once. True when one waits for the next pass. */
  async drain(): Promise<boolean> {
    const now = this.now();
    const slept = this.drainedAt !== null && now - this.drainedAt > REDECIDE_LATE_MS;
    this.drainedAt = now;
    const due = this.deps.store.redecisions.due(new Date(now), DUE_PAGE);
    const earlier = slept ? new Map<string, number>() : this.firstRead;
    this.firstRead = new Map(
      due.map((entry) => {
        const key = `${entry.runtimeId}:${entry.limitId}`;
        return [key, earlier.get(key) ?? now];
      }),
    );
    let waiting = due.length >= DUE_PAGE;
    for (const entry of due) {
      if (this.host.halted()) return true;
      let decision: Decision;
      try {
        decision = await this.fire(entry);
      } catch (error) {
        decision = this.unreadable(entry, error);
      }
      if (decision === 'waiting') waiting = true;
    }
    return waiting;
  }

  /**
   * An entry whose session or settings cannot be read is looked at again
   * until its late bound, then refused. Its promise is taken back when the
   * session can still be told (`withdrawn`), and otherwise nothing is said.
   */
  private unreadable(entry: Redecision, error: unknown): Decision {
    const kind = error instanceof Error ? error.name : typeof error;
    console.warn(`auto-continue: reset decision for runtime ${entry.runtimeId} failed (${kind})`);
    if (!this.late(entry)) return 'waiting';
    let settled: boolean;
    let shown: boolean;
    try {
      shown = this.deps.store.redecisions.limitShown(entry);
      settled = this.deps.store.redecisions.settle(
        entry,
        'refused',
        'unreadable',
        new Date(this.now()),
      );
    } catch {
      return 'waiting';
    }
    if (settled) this.host.withdrawn(entry.sessionId, [{ ...entry, shown }], 'unreadable');
    return 'decided';
  }

  /**
   * Whether the native conversation gained a record since the entry was
   * stored, read once per decision within the transcript reader's bounded
   * wait. A failed read says nothing.
   */
  private async conversationSince(entry: Redecision): Promise<ConversationActivity> {
    try {
      const since = Date.parse(entry.storedAt);
      return (await this.deps.conversationActivity?.(entry.sessionId, since)) ?? 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** Whether a due entry has waited out its bound, counted from when it was first read. */
  private late(entry: Redecision): boolean {
    const read = this.firstRead.get(`${entry.runtimeId}:${entry.limitId}`) ?? this.now();
    return this.now() - Math.max(Date.parse(entry.dueAt), read) > REDECIDE_LATE_MS;
  }

  private async fire(entry: Redecision): Promise<Decision> {
    const session = this.deps.sessions.get(entry.sessionId);
    const account = this.deps.accounts.get(entry.accountId);
    const settings = this.deps.profiles.getSettings(account.profile_id);
    if (!settings.autoContinue) return this.cancel(entry, 'disabled');
    // A finished huddle run's cleanup is stopping the chat (A8): wait for its exit.
    if (this.deps.store.redecisions.stopping(entry))
      return this.late(entry) ? this.refuse(entry, session, 'late', LATE) : 'waiting';
    // Its owner stopped for a signal this boot: nothing acts until the reboot (K26.18).
    if (this.deps.signalShutdown?.(entry.runtimeId))
      return this.late(entry) ? this.refuse(entry, session, 'late', LATE) : 'waiting';
    if (!this.valid(entry)) return this.cancel(entry, 'changed');
    if (!this.deps.ready(entry.runtimeId)) {
      if (this.late(entry)) return this.refuse(entry, session, 'late', LATE);
      return 'waiting';
    }
    // A turn added outside Puddle, such as `claude --resume` in the owner's own
    // terminal. What changed while it was read is checked after the preflight.
    if ((await this.conversationSince(entry)) === 'new') return this.cancel(entry, 'conversation');
    const template = continueTemplate(settings.autoContinueTemplate);
    const refusal = this.host.templateRefusal(template, account.id);
    if (refusal !== null) return this.refuse(entry, session, 'invalid_template', refusal);
    const guard = this.host.guard(session.id, this.now());
    if (guard) return this.refuse(entry, session, guard.outcome, guard.detail);

    let preflight: MigrationPreflight;
    try {
      preflight = await this.deps.preflight(session.id);
    } catch {
      return this.refuse(entry, session, 'blocked', UNCHECKED);
    }
    if (!this.valid(entry)) return this.cancel(entry, 'changed');
    // The turn ended long ago: anything running now is something to interrupt.
    if (preflightInterrupts(preflight))
      return this.refuse(entry, session, 'blocked', blocked(preflight));

    const scope = { model: entry.agentModel, limitModel: entry.limitModel };
    // Usage the readers kept from before the reset says nothing about it.
    const freshAfter = Date.parse(entry.resetAt);
    let source: ContinueCandidate | null;
    try {
      source = (await this.deps.sourceCapacity?.(entry.accountId, scope, freshAfter)) ?? null;
    } catch {
      source = null;
    }
    if (!this.valid(entry)) return this.cancel(entry, 'changed');
    if (this.host.halted()) return 'waiting';
    const prompt = template.trim() ? template : undefined;
    if (source?.outcome === 'eligible')
      return this.continueOnSource(entry, session, preflight.fingerprint, prompt);

    let selection: ContinueTargetSelection;
    try {
      selection = await this.deps.selectTarget(account.id, {
        skipPermissions: session.skip_permissions,
        folder: session.worktree_path,
        ...(entry.agentModel ? { model: entry.agentModel } : {}),
        ...(entry.limitModel ? { limitModel: entry.limitModel } : {}),
        freshAfter,
      });
    } catch {
      selection = { target: null, reason: 'no_eligible', candidates: [] };
    }
    if (!this.valid(entry)) return this.cancel(entry, 'changed');
    if (this.host.halted()) return 'waiting';
    // A second refusal for capacity stores nothing more: one re-decision per limit.
    if (!selection.target)
      return this.refuse(entry, session, 'no_target', noTarget(selection.reason, selection.model));
    return this.switchTo(
      entry,
      session,
      selection.target.account_id,
      preflight.fingerprint,
      prompt,
    );
  }

  private async continueOnSource(
    entry: Redecision,
    session: Session,
    fingerprint: string,
    prompt: string | undefined,
  ): Promise<Decision> {
    // Checked with nothing awaited before the consumption below (A8).
    if (this.deps.store.redecisions.stopping(entry)) return 'waiting';
    const consumedAt = this.now();
    // Consumed with the last check, before any launch or input intent.
    if (
      !this.deps.store.redecisions.consume(entry, 'source', new Date(consumedAt), () =>
        this.valid(entry),
      )
    )
      return this.cancel(entry, 'changed');
    const authorised = this.authority(entry, consumedAt);
    const restore = () =>
      this.deps.store.redecisions.restore(entry, 'source', new Date(consumedAt), () =>
        this.valid(entry),
      );
    try {
      await this.launchOrRelease(entry, restore, () =>
        this.deps.continueSession!(session.id, authorised, {
          expectedPreflight: fingerprint,
          ...(prompt !== undefined ? { prompt } : {}),
          expectedAccount: entry.accountId,
          expectedRef: entry.agentSessionRef!,
          expectedModel: entry.agentModel,
        }),
      );
    } catch (error) {
      // The owner took over or the daemon stops: nothing to tell.
      if (!authorised()) return 'decided';
      const reason =
        error instanceof ApiError && error.code === 'migration_review_changed'
          ? REVIEW_CHANGED_CONTINUE
          : error instanceof ApiError
            ? error.message
            : 'The session could not be continued.';
      this.host.notify(
        this.currentOr(session),
        'Auto-continue could not continue the session',
        reason,
      );
    }
    return 'decided';
  }

  private async switchTo(
    entry: Redecision,
    session: Session,
    target: number,
    fingerprint: string,
    prompt: string | undefined,
  ): Promise<Decision> {
    // Checked with nothing awaited before the consumption below (A8).
    if (this.deps.store.redecisions.stopping(entry)) return 'waiting';
    const consumedAt = this.now();
    // The refusal recorded for the limit becomes the switch's claim, in the
    // same transaction that consumes the entry, after the last check.
    if (
      !this.deps.store.redecisions.consume(
        entry,
        'switch',
        new Date(consumedAt),
        () => this.valid(entry) && this.deps.store.reclaim(entry, target, new Date(consumedAt)),
      )
    )
      return this.cancel(entry, 'changed');
    const authorised = this.authority(entry, consumedAt);
    // The claim goes back to the refusal first, which the check below reads.
    const restore = () =>
      this.deps.store.redecisions.restore(
        entry,
        'switch',
        new Date(consumedAt),
        () =>
          this.deps.store.unreclaim(entry, target, new Date(consumedAt), entry.storedAt) &&
          this.valid(entry),
      );
    await this.launchOrRelease(entry, restore, () =>
      this.host.move(entry, session, target, {
        fingerprint,
        prompt,
        model: entry.agentModel,
        limitModel: entry.limitModel ?? undefined,
        authorised,
        quiet: true,
      }),
    );
    return 'decided';
  }

  /**
   * The act of a consumed entry. When it ends with the held runtime still the
   * session's selected owner, nothing launched, and the hold's reboot mark is
   * released, so no boot resumes the chat into the limited account (K26.9,
   * K26.24). While the daemon closes the mark stays. A switch record the act
   * wrote then settles at the next boot. An act cut off before it recorded a
   * switch or launched leaves the next boot nothing to finish, so its entry
   * goes back to pending (`restore`, K26.30), still held, and is decided once
   * more under every check. After Shut down it stays consumed and the mark is
   * released even while closing, so the next start resumes nothing: sessions
   * stay stopped (K26.16, K26.32).
   */
  private async launchOrRelease<T>(
    entry: Redecision,
    restore: () => boolean,
    act: () => Promise<T>,
  ): Promise<T> {
    try {
      return await this.acting(entry.sessionId, act);
    } finally {
      try {
        if (!this.host.closed() || this.host.shutDown())
          this.deps.store.redecisions.releaseHold(entry);
        else restore();
      } catch {
        /* The session went away, or the database closed first: nothing to undo. */
      }
    }
  }

  /** The act's own events (a stop, a resume, a switch) do not withdraw its authority. */
  private acting<T>(sessionId: string, act: () => Promise<T>): Promise<T> {
    return this.deps.activity?.during ? this.deps.activity.during(sessionId, act) : act();
  }

  /** Withdrawn when the daemon stops or the owner uses the session after the consumption. */
  private authority(entry: Redecision, consumedAt: number): () => boolean {
    return () => !this.host.closed() && !this.deps.activity?.since(entry.sessionId, consumedAt);
  }

  /**
   * Whether the session is still stopped at that exact limit as the first
   * decision left it: the store's durable check, the same native conversation
   * and model, the turn ended, and no use by the owner this daemon saw since.
   */
  private valid(entry: Redecision): boolean {
    try {
      if (!this.deps.store.redecisions.held(entry)) return false;
      const session = this.deps.sessions.get(entry.sessionId);
      return (
        // An interrupted session counts only with its owner's reboot mark, which
        // the store's check requires (K26.9).
        (session.status === 'waiting_input' ||
          session.status === 'exited' ||
          session.status === 'interrupted') &&
        !session.conversation_missing &&
        (session.agent_session_ref ?? null) === entry.agentSessionRef &&
        (session.conversation_id ?? null) === entry.conversationId &&
        (session.agent_model ?? null) === entry.agentModel &&
        !this.deps.activity?.since(entry.sessionId, Date.parse(entry.storedAt))
      );
    } catch {
      return false;
    }
  }

  /**
   * The owner used the session, turned automatic continue off, or the session
   * changed. Settled first, so a restart never repeats it, then the promise
   * the first notice made is taken back while the session shows that limit.
   */
  private cancel(entry: Redecision, reason: WithdrawnReason): Decision {
    // Read first: settling clears a reboot hold's mark, which hides the limit (K26.16).
    const shown = this.deps.store.redecisions.limitShown(entry);
    if (this.deps.store.redecisions.settle(entry, 'cancelled', reason, new Date(this.now())))
      this.host.withdrawn(entry.sessionId, [{ ...entry, shown }], reason);
    return 'decided';
  }

  private refuse(entry: Redecision, session: Session, reason: string, detail: string): Decision {
    // Settled first, so a restart never repeats the notice. No time to try
    // again is named: this was the second decision.
    if (this.deps.store.redecisions.settle(entry, 'refused', reason, new Date(this.now())))
      this.host.notify(session, 'Auto-continue did not continue the session', detail);
    return 'decided';
  }

  private currentOr(session: Session): Session {
    try {
      return this.deps.sessions.get(session.id);
    } catch {
      return session;
    }
  }
}

import { randomUUID } from 'node:crypto';
import {
  hostShutdownReplySchema,
  type HostShutdownAttempt,
  type HostShutdownCommand,
  type HostShutdownOwnerReason,
  type HostShutdownReply,
  type HostShutdownReview,
  type Session,
} from '@puddle/shared';
import type { RuntimeStore } from '../../db/stores/runtimes.js';
import { ApiError } from '../../http/errors.js';
import type { RuntimeControls } from '../../runtime/controller/controls.js';
import type { HuddleRuntimeControls } from '../../runtime/huddle/controller/controls.js';
import type { RuntimeLaunchFence } from '../../runtime/lifecycle/launcher.js';
import { inspectSessionRemoval, type RuntimeRemovalOwner } from '../removal/runtimes/inspection.js';
import { inspectHuddleRemoval } from '../removal/runtimes/huddle.js';
import {
  ShutdownReviewChanged,
  shutdownStopRank,
  shutdownWorking,
  type HostShutdownReviewer,
} from './review.js';

type Authorised = () => boolean;
type Outcome = HostShutdownAttempt['owners'][number];

/** Bounds on what the daemon keeps in memory for Shut down. Nothing here is persisted. */
const LIMITS = { reviews: 16, attempts: 8 } as const;

class ShutdownRefusal extends Error {
  constructor(readonly reason: HostShutdownOwnerReason) {
    super(`Shut down refused this owner: ${reason}`);
    this.name = 'ShutdownRefusal';
  }
}

export interface HostShutdownDependencies {
  reviewer: Pick<HostShutdownReviewer, 'inspect'>;
  runtimes: Pick<RuntimeStore, 'live' | 'get' | 'stopRequested'>;
  controls: Pick<RuntimeControls, 'stop'> & { huddles?: Pick<HuddleRuntimeControls, 'stop'> };
  session(id: string): Session | null;
  /** Live agent sessions a huddle owner spawned. Its Stop may ask the host to stop them. */
  spawned(huddleRuntimeId: string): string[];
  /** Records the killed event as SessionService.kill does. */
  killed(sessionId: string): void;
  /** Null where no independent launcher exists, as in legacy fixtures. */
  fence(): RuntimeLaunchFence | null;
  notify: { stopping(attemptId: string): void; cancelled(attemptId: string): void };
  /**
   * Every reviewed session is stopped (account switching K26.16). Sessions stay
   * stopped after a shut down, so what would continue one by itself at the next
   * start (a pending second decision) is withdrawn here. Never throws.
   */
  sessionsStopped?(): void;
  /**
   * A daemon no service manager supervises (P4). `permitted` checks the installer's marker
   * and both pid records. `request` runs the daemon's ordinary graceful close, as SIGTERM
   * does, then exits. Absent where nothing may end this process, as in tests and fixtures.
   */
  exit?: { permitted(): Promise<boolean>; request(): void };
}

interface Planned {
  expected: RuntimeRemovalOwner;
  huddle: boolean;
  outcome: Outcome;
}

interface Attempt {
  id: string;
  channel: object;
  consented: ReadonlySet<string>;
  planned: Planned[];
  extra: Outcome[];
  phase: HostShutdownAttempt['phase'];
  abandoned: boolean;
  channelLost: boolean;
  servicesStopping: boolean;
  /** host-stopping-cancelled was sent. It is sent at most once. */
  cancelled: boolean;
  /** exit-daemon was accepted. It is accepted at most once and never withdrawn. */
  exitRequested: boolean;
  fence: RuntimeLaunchFence | null;
  loop: Promise<void>;
}

/**
 * The daemon half of Shut down: one attempt at a time, held only in memory.
 * Owners are stopped through the ordinary reviewed stop with its durable intent
 * and single send. After acceptance the loop's authority is the attempt itself,
 * so the requesting channel closing does not strand later owners.
 */
export class HostShutdown {
  private readonly reviews: string[] = [];
  private readonly attempts = new Map<string, Attempt>();
  private closing = false;

  constructor(private readonly deps: HostShutdownDependencies) {}

  async execute(
    command: HostShutdownCommand,
    authorised: Authorised,
    channel: object,
  ): Promise<HostShutdownReply> {
    if (this.closing) return { kind: 'error', code: 'unavailable' };
    if (!authorised()) return { kind: 'error', code: 'rejected' };
    const reply = await this.dispatch(command, authorised, channel);
    return hostShutdownReplySchema.parse(reply);
  }

  /**
   * The private control channel that carried a command has closed. The fence
   * goes with it, even after services-stopping: a daemon that is still running
   * then has no engine left to stop it or to send abandon, and a fence kept
   * here would refuse every launch until the daemon restarts. A launch in the
   * remaining gap is detached and adopted at the next start, like any daemon stop.
   */
  release(channel: object): void {
    for (const attempt of this.attempts.values()) {
      if (attempt.channel !== channel) continue;
      attempt.channelLost = true;
      this.lift(attempt);
      // A daemon that is closing is the services step succeeding: nothing to withdraw.
      if (attempt.servicesStopping && !this.closing && !attempt.exitRequested) this.cancel(attempt);
    }
  }

  /** Daemon shutdown: end every loop's authority and wait for the owner in hand. */
  async close(): Promise<void> {
    this.closing = true;
    await Promise.allSettled([...this.attempts.values()].map((attempt) => attempt.loop));
  }

  private active(): Attempt | null {
    for (const attempt of this.attempts.values())
      if (attempt.phase === 'stopping' || attempt.fence) return attempt;
    return null;
  }

  private async dispatch(
    command: HostShutdownCommand,
    authorised: Authorised,
    channel: object,
  ): Promise<HostShutdownReply> {
    switch (command.action) {
      case 'review':
        return this.review(authorised);
      case 'stop-sessions':
        return this.start(command, authorised, channel);
      case 'status': {
        const attempt = this.attempts.get(command.attempt_id);
        return attempt ? this.reply(attempt) : { kind: 'error', code: 'unavailable' };
      }
      case 'services-stopping': {
        const attempt = this.attempts.get(command.attempt_id);
        if (
          !attempt ||
          attempt.channel !== channel ||
          attempt.channelLost ||
          attempt.abandoned ||
          attempt.phase !== 'sessions_stopped' ||
          !attempt.fence
        )
          return { kind: 'error', code: 'rejected' };
        if (!attempt.servicesStopping) {
          attempt.servicesStopping = true;
          this.announce(() => this.deps.notify.stopping(attempt.id));
        }
        return this.reply(attempt);
      }
      case 'abandon': {
        const attempt = this.attempts.get(command.attempt_id);
        if (!attempt) return { kind: 'error', code: 'rejected' };
        // Once its services step began, only the engine's own channel may withdraw it.
        // Its loss already lifted the fence, so a later abandon from elsewhere is harmless.
        // An accepted exit is never withdrawn: the daemon is closing.
        if (
          attempt.exitRequested ||
          (attempt.servicesStopping && attempt.channel !== channel && !attempt.channelLost)
        )
          return { kind: 'error', code: 'rejected' };
        attempt.abandoned = true;
        this.lift(attempt);
        this.cancel(attempt);
        return this.reply(attempt);
      }
      case 'exit-daemon':
        return this.exit(command.attempt_id, channel);
    }
  }

  /**
   * P4: the engine asks a daemon no service manager supervises to exit, on the attempt's own
   * channel and only after services-stopping. The reply goes out first, then the ordinary
   * graceful close begins. The helper proves the exit by the released controller claim.
   */
  private async exit(attemptId: string, channel: object): Promise<HostShutdownReply> {
    const attempt = this.attempts.get(attemptId);
    const current = () =>
      !!attempt &&
      attempt.channel === channel &&
      !attempt.channelLost &&
      !attempt.abandoned &&
      !attempt.exitRequested &&
      attempt.servicesStopping &&
      attempt.phase === 'sessions_stopped' &&
      !!attempt.fence &&
      !this.closing;
    const exit = this.deps.exit;
    if (!attempt || !exit || !current()) return { kind: 'error', code: 'rejected' };
    let permitted = false;
    try {
      permitted = await exit.permitted();
    } catch {
      // An unreadable record is no permission.
    }
    // The checks repeat after the read: the channel may have closed meanwhile.
    if (!permitted || !current()) return { kind: 'error', code: 'rejected' };
    attempt.exitRequested = true;
    setImmediate(() => {
      try {
        exit.request();
      } catch {
        // The helper's proof reports a daemon that did not exit. Nothing is sent again.
      }
    });
    return this.reply(attempt);
  }

  private async review(authorised: Authorised): Promise<HostShutdownReply> {
    const pending = this.active();
    if (pending) return { kind: 'review', review: this.refused(pending.id) };
    let reviewed;
    try {
      reviewed = await this.deps.reviewer.inspect(authorised);
    } catch (error) {
      return { kind: 'error', code: error instanceof ShutdownReviewChanged ? 'changed' : 'failed' };
    }
    const during = this.active();
    if (during) return { kind: 'review', review: this.refused(during.id) };
    this.reviews.push(reviewed.review.review_id);
    if (this.reviews.length > LIMITS.reviews) this.reviews.shift();
    return { kind: 'review', review: reviewed.review };
  }

  private refused(attemptId: string): HostShutdownReview {
    return {
      availability: 'refused',
      refusal: 'shutdown_in_progress',
      pending_attempt_id: attemptId,
      review_id: randomUUID(),
      fingerprint: '',
      owners: [],
      daemon_work: { kernels: 0, programmes: 0, compilations: 0, terminals: 0 },
      supervisor: 'unknown',
      connector: 'unknown',
    };
  }

  private async start(
    command: Extract<HostShutdownCommand, { action: 'stop-sessions' }>,
    authorised: Authorised,
    channel: object,
  ): Promise<HostShutdownReply> {
    if (this.active()) return { kind: 'error', code: 'busy' };
    if (this.attempts.has(command.attempt_id)) return { kind: 'error', code: 'rejected' };
    if (!this.reviews.includes(command.review_id)) return { kind: 'error', code: 'changed' };
    let reviewed;
    try {
      reviewed = await this.deps.reviewer.inspect(authorised);
    } catch (error) {
      return { kind: 'error', code: error instanceof ShutdownReviewChanged ? 'changed' : 'failed' };
    }
    if (reviewed.review.fingerprint !== command.fingerprint)
      return { kind: 'error', code: 'changed' };
    // Everything after this point is synchronous until the attempt exists.
    if (this.closing) return { kind: 'error', code: 'unavailable' };
    if (!authorised()) return { kind: 'error', code: 'rejected' };
    if (this.active()) return { kind: 'error', code: 'busy' };
    if (this.attempts.has(command.attempt_id)) return { kind: 'error', code: 'rejected' };
    const kinds = new Map(reviewed.review.owners.map((owner) => [owner.session_id, owner.kind]));
    const planned = reviewed.owners
      .map(({ row, expected }) => ({
        expected,
        huddle: row.role === 'huddle',
        rank: shutdownStopRank(kinds.get(expected.session) ?? 'terminal'),
      }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ expected, huddle }) => ({
        expected,
        huddle,
        outcome: { session_id: expected.session, outcome: 'planned', reason: null } as Outcome,
      }));
    const attempt: Attempt = {
      id: command.attempt_id,
      channel,
      consented: new Set(command.consented),
      planned,
      extra: [],
      phase: 'stopping',
      abandoned: false,
      channelLost: false,
      servicesStopping: false,
      cancelled: false,
      exitRequested: false,
      fence: null,
      loop: Promise.resolve(),
    };
    this.remember(attempt);
    attempt.loop = this.run(attempt).catch(() => {
      // Every owner's failure is recorded on its outcome; an unexpected error ends the attempt.
      attempt.phase = 'incomplete';
      this.lift(attempt);
    });
    return this.reply(attempt);
  }

  private remember(attempt: Attempt): void {
    this.attempts.set(attempt.id, attempt);
    for (const [id, earlier] of this.attempts) {
      if (this.attempts.size <= LIMITS.attempts) break;
      if (earlier !== attempt && earlier.phase !== 'stopping' && !earlier.fence)
        this.attempts.delete(id);
    }
  }

  private async run(attempt: Attempt): Promise<void> {
    const authorised = () => !attempt.abandoned && !this.closing;
    for (const owner of attempt.planned) {
      if (!authorised()) break;
      const { expected } = owner;
      if ('reason' in expected.stop) {
        this.settle(owner, 'not_stopped', expected.stop.reason);
        continue;
      }
      const row = this.deps.runtimes.get(expected.id);
      if (!row || !['prepared', 'running'].includes(row.state)) {
        // Gone already. A clean exit after a stop request, for example through a
        // huddle's stop-owned cleanup, is stopped. An exit nobody asked for is a change
        // the person should see, never credited to Shut down.
        if (row?.state === 'exited' && this.deps.runtimes.stopRequested(row.runtime_id))
          this.settle(owner, 'stopped');
        else this.settle(owner, 'not_stopped', row?.state === 'exited' ? 'changed' : 'unavailable');
        continue;
      }
      if (row.active_session_id !== expected.session) {
        this.settle(owner, 'not_stopped', 'changed');
        continue;
      }
      owner.outcome = { ...owner.outcome, outcome: 'started' };
      try {
        if (owner.huddle) {
          if (!this.deps.controls.huddles)
            throw ApiError.conflict('huddle_unavailable', 'Huddle control is unavailable');
          await this.deps.controls.huddles.stop(expected.session, authorised, (state) => {
            const current = this.deps.runtimes.get(expected.id);
            if (!current) throw new ShutdownRefusal('changed');
            const observed = inspectHuddleRemoval(
              current,
              state,
              this.deps.runtimes.stopRequested(current.runtime_id),
            );
            if (JSON.stringify(observed) !== JSON.stringify(expected))
              throw new ShutdownRefusal('changed');
            // Stopping a huddle may stop the agents it spawned through its cleanup, which
            // checks no consent. A spawned agent working without consent keeps it running.
            for (const spawned of this.deps.spawned(current.runtime_id)) {
              const session = this.deps.session(spawned);
              if (!session) throw new ShutdownRefusal('unavailable');
              if (shutdownWorking(session) && !attempt.consented.has(spawned))
                throw new ShutdownRefusal('unconsented_work');
            }
          });
        } else {
          await this.deps.controls.stop(expected.session, authorised, (state) => {
            const current = this.deps.runtimes.get(expected.id);
            if (!current) throw new ShutdownRefusal('changed');
            const observed = inspectSessionRemoval(
              current,
              state,
              this.deps.runtimes.stopRequested(current.runtime_id),
            );
            if (JSON.stringify(observed) !== JSON.stringify(expected))
              throw new ShutdownRefusal('changed');
            // The runtime fingerprint does not cover turn status, so consent is checked here,
            // inside the stop's queue and immediately before its one send.
            const session = this.deps.session(expected.session);
            if (!session) throw new ShutdownRefusal('unavailable');
            if (shutdownWorking(session) && !attempt.consented.has(expected.session))
              throw new ShutdownRefusal('unconsented_work');
          });
          this.deps.killed(expected.session);
        }
        this.settle(owner, 'stopped');
      } catch (error) {
        this.settle(owner, 'not_stopped', this.reason(error, expected.id, owner.huddle));
      }
    }
    await this.finish(attempt);
  }

  private reason(error: unknown, runtimeId: string, huddle: boolean): HostShutdownOwnerReason {
    if (error instanceof ShutdownRefusal) return error.reason;
    if (error instanceof ApiError && error.code === 'huddle_stop_unconfirmed')
      return 'huddle_cleanup';
    if (error instanceof ApiError && error.code === 'runtime_stop_unconfirmed')
      return 'stop_unconfirmed';
    let requested = false;
    try {
      requested = this.deps.runtimes.stopRequested(runtimeId);
    } catch {
      // Unknown intent is reported as unavailable.
    }
    if (!requested) return 'unavailable';
    return huddle ? 'huddle_cleanup' : 'stop_unconfirmed';
  }

  private settle(
    owner: Planned,
    outcome: 'stopped' | 'not_stopped',
    reason?: HostShutdownOwnerReason,
  ) {
    owner.outcome = { session_id: owner.outcome.session_id, outcome, reason: reason ?? null };
  }

  private async finish(attempt: Attempt): Promise<void> {
    if (attempt.planned.some((owner) => owner.outcome.outcome !== 'stopped')) {
      attempt.phase = 'incomplete';
      return;
    }
    // Only an engine that can still send services-stopping needs the fence.
    const fence =
      attempt.channelLost || attempt.abandoned || this.closing ? null : this.deps.fence();
    attempt.fence = fence;
    // Launches admitted before the fence rose settle before the final inventory.
    if (fence) await fence.drain();
    const reviewed = new Set(attempt.planned.map((owner) => owner.expected.id));
    const remaining = this.deps.runtimes.live().filter((row) => !reviewed.has(row.runtime_id));
    if (remaining.length) {
      attempt.extra = remaining.map((row) => ({
        session_id: row.active_session_id,
        outcome: 'not_stopped',
        reason: 'launched_during_shutdown',
      }));
      attempt.phase = 'incomplete';
      this.lift(attempt);
      return;
    }
    attempt.phase = 'sessions_stopped';
    try {
      this.deps.sessionsStopped?.();
    } catch {
      // What it withdraws is checked again where it would act.
    }
    // The channel may have closed, or abandon arrived, during the drain. Both lift
    // the fence as they happen. This repeats it for a daemon that began closing.
    if (this.closing) this.lift(attempt);
  }

  private cancel(attempt: Attempt): void {
    if (attempt.cancelled) return;
    attempt.cancelled = true;
    this.announce(() => this.deps.notify.cancelled(attempt.id));
  }

  private lift(attempt: Attempt): void {
    const fence = attempt.fence;
    attempt.fence = null;
    fence?.lift();
  }

  private announce(send: () => void): void {
    try {
      send();
    } catch {
      // A lost viewer never changes the attempt.
    }
  }

  private reply(attempt: Attempt): HostShutdownReply {
    return {
      kind: 'attempt',
      attempt: {
        attempt_id: attempt.id,
        phase: attempt.phase,
        owners: [...attempt.planned.map((owner) => owner.outcome), ...attempt.extra],
      },
    };
  }
}

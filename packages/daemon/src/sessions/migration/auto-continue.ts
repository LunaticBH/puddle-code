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
import { preflightInterrupts } from './service.js';
import type { ContinueTargetOptions, ContinueTargetSelection } from './target.js';

/**
 * The auto-continue coordinator (SPEC §5, "Auto-continue"). It reads the usage
 * limits runtime owners reported (`runtime_limits`), and when the profile turned
 * `autoContinue` on, moves a limited session to the account `selectContinueTarget`
 * picks, with the profile's continue message.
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
 */

/** A limit older than this is not acted on, as attention (`notifications.ts`). */
export const LIMIT_MAX_AGE_MS = 5 * 60_000;
/** A limit first seen while its turn was still wrapping up may wait this long. */
export const WRAP_UP_MAX_MS = 30 * 60_000;
/** At most one automatic switch per session in this window... */
export const SWITCH_INTERVAL_MS = 30 * 60_000;
/** ...and at most this many per session in a day. */
export const SWITCHES_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60_000;
const FUTURE_SKEW_MS = 60_000;
/** How often limits that are waiting for their turn to end are looked at again. */
const POLL_MS = 2_000;
type Decision = 'decided' | 'waiting';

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
       * Called once when the target could not start after all (the switch
       * watch, K2), before or after the migration returned. Its notice is the
       * watch's, so the coordinator raises none.
       */
      failed: () => void;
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
}

export class AutoContinue {
  private closed = false;
  private paused = false;
  private readonly admission = new HostAdmission();
  private timer: NodeJS.Timeout | null = null;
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
    deps.reconciler.on('changed', this.onChanged);
    this.schedule();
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
    if (this.closed || this.paused || this.timer || this.active) return;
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
      });
    return this.active;
  }

  private async drain(): Promise<void> {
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
    const age = now - Date.parse(row.observedAt);
    const running = session.status === 'starting' || session.status === 'running';
    if (running && age <= LIMIT_MAX_AGE_MS) this.wrapping.add(key(row));
    const deadline = this.wrapping.has(key(row)) ? WRAP_UP_MAX_MS : LIMIT_MAX_AGE_MS;
    // Old limits are dropped without a notice, so a restart never raises a backlog.
    if (!Number.isFinite(age) || age < -FUTURE_SKEW_MS || age > deadline)
      return this.record(row, 'expired');
    // Claude may keep "wrapping up" after the limit text. Never cut that turn short.
    if (session.status !== 'waiting_input' && session.status !== 'exited') return 'waiting';
    // Which model the limit was for, so every reason names it (K19).
    const limitModel = (await this.readLimitModel(row)) ?? undefined;
    const refuse = (outcome: AutoContinueOutcome, detail: string) =>
      this.refuse(row, session, outcome, detail, limitModel);

    const template = continueTemplate(settings.autoContinueTemplate);
    if (continuePromptRefusal(template))
      return refuse(
        'invalid_template',
        'The continue message starts with "-", which the agent could read as an option. Change it in Settings, Sessions.',
      );
    // A message the launch would refuse never stops the session (a Windows host
    // whose agent starts through cmd.exe, say). No process table is read.
    const refusal = this.deps.continueRefusal?.(template, account.id) ?? null;
    if (refusal !== null)
      return refuse('invalid_template', `${refusal} Change it in Settings, Sessions.`);
    if (this.deps.store.attemptsSince(session.id, new Date(now - SWITCH_INTERVAL_MS)) > 0)
      return refuse(
        'guard_interval',
        'This session already moved to another account in the last 30 minutes.',
      );
    if (this.deps.store.attemptsSince(session.id, new Date(now - DAY_MS)) >= SWITCHES_PER_DAY)
      return refuse('guard_daily', `This session already moved ${SWITCHES_PER_DAY} times today.`);

    let preflight: MigrationPreflight;
    try {
      preflight = await this.deps.preflight(session.id);
    } catch {
      return refuse(
        'blocked',
        'Puddle could not check for background processes, so it did not switch.',
      );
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
      selection = { target: null, reason: 'no_eligible', candidates: [] };
    }
    if (!selection.target) return refuse('no_target', noTarget(selection.reason, selection.model));

    // The session may have moved on while the checks ran (a new turn clears its limit).
    if (this.closed || this.paused) return 'waiting';
    if (!this.deps.store.isPending(row)) return 'decided';
    const target = selection.target.account_id;
    if (!this.deps.store.claim(row, 'switching', target, new Date(this.now()))) return 'decided';
    const prompt = template.trim() ? template : undefined;
    try {
      await this.deps.migrate(session.id, target, () => !this.closed, {
        expectedPreflight: preflight.fingerprint,
        ...(prompt !== undefined ? { prompt } : {}),
        refuseInterruption: true,
        keepPermissions: true,
        requireFolderTrust: true,
        // The model selection counted, read when this decision began, not the
        // stored one at launch: the picker may change it meanwhile (K19 review).
        expectedModel: session.agent_model ?? null,
        // Nothing is tried again: the next limit decides afresh, under the guards.
        failed: () => {
          this.deps.explain?.(row, 'The other account ended right after it started.', limitModel);
          this.deps.store.fail(row);
        },
      });
      this.deps.store.settle(row, 'switched');
    } catch (error) {
      // ApiError messages are fixed text. Anything else may hold a path or output.
      const reason =
        error instanceof ApiError && error.code === 'migration_review_changed'
          ? 'Something started running before the switch, so nothing was stopped.'
          : error instanceof ApiError
            ? error.message
            : 'The move failed.';
      this.deps.explain?.(row, reason, limitModel);
      this.deps.store.settle(row, 'failed');
      this.notify(this.currentOr(session), 'Auto-continue could not move the session', reason);
    }
    return 'decided';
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

  /** Decide nothing while maintenance checkpoints application state. */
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
    this.deps.reconciler.off('changed', this.onChanged);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Limit models kept at once: far more than one pass decides. */
const KEPT_MODELS = 256;

const key = (row: Pick<PendingAutoContinue, 'runtimeId' | 'limitId'>) =>
  `${row.runtimeId}\u0000${row.limitId}`;

function blocked(preflight: MigrationPreflight): string {
  // This daemon never answers it since Windows got its table. The enum keeps it for older hosts.
  if (preflight.reason === 'unsupported_platform')
    return 'Puddle cannot list background processes on this platform, so it does not switch by itself.';
  if (preflight.reason !== null)
    return 'Puddle could not check for background processes, so it did not switch.';
  if (preflight.busy) return 'A turn is still in progress.';
  const count =
    (preflight.processes ?? []).filter((entry) => entry.kind === 'process').length +
    preflight.omitted;
  return `${count} background ${count === 1 ? 'command is' : 'commands are'} still running. Switching would end ${count === 1 ? 'it' : 'them'}.`;
}

/** `model` names the family whose windows counted (K19), absent when every window did. */
function noTarget(reason: ContinueTargetSelection['reason'], model?: string): string {
  const capacity = model ? `capacity left for ${model}` : 'capacity left';
  switch (reason) {
    case 'not_installed':
      return 'The agent is not installed on this host.';
    case 'no_candidates':
      return 'The profile has no other account of this agent.';
    case 'no_unattended':
      return `This session runs without permission prompts, and no other account that does is signed in with ${capacity}.`;
    case 'no_trusted':
      return 'Every other account would ask whether to trust this folder, and nobody is there to answer.';
    case 'no_trusted_capacity':
      return `No other account is signed in with ${capacity} and already trusts this folder, and nobody is there to answer its question.`;
    default:
      return `No other account is signed in with ${capacity}.`;
  }
}

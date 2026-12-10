import type { AgentEffort, AgentModel, SessionStatus } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { EventStore } from '../../db/stores/events.js';
import type { RuntimeStore } from '../../db/stores/runtimes.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import type { NoticeEvent, StatusEvent } from '../service.js';

/**
 * How long after its launch an exit still counts as the other account refusing
 * the model or effort. What Claude does with a model the plan lacks (exit, or a
 * failed first turn) is unconfirmed, fact R30. A refused launch is expected to
 * end within seconds, and a later exit is an ordinary one.
 */
export const FALLBACK_WINDOW_MS = 2 * 60_000;

/** `resume`'s answer when the switch watch already told the owner (`SwitchWatch`). */
export const FALLBACK_REPORTED = 'reported';

interface Watch {
  accountId: number | null;
  model: AgentModel | null;
  effort: AgentEffort | null;
  /** The migrated launch carried a continue message. It is never sent again. */
  prompted: boolean;
  /** Set once the launch returned, with the owner it selected (null without one). */
  runtimeId?: string | null;
  boundAt?: number;
}

export interface LaunchOptionsFallbackDeps {
  sessions: Pick<SessionStore, 'get' | 'setLaunchOptions'>;
  accounts: Pick<AccountStore, 'get'>;
  runtimes?: Pick<RuntimeStore, 'selectedOwner' | 'get' | 'stopRequested'>;
  events: Pick<EventStore, 'record'>;
  /**
   * The ordinary resume on the session's current account, with no launch
   * prompt. It resolves to `FALLBACK_REPORTED` when the switch watch reported
   * how the launch ended, so no notice is raised here.
   */
  resume(id: string): Promise<unknown>;
  notice(event: NoticeEvent): void;
  now?: () => number;
}

/**
 * The model fallback of a migration (SPEC §5, "Model and effort"; roadmap
 * chat-mode 3.12). A migrate or auto-continue resume passes the session's
 * stored model and effort to the other account, whose plan may refuse them.
 * When that launch ends before its first `waiting_input`, within
 * `FALLBACK_WINDOW_MS`, the session clears its stored choice, records
 * `launch_options_reset` and resumes once more on the same account without
 * them. That second launch belongs to the same migration and is not another
 * switch: it never goes through the auto-continue claims that count switches.
 *
 * In a switch, the switch watch follows the second launch too, and this notice
 * waits for its verdict: when that launch also ends at once, the watch's
 * failed-switch notice is the only one (`FALLBACK_REPORTED`).
 *
 * It never sends the continue message again. Status events are coalesced and a
 * `running` status means only that the agent wrote output, so nothing here can
 * tell whether the first launch delivered it. The notice asks for a message.
 *
 * Nothing proves that the other account refused the choice: an exit the user
 * caused in the terminal in that window looks the same until R30 is known, so
 * the notice says only that the session ended right after it started.
 *
 * Held in memory only: a daemon restart in between forgets the watch, and the
 * session then stays as it is. Nothing here polls. It looks again on a status
 * event and on `changed`, which the service calls when the reconciler reports
 * a change, because an independent owner's binding finishes after the exit
 * status was published and that finish publishes no second status. An
 * explicit stop, another account, a changed choice, `waiting_input`,
 * `interrupted` and `archived` all end the watch without acting, and each
 * watch acts at most once.
 */
export class LaunchOptionsFallback {
  private readonly watches = new Map<string, Watch>();
  private closed = false;

  constructor(private readonly deps: LaunchOptionsFallbackDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Before the resume: the session already names the target account. */
  arm(id: string, prompt: string | undefined): void {
    if (this.closed) return;
    const row = this.deps.sessions.get(id);
    const model = row.agent_model ?? null;
    const effort = row.agent_effort ?? null;
    if (model === null && effort === null) return;
    this.watches.set(id, {
      accountId: row.account_id,
      model,
      effort,
      prompted: !!prompt?.trim(),
    });
  }

  /** The resume returned: remember its owner and look at what already happened. */
  bind(id: string): void {
    const watch = this.watches.get(id);
    if (!watch || this.closed) return;
    watch.runtimeId = this.deps.runtimes?.selectedOwner(id)?.runtime_id ?? null;
    watch.boundAt = this.now();
    this.evaluate(id, watch);
  }

  /**
   * Whether an early exit of the session's bound launch may still make this
   * launch again: the watch is bound and inside its window (`switch-hold.ts`).
   */
  armed(id: string): boolean {
    const watch = this.watches.get(id);
    return (
      !this.closed &&
      watch?.boundAt !== undefined &&
      this.now() - watch.boundAt <= FALLBACK_WINDOW_MS
    );
  }

  /** The resume failed: the migration's own error handling applies. */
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
    if (status === 'exited' && watch.boundAt !== undefined) this.evaluate(event.session, watch);
  }

  /** A runtime binding may have finished: look again at every bound watch. */
  changed(): void {
    if (this.closed) return;
    for (const [id, watch] of [...this.watches]) {
      if (watch.boundAt !== undefined && this.watches.get(id) === watch) this.evaluate(id, watch);
    }
  }

  close(): void {
    this.closed = true;
    this.watches.clear();
  }

  private evaluate(id: string, watch: Watch): void {
    if (this.now() - watch.boundAt! > FALLBACK_WINDOW_MS) {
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
    if (row.status !== 'exited') return;
    const runtimes = this.deps.runtimes;
    const owner = watch.runtimeId ? runtimes?.get(watch.runtimeId) : null;
    // The status can run ahead of the owner's own record: wait for its exit.
    if (owner && !['exited', 'failed'].includes(owner.state) && !this.stopped(watch)) return;
    this.watches.delete(id);
    if (
      row.account_id !== watch.accountId ||
      (row.agent_model ?? null) !== watch.model ||
      (row.agent_effort ?? null) !== watch.effort ||
      (watch.runtimeId &&
        (!owner ||
          !['exited', 'failed'].includes(owner.state) ||
          this.stopped(watch) ||
          (runtimes!.selectedOwner(id)?.runtime_id ?? null) !== watch.runtimeId))
    )
      return;
    this.deps.sessions.setLaunchOptions(id, { model: null, effort: null });
    this.deps.events.record(id, 'launch_options_reset', {
      account_id: watch.accountId,
      model: watch.model,
      effort: watch.effort,
    });
    const account = this.label(watch.accountId);
    const ended = `The session ended right after it started on ${account} with ${describe(watch)}`;
    const resend = watch.prompted
      ? ' The continue message was not sent again, so send a message if Claude did not answer it.'
      : '';
    void this.deps.resume(id).then(
      (outcome) =>
        outcome === FALLBACK_REPORTED ||
        this.deps.notice({
          level: 'warning',
          title: 'Continued on the account default',
          detail: `${ended}. It continues on the account default without them.${resend}`,
          session: id,
        }),
      (error: unknown) => {
        // Fixed wording: an error's own text may hold a path or output.
        console.warn(`launch options fallback for ${id} failed (${errorName(error)})`);
        this.deps.notice({
          level: 'error',
          title: 'The session stopped',
          detail: `${ended}, and it could not start again on the account default.`,
          session: id,
        });
      },
    );
  }

  private stopped(watch: Watch): boolean {
    return !!watch.runtimeId && !!this.deps.runtimes?.stopRequested(watch.runtimeId);
  }

  private label(accountId: number | null): string {
    try {
      return accountId === null
        ? 'this account'
        : `account ${this.deps.accounts.get(accountId).label}`;
    } catch {
      return 'this account';
    }
  }
}

function describe(watch: Pick<Watch, 'model' | 'effort'>): string {
  if (watch.model && watch.effort) return `${watch.model} with ${watch.effort} effort`;
  return watch.model ?? `${watch.effort} effort`;
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

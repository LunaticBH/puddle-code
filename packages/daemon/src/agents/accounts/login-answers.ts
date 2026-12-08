import type { Account } from '@puddle/shared';

/**
 * One login answer per account (roadmap responsiveness, D4 and L3). Every
 * login check starts the agent's CLI, so a positive answer is reused for 60
 * seconds. A negative answer or a failed check is never reused: the next
 * caller asks again. One check runs per account and kind at a time, and
 * callers that arrive meanwhile share its answer.
 *
 * Two kinds are kept apart, because they ask different questions:
 * `subscription` is the adapter's `checkSubscriptionLogin` (parity, the
 * connectors check), which ignores API credentials in the daemon's
 * environment, and `launch` is `checkLoggedIn` (the guard before a launch),
 * which keeps them. A positive subscription answer also says a launch will
 * find a login, so the guard accepts either.
 *
 * An answer is cleared by a login terminal exit for the account, by a change
 * to or removal of the account, and by a launch that fails. A clear also
 * drops the result of a check in flight: its caller still gets the answer,
 * but it is not kept, and the account's next check waits for it to end.
 *
 * Each entry is the time of a positive answer and nothing else: no process
 * output and no reason. The map is bounded and evicts the oldest entry.
 * Nothing here runs on a timer.
 */

export type LoginCheckKind = 'launch' | 'subscription';

/** How long a positive answer is reused. */
export const LOGIN_ANSWER_TTL_MS = 60_000;
/** Answers kept at once, two kinds per account; a host has a handful. */
const MAX_ENTRIES = 128;

export interface LoginAnswersOptions {
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}

interface Run {
  promise: Promise<boolean>;
}

/** The account's prefix: the row id alone could name a later account after a delete. */
const accountPrefix = (id: number) => `${id}:`;
const keyOf = (account: Pick<Account, 'id' | 'created_at'>, kind: LoginCheckKind) =>
  `${accountPrefix(account.id)}${account.created_at}:${kind}`;

export class LoginAnswers {
  /** Key to the time of its positive answer. */
  private readonly positive = new Map<string, number>();
  private readonly running = new Map<string, Run>();
  /** Cleared checks still running, per key: the key's next check waits for them. */
  private readonly draining = new Map<string, Promise<void>>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: LoginAnswersOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? LOGIN_ANSWER_TTL_MS;
    this.maxEntries = options.maxEntries ?? MAX_ENTRIES;
  }

  /** Whether any of `kinds` holds a positive answer within the time to live. Starts nothing. */
  fresh(account: Pick<Account, 'id' | 'created_at'>, kinds: readonly LoginCheckKind[]): boolean {
    return kinds.some((kind) => this.isFresh(keyOf(account, kind)));
  }

  /**
   * The answer for `account`: a fresh positive at once, else the check in
   * flight, else a new run of `run`. A check that throws rejects, and nothing
   * is kept for it.
   */
  check(
    account: Pick<Account, 'id' | 'created_at'>,
    kind: LoginCheckKind,
    run: () => Promise<boolean>,
  ): Promise<boolean> {
    const key = keyOf(account, kind);
    if (this.isFresh(key)) return Promise.resolve(true);
    const pending = this.running.get(key);
    if (pending) return pending.promise;
    // Registered before the run starts, so a run that throws at once is the key's own.
    const token = {} as Run;
    this.running.set(key, token);
    token.promise = this.settle(key, token, run);
    return token.promise;
  }

  private async settle(key: string, token: Run, run: () => Promise<boolean>): Promise<boolean> {
    // A cleared check may still have its process running: this one waits for it.
    const drain = this.draining.get(key);
    if (drain) await drain;
    let answer: boolean;
    try {
      answer = await run();
    } catch (error) {
      if (this.running.get(key) === token) this.running.delete(key);
      throw error;
    }
    // Still the key's own run unless a clear came in meanwhile.
    if (this.running.get(key) !== token) return answer;
    this.running.delete(key);
    if (answer === true) this.store(key, this.now());
    else this.positive.delete(key);
    return answer;
  }

  /**
   * Forgets every answer of the account and drops the result of any check in
   * flight. That check is not stopped: the next one waits for it to end.
   */
  clear(accountId: number): void {
    const prefix = accountPrefix(accountId);
    for (const key of [...this.positive.keys()]) {
      if (key.startsWith(prefix)) this.positive.delete(key);
    }
    for (const [key, run] of [...this.running]) {
      if (!key.startsWith(prefix)) continue;
      this.running.delete(key);
      const before = this.draining.get(key);
      const drain = Promise.all([before, run.promise.catch(() => undefined)]).then(() => undefined);
      this.draining.set(key, drain);
      void drain.then(() => {
        if (this.draining.get(key) === drain) this.draining.delete(key);
      });
    }
  }

  /**
   * The stored login flag changed. A change to logged out clears the account.
   * A change to logged in agrees with a positive answer, the only kind kept,
   * and is often caused by one, so it keeps it.
   */
  flagChanged(account: Pick<Account, 'id' | 'logged_in'>): void {
    if (!account.logged_in) this.clear(account.id);
  }

  /** Entries kept, for tests of the bound. */
  size(): number {
    return this.positive.size;
  }

  private isFresh(key: string): boolean {
    const at = this.positive.get(key);
    if (at === undefined) return false;
    if (this.now() - at < this.ttlMs) return true;
    this.positive.delete(key);
    return false;
  }

  private store(key: string, at: number): void {
    this.positive.delete(key);
    this.positive.set(key, at);
    while (this.positive.size > this.maxEntries) {
      this.positive.delete(this.positive.keys().next().value!);
    }
  }
}

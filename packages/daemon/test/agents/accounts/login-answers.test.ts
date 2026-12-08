import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { LoginAnswers } from '../../../src/agents/accounts/login-answers.js';

/**
 * The login answer cache (roadmap responsiveness D4, L3): a positive answer is
 * reused for 60 seconds, a negative or failed one never, one check runs per
 * account and kind at a time, and a clear drops the answer and any result in
 * flight. The clock is injected: nothing here waits for time to pass.
 */

function account(id: number, overrides: Partial<Account> = {}): Account {
  return {
    id,
    profile_id: 'fixture',
    agent_type: 'claude-code',
    label: `a${id}`,
    config_dir: `/nowhere/${id}`,
    skip_permissions_default: false,
    logged_in: true,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

/** A check that answers what the test says, counting each start. */
function checker(answer: boolean | Error = true) {
  const state = { starts: 0, answer };
  const run = async () => {
    state.starts += 1;
    if (state.answer instanceof Error) throw state.answer;
    return state.answer;
  };
  return { state, run };
}

/** A check held open until the test releases it. */
function held() {
  let release!: (value: boolean) => void;
  let starts = 0;
  const run = () => {
    starts += 1;
    return new Promise<boolean>((resolve) => (release = resolve));
  };
  return { run, release: (value: boolean) => release(value), starts: () => starts };
}

describe('LoginAnswers', () => {
  it('reuses a positive answer for 60 seconds and asks again after', async () => {
    const time = clock();
    const answers = new LoginAnswers({ now: time.now });
    const target = account(1);
    const check = checker(true);

    expect(await answers.check(target, 'subscription', check.run)).toBe(true);
    time.advance(59_999);
    expect(answers.fresh(target, ['subscription'])).toBe(true);
    expect(await answers.check(target, 'subscription', check.run)).toBe(true);
    expect(check.state.starts).toBe(1);

    time.advance(1);
    expect(answers.fresh(target, ['subscription'])).toBe(false);
    expect(await answers.check(target, 'subscription', check.run)).toBe(true);
    expect(check.state.starts).toBe(2);
  });

  it('never reuses a negative answer or a failed check', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    const target = account(1);
    const check = checker(false);

    expect(await answers.check(target, 'launch', check.run)).toBe(false);
    expect(await answers.check(target, 'launch', check.run)).toBe(false);
    expect(check.state.starts).toBe(2);
    expect(answers.fresh(target, ['launch'])).toBe(false);

    check.state.answer = new Error('claude auth status did not complete');
    await expect(answers.check(target, 'launch', check.run)).rejects.toThrow('did not complete');
    await expect(answers.check(target, 'launch', check.run)).rejects.toThrow('did not complete');
    expect(check.state.starts).toBe(4);
  });

  it('drops a kept positive answer when a later check says logged out', async () => {
    const time = clock();
    const answers = new LoginAnswers({ now: time.now });
    const target = account(1);
    const check = checker(true);
    await answers.check(target, 'launch', check.run);
    time.advance(60_000);
    check.state.answer = false;
    expect(await answers.check(target, 'launch', check.run)).toBe(false);
    time.advance(-30_000);
    expect(answers.fresh(target, ['launch'])).toBe(false);
  });

  it('runs one check per account and kind at a time', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    const target = account(1);
    const check = held();

    const first = answers.check(target, 'subscription', check.run);
    const second = answers.check(target, 'subscription', check.run);
    await Promise.resolve();
    expect(check.starts()).toBe(1);
    check.release(true);
    expect(await Promise.all([first, second])).toEqual([true, true]);

    // Another account and another kind are separate questions.
    const other = checker(true);
    await answers.check(account(2), 'subscription', other.run);
    await answers.check(target, 'launch', other.run);
    expect(other.state.starts).toBe(2);
  });

  it('keeps the kinds apart, and a caller may accept either', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    const target = account(1);
    await answers.check(target, 'subscription', checker(true).run);
    expect(answers.fresh(target, ['launch'])).toBe(false);
    expect(answers.fresh(target, ['launch', 'subscription'])).toBe(true);
  });

  it('clears every kind of an account and only that account', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    const target = account(1);
    const other = account(2);
    await answers.check(target, 'subscription', checker(true).run);
    await answers.check(target, 'launch', checker(true).run);
    await answers.check(other, 'launch', checker(true).run);

    answers.clear(target.id);

    expect(answers.fresh(target, ['launch', 'subscription'])).toBe(false);
    expect(answers.fresh(other, ['launch'])).toBe(true);
  });

  it('drops the result of a check in flight when cleared, and waits for it before the next', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    const target = account(1);
    const first = held();
    const pending = answers.check(target, 'launch', first.run);
    await Promise.resolve();
    answers.clear(target.id);

    // The next check waits for the cleared one to end: one run at a time.
    const second = checker(true);
    const next = answers.check(target, 'launch', second.run);
    await Promise.resolve();
    await Promise.resolve();
    expect(second.state.starts).toBe(0);

    first.release(true);
    // The cleared run still answers its own caller, but is not kept.
    expect(await pending).toBe(true);
    expect(await next).toBe(true);
    expect(second.state.starts).toBe(1);
  });

  it('keeps nothing from a check cleared while it ran', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    const target = account(1);
    const run = held();
    const pending = answers.check(target, 'launch', run.run);
    await Promise.resolve();
    answers.clear(target.id);
    run.release(true);
    await pending;
    expect(answers.fresh(target, ['launch'])).toBe(false);
  });

  it('never answers for a later account that reuses the row id', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    await answers.check(account(1), 'launch', checker(true).run);
    expect(answers.fresh(account(1, { created_at: '2026-02-02T00:00:00Z' }), ['launch'])).toBe(
      false,
    );
  });

  it('clears on a stored flag that changed to logged out, not on one that changed to logged in', async () => {
    const answers = new LoginAnswers({ now: clock().now });
    const target = account(1);
    await answers.check(target, 'launch', checker(true).run);

    answers.flagChanged({ ...target, logged_in: true });
    expect(answers.fresh(target, ['launch'])).toBe(true);

    answers.flagChanged({ ...target, logged_in: false });
    expect(answers.fresh(target, ['launch'])).toBe(false);
  });

  it('is bounded, dropping the oldest answer first', async () => {
    const answers = new LoginAnswers({ now: clock().now, maxEntries: 2 });
    for (const id of [1, 2, 3]) await answers.check(account(id), 'launch', checker(true).run);
    expect(answers.size()).toBe(2);
    expect(answers.fresh(account(1), ['launch'])).toBe(false);
    expect(answers.fresh(account(3), ['launch'])).toBe(true);
  });
});

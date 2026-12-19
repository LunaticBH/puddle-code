/**
 * The agent history routes' request limits (memory and history M12b), with an
 * injected clock: no timer, no wait, and memory bounded by the requests alone.
 */
import { describe, expect, it } from 'vitest';
import {
  AGENT_HISTORY_RATE,
  AgentHistoryLimited,
  AgentRequestLimits,
} from '../../src/history/agent/limits.js';

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    set: (at: number) => (now = at),
    advance: (ms: number) => (now += ms),
  };
}

/** The refusal's `Retry-After` seconds, or 'ok' (the ticket released at once). */
function attempt(limits: AgentRequestLimits, profile: string, runtime: string): number | 'ok' {
  try {
    limits.admit(profile, runtime).release();
    return 'ok';
  } catch (error) {
    if (error instanceof AgentHistoryLimited) return error.retryAfterSeconds;
    throw error;
  }
}

describe('AgentRequestLimits (M12b)', () => {
  it('refuses the 31st request of one runtime in a minute, from its oldest time, and admits it 1 ms after that time leaves', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    const first = t.now();
    for (let i = 0; i < AGENT_HISTORY_RATE.perGrant; i++) {
      expect(attempt(limits, 'p', 'r1')).toBe('ok');
      t.advance(1_000);
    }
    // 30 s after the first: 30 s until it leaves the window.
    expect(attempt(limits, 'p', 'r1')).toBe(30);
    t.set(first + AGENT_HISTORY_RATE.windowMs - 1);
    expect(attempt(limits, 'p', 'r1')).toBe(1);
    t.set(first + AGENT_HISTORY_RATE.windowMs + 1);
    expect(attempt(limits, 'p', 'r1')).toBe('ok');
  });

  it('refuses the 61st request of one profile across three runtimes', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    for (let i = 0; i < AGENT_HISTORY_RATE.perProfile; i++) {
      expect(attempt(limits, 'p', ['a', 'b', 'c'][i % 3]!)).toBe('ok');
      t.advance(10);
    }
    expect(attempt(limits, 'p', 'd')).toBe(60);
    // Another profile is counted apart.
    expect(attempt(limits, 'q', 'e')).toBe('ok');
  });

  it('refuses a third running request at once, and a release twice frees only one', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    const one = limits.admit('p', 'r1');
    const two = limits.admit('p', 'r1');
    expect(attempt(limits, 'p', 'r1')).toBe(1);
    one.release();
    one.release();
    const three = limits.admit('p', 'r1');
    expect(attempt(limits, 'p', 'r1')).toBe(1);
    two.release();
    three.release();
    expect(attempt(limits, 'p', 'r1')).toBe('ok');
  });

  it('gives the later of the two times when both lists are full', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    // The profile's 60, the first 30 of them by r1, which fill r1's list 40 s before the rest.
    for (let i = 0; i < 30; i++) expect(attempt(limits, 'p', 'r1')).toBe('ok');
    t.advance(40_000);
    for (let i = 0; i < 30; i++) expect(attempt(limits, 'p', 'r2')).toBe('ok');
    t.advance(1_000);
    // r1 frees in 19 s, the profile in 19 s too: both lists' oldest is r1's first.
    expect(attempt(limits, 'p', 'r1')).toBe(19);
    // r2 is full and so is the profile: r2's own oldest is later, 59 s away.
    expect(attempt(limits, 'p', 'r2')).toBe(59);
  });

  it('records nothing for a refused request', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    const first = t.now();
    for (let i = 0; i < 30; i++) attempt(limits, 'p', 'r1');
    for (let i = 0; i < 100; i++) expect(typeof attempt(limits, 'p', 'r1')).toBe('number');
    t.set(first + AGENT_HISTORY_RATE.windowMs + 1);
    // Only the 30 admitted were ever recorded: a backed-off agent recovers at once.
    for (let i = 0; i < 30; i++) expect(attempt(limits, 'p', 'r1')).toBe('ok');
  });

  it('keeps a runtime id counts across a rotation of its token', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    for (let i = 0; i < 30; i++) attempt(limits, 'p', 'r1');
    // A new token of the same runtime is the same key: still full.
    expect(typeof attempt(limits, 'p', 'r1')).toBe('number');
  });

  it('recreates nothing on a release after forget, and forget drops the profile and its runtimes', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    const held = limits.admit('p', 'r1');
    limits.admit('q', 'r9').release();
    expect(limits.size()).toBe(4);
    limits.forget('p');
    expect(limits.size()).toBe(2);
    held.release();
    expect(limits.size()).toBe(2);
    // The profile starts afresh.
    for (let i = 0; i < 30; i++) expect(attempt(limits, 'p', 'r1')).toBe('ok');
  });

  it('never tracks more than 1,024 entries, and sweeps stale ones with no timer', () => {
    const t = clock();
    const limits = new AgentRequestLimits(t.now);
    const held: Array<{ release(): void }> = [];
    // 512 profiles of one runtime each, every runtime still running: nothing can be swept.
    for (let i = 0; i < AGENT_HISTORY_RATE.tracked / 2; i++)
      held.push(limits.admit(`p${i}`, `r${i}`));
    expect(limits.size()).toBe(AGENT_HISTORY_RATE.tracked);
    expect(attempt(limits, 'new', 'fresh')).toBe(60);
    expect(limits.size()).toBe(AGENT_HISTORY_RATE.tracked);
    // Once released and out of the window, the stalest are swept by the next admit.
    for (const ticket of held) ticket.release();
    t.advance(AGENT_HISTORY_RATE.windowMs + 1);
    expect(attempt(limits, 'new', 'fresh')).toBe('ok');
    expect(limits.size()).toBeLessThanOrEqual(AGENT_HISTORY_RATE.tracked);
    // Every admit sweeps up to eight: enough of them empty the map of stale entries.
    for (let i = 0; i < 200; i++) attempt(limits, 'new', 'fresh');
    expect(limits.size()).toBe(2);
  });
});

/**
 * An agent request's bounded wait for a running index pass (memory and
 * history F1), on a manual clock with a stand-in pass source. Proves the
 * wait holds nothing when no pass runs, and that every exit (the pass's end,
 * the bound, an abort, a refusal) leaves no timer, listener or entry.
 */
import { describe, expect, it } from 'vitest';
import { AGENT_PASS_WAIT_MS, AgentPassWaits } from '../../src/history/agent/pass-wait.js';
import { HistoryError } from '../../src/history/errors.js';
import { manualClock } from '../helpers/history-worker.js';

/** A pass source whose pass runs while `running` is set. Counts its listeners and removals. */
function source(running = true) {
  const listeners = new Map<string, Set<() => void>>();
  let removed = 0;
  let asked = 0;
  return {
    running,
    asked: () => asked,
    removed: () => removed,
    held: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    /** Ends the profile's pass: every listener is told once. */
    end(profile: string) {
      const set = listeners.get(profile);
      listeners.delete(profile);
      for (const listener of set ?? []) listener();
    },
    onPassEnd(profile: string, listener: () => void): (() => void) | null {
      asked += 1;
      if (!this.running) return null;
      const set = listeners.get(profile) ?? new Set();
      set.add(listener);
      listeners.set(profile, set);
      return () => {
        removed += 1;
        set.delete(listener);
      };
    },
  };
}

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof HistoryError ? error.code : String(error)),
  );

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the agent pass wait (F1)', () => {
  it('waits at most 5 seconds', () => {
    expect(AGENT_PASS_WAIT_MS).toBe(5_000);
  });

  it('returns null at once and keeps nothing when no pass runs', () => {
    const clock = manualClock();
    const waits = new AgentPassWaits(clock);
    expect(waits.wait('p1', source(false))).toBeNull();
    expect(clock.pending()).toBe(0);
    expect(waits.size).toBe(0);
  });

  it('resolves when the pass ends and leaves nothing', async () => {
    const clock = manualClock();
    const waits = new AgentPassWaits(clock);
    const pass = source();
    const answer = code(waits.wait('p1', pass)!);
    expect(waits.size).toBe(1);
    expect(clock.pending()).toBe(1);
    pass.end('p1');
    expect(await answer).toBe('ok');
    expect(clock.pending()).toBe(0);
    expect(waits.size).toBe(0);
    expect(pass.removed()).toBe(1);
  });

  it('resolves at the bound when the pass runs on, and leaves nothing', async () => {
    const clock = manualClock();
    const waits = new AgentPassWaits(clock);
    const pass = source();
    let settled = false;
    const answer = code(waits.wait('p1', pass)!).then((word) => {
      settled = true;
      return word;
    });
    clock.advance(4_999);
    await flush();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(await answer).toBe('ok');
    expect(pass.removed()).toBe(1);
    expect(pass.held()).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(waits.size).toBe(0);
  });

  it('rejects on abort, and at once for an aborted signal without asking the source', async () => {
    const clock = manualClock();
    const waits = new AgentPassWaits(clock);
    const pass = source();
    const controller = new AbortController();
    const answer = code(waits.wait('p1', pass, controller.signal)!);
    controller.abort();
    expect(await answer).toBe('history_worker_cancelled');
    expect(pass.removed()).toBe(1);
    expect(pass.held()).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(waits.size).toBe(0);
    const asked = pass.asked();
    expect(await code(waits.wait('p1', pass, controller.signal)!)).toBe('history_worker_cancelled');
    expect(pass.asked()).toBe(asked);
    expect(clock.pending()).toBe(0);
    expect(waits.size).toBe(0);
  });

  it("refuses one profile's waits, or every profile's, with the given error", async () => {
    const clock = manualClock();
    const waits = new AgentPassWaits(clock);
    const pass = source();
    const one = code(waits.wait('p1', pass)!);
    const two = code(waits.wait('p2', pass)!);
    const three = code(waits.wait('p2', pass)!);
    waits.refuse('p1', () => new HistoryError('history_worker_draining'));
    expect(await one).toBe('history_worker_draining');
    expect(waits.size).toBe(2);
    waits.refuse(null, () => new HistoryError('history_busy'));
    expect(await two).toBe('history_busy');
    expect(await three).toBe('history_busy');
    expect(pass.removed()).toBe(3);
    expect(pass.held()).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(waits.size).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { BackgroundRefresh } from '../../src/agents/background-refresh.js';

/**
 * A read that a popup makes answers from what the daemon already has and
 * refreshes behind it (roadmap responsiveness L2, D3). These tests drive the
 * clock and every run by hand: nothing here sleeps.
 */

function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(options: { successTtlMs?: number; failureTtlMs?: number; maxKeys?: number } = {}) {
  let now = 1_000_000;
  const refresh = new BackgroundRefresh<string>({
    successTtlMs: options.successTtlMs ?? 60_000,
    failureTtlMs: options.failureTtlMs ?? 300_000,
    maxKeys: options.maxKeys ?? 8,
    now: () => now,
  });
  return {
    refresh,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

describe('background refresh', () => {
  it('answers empty at once and starts one run however many reads arrive', async () => {
    const { refresh } = harness();
    const run = gate<string>();
    let starts = 0;
    const start = () => {
      starts++;
      return run.promise;
    };
    expect(refresh.read('a')).toMatchObject({ value: undefined, running: false, fresh: false });
    const first = refresh.refresh('a', start);
    for (let i = 0; i < 20; i++) expect(refresh.refresh('a', start)).toBe(first);
    expect(starts).toBe(1);
    expect(refresh.read('a')).toMatchObject({ value: undefined, running: true });
    run.resolve('windows');
    const settled = await first;
    expect(settled).toMatchObject({ value: 'windows', running: false, fresh: true, failed: false });
    expect(refresh.read('a').capturedAt).toBe(1_000_000);
  });

  it('keeps a value fresh for its time to live, then serves it stale while one run refreshes', async () => {
    const { refresh, advance } = harness();
    await refresh.refresh('a', async () => 'one');
    advance(59_999);
    let starts = 0;
    expect(
      refresh.refresh('a', async () => {
        starts++;
        return 'two';
      }),
    ).toBeNull();
    expect(starts).toBe(0);
    advance(1);
    const next = gate<string>();
    const pending = refresh.refresh('a', () => next.promise);
    // The old value stays readable, with its own capture time, while the run is out.
    expect(refresh.read('a')).toMatchObject({
      value: 'one',
      capturedAt: 1_000_000,
      fresh: false,
      running: true,
    });
    next.resolve('two');
    await pending;
    expect(refresh.read('a')).toMatchObject({ value: 'two', capturedAt: 1_060_000, fresh: true });
  });

  it('keeps a failure for its own time to live and keeps the last good value beside it', async () => {
    const { refresh, advance } = harness({ successTtlMs: 1_000, failureTtlMs: 300_000 });
    await refresh.refresh('a', async () => 'good');
    advance(1_000);
    await refresh.refresh('a', async () => {
      throw new Error('probe timed out');
    });
    expect(refresh.read('a')).toMatchObject({
      value: 'good',
      capturedAt: 1_000_000,
      failed: true,
      fresh: true,
    });
    // No new run for five minutes after a failure, whatever reads arrive.
    let starts = 0;
    const again = async () => {
      starts++;
      return 'later';
    };
    advance(299_999);
    expect(refresh.refresh('a', again)).toBeNull();
    expect(starts).toBe(0);
    advance(1);
    await refresh.refresh('a', again);
    expect(starts).toBe(1);
    expect(refresh.read('a')).toMatchObject({ value: 'later', failed: false });
  });

  it('waits for a fresh value through current, and never starts a second run for it', async () => {
    const { refresh } = harness();
    const run = gate<string>();
    let starts = 0;
    const start = () => {
      starts++;
      return run.promise;
    };
    const one = refresh.current('a', start);
    const two = refresh.current('a', start);
    run.resolve('v');
    expect((await one).value).toBe('v');
    expect((await two).value).toBe('v');
    expect(starts).toBe(1);
    expect((await refresh.current('a', start)).value).toBe('v');
    expect(starts).toBe(1);
  });

  it('drops a result that arrives after its key was cleared', async () => {
    const { refresh } = harness();
    const run = gate<string>();
    const pending = refresh.refresh('a', () => run.promise);
    refresh.clear('a');
    expect(refresh.read('a')).toMatchObject({ value: undefined, running: false, fresh: false });
    run.resolve('for the removed account');
    await pending;
    expect(refresh.read('a').value).toBeUndefined();
    // A run started after the clear is the one that counts.
    await refresh.refresh('a', async () => 'new');
    expect(refresh.read('a').value).toBe('new');
  });

  it('starts no second run for a cleared key until the first has ended', async () => {
    const { refresh } = harness();
    const first = gate<string>();
    const pending = refresh.refresh('a', () => first.promise);
    refresh.clear('a');
    let starts = 0;
    const next = refresh.refresh('a', async () => {
      starts++;
      return 'new';
    });
    expect(next).not.toBeNull();
    expect(refresh.read('a').running).toBe(true);
    // Later reads share the waiting run.
    expect(refresh.refresh('a', async () => 'other')).toBe(next);
    await new Promise((resolve) => setImmediate(resolve));
    // The first run (an agent process, say) is still alive: no second one beside it.
    expect(starts).toBe(0);
    first.resolve('for the old login');
    await pending;
    expect((await next)?.value).toBe('new');
    expect(starts).toBe(1);
  });

  it('never starts a waiting run that was cleared before its turn', async () => {
    const { refresh } = harness();
    const first = gate<string>();
    const pending = refresh.refresh('a', () => first.promise);
    refresh.clear('a');
    let skipped = 0;
    const waiting = refresh.refresh('a', async () => {
      skipped++;
      return 'never';
    });
    refresh.clear('a');
    let starts = 0;
    const last = refresh.refresh('a', async () => {
      starts++;
      return 'last';
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(starts).toBe(0);
    first.resolve('old');
    await pending;
    await waiting;
    expect((await last)?.value).toBe('last');
    expect(skipped).toBe(0);
    expect(starts).toBe(1);
  });

  it('holds at most maxKeys entries and evicts the least recently used', async () => {
    const { refresh } = harness({ maxKeys: 2 });
    await refresh.refresh('a', async () => 'a');
    await refresh.refresh('b', async () => 'b');
    refresh.read('a');
    await refresh.refresh('c', async () => 'c');
    expect(refresh.read('a').value).toBe('a');
    expect(refresh.read('b').value).toBeUndefined();
    expect(refresh.read('c').value).toBe('c');
  });

  it('never rejects, even when the run throws synchronously', async () => {
    const { refresh } = harness();
    const settled = await refresh.refresh('a', () => {
      throw new Error('spawn failed');
    });
    expect(settled).toMatchObject({ failed: true, value: undefined });
  });
});

/**
 * A return to the window (roadmap responsiveness L4, D5). Nothing refetches on focus by default.
 * A polled query comes back to its focused rate at once: it reads when its focused interval has
 * run out while the window was away and otherwise restarts its timer, so a stretched interval
 * never outlives the return. A query that is not polled is never touched. The clock is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  QueryClient,
  QueryObserver,
  environmentManager,
  onlineManager,
} from '@tanstack/react-query';
import { queryClient } from '../../../src/lib/queries/client';
import {
  awayInterval,
  catchUpPolling,
  pollCatchUp,
  relaxPolling,
} from '../../../src/lib/queries/poll-focus';

describe('the query client', () => {
  it('does not refetch on window focus unless a query opts in', () => {
    expect(queryClient.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(false);
  });
});

describe('pollCatchUp', () => {
  const poll = { interval: 5000, enabled: true, fetching: false, updatedAt: 1000 };

  it('reads a polled query whose focused interval ran out', () => {
    expect(pollCatchUp(poll, 6000)).toBe('refetch');
    expect(pollCatchUp(poll, 9000)).toBe('refetch');
  });

  it('restarts the timer of a polled query read more recently', () => {
    expect(pollCatchUp(poll, 5999)).toBe('retime');
  });

  it('leaves alone a query that is not polled, disabled or reading', () => {
    for (const interval of [false, undefined, 0, -1, Infinity, 'soon'])
      expect(pollCatchUp({ ...poll, interval }, 60_000)).toBe('none');
    expect(pollCatchUp({ ...poll, enabled: false }, 60_000)).toBe('none');
    expect(pollCatchUp({ ...poll, fetching: true }, 60_000)).toBe('none');
  });
});

describe('awayInterval', () => {
  it('runs at the focused rate while focused', () => {
    expect(awayInterval(5000, true, 'stretch')).toBe(5000);
    expect(awayInterval(30_000, true, 'stop')).toBe(30_000);
  });

  it('stretches twelvefold or stops while the window is away', () => {
    expect(awayInterval(5000, false, 'stretch')).toBe(60_000);
    expect(awayInterval(30_000, false, 'stop')).toBe(false);
  });
});

describe('catchUpPolling', () => {
  let client: QueryClient;
  const off: Array<() => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    // Intervals run only in a browser: this package's tests run under Node.
    environmentManager.setIsServer(() => false);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 5000, refetchOnWindowFocus: false } },
    });
  });

  afterEach(() => {
    for (const unsubscribe of off.splice(0)) unsubscribe();
    client.clear();
    onlineManager.setOnline(true);
    environmentManager.setIsServer(() => true);
    vi.useRealTimers();
  });

  /** Mounts one observer, as a component would, and counts its reads. */
  async function watch(
    key: string,
    options: { refetchInterval?: number | (() => number | false); enabled?: boolean } = {},
  ) {
    const reads = { count: 0 };
    const observer = new QueryObserver(client, {
      queryKey: [key],
      queryFn: () => ++reads.count,
      ...options,
    });
    off.push(observer.subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(0);
    return reads;
  }

  it('reads an overdue polled query at once and nothing that is not polled', async () => {
    let focused = true;
    const polled = await watch('ports', { refetchInterval: () => (focused ? 5000 : 60_000) });
    const plain = await watch('profiles');
    const disabled = await watch('env', { refetchInterval: 5000, enabled: false });
    focused = false;
    await vi.advanceTimersByTimeAsync(5000); // the last focused tick, which stretches the timer
    expect(polled.count).toBe(2);
    await vi.advanceTimersByTimeAsync(6000);
    expect(polled.count).toBe(2);
    focused = true;
    catchUpPolling(client, Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.count).toBe(3);
    expect(plain.count).toBe(1);
    expect(disabled.count).toBe(0);
  });

  it('restarts a stretched timer at the focused rate when the last read is recent', async () => {
    let focused = false;
    const polled = await watch('git-status', {
      refetchInterval: () => (focused ? 5000 : 60_000),
    });
    await vi.advanceTimersByTimeAsync(3000);
    focused = true;
    catchUpPolling(client, Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.count).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(polled.count).toBe(2);
  });

  it('stretches or stops polling as the window goes, not one focused tick later', async () => {
    let focused = true;
    const stretched = await watch('ports', { refetchInterval: () => (focused ? 5000 : 60_000) });
    const stopped = await watch('storage', { refetchInterval: () => (focused ? 30_000 : false) });
    await vi.advanceTimersByTimeAsync(2000);
    focused = false;
    relaxPolling(client);
    await vi.advanceTimersByTimeAsync(58_000);
    expect(stretched.count).toBe(1);
    expect(stopped.count).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(stretched.count).toBe(2);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(stopped.count).toBe(1);
    // Back: the stopped poll's 30 s ran out long ago, so it reads at once and polls again.
    focused = true;
    catchUpPolling(client, Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped.count).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stopped.count).toBe(3);
  });

  it('does nothing while the client is held offline', async () => {
    const polled = await watch('ports', { refetchInterval: 5000 });
    onlineManager.setOnline(false);
    vi.setSystemTime(Date.now() + 20_000);
    catchUpPolling(client, Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(polled.count).toBe(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SnapshotCapture } from '../../src/sessions/snapshot-capture.js';

/**
 * K23 review, finding 1: an agent whose conversation only its launch snapshot
 * tells apart (Antigravity) opens it when the owner types a first line, long
 * after the launch window. A typed line starts a short burst of capture
 * attempts that ends at the first capture, an ineligible placement or the
 * last delay. Nothing waits while no burst runs.
 */
describe('snapshot capture bursts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(results: boolean[] = []) {
    const attempts: string[] = [];
    const capture = new SnapshotCapture({
      attempt: async (id) => {
        attempts.push(id);
        return results.shift() ?? true;
      },
      delays: [10, 20, 40],
    });
    return { attempts, capture };
  }

  it('attempts at once and after each delay, then stops with no timer left', async () => {
    const { attempts, capture } = setup();
    capture.burst('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(20);
    expect(attempts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(40);
    expect(attempts).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops as soon as an attempt says the placement no longer waits', async () => {
    const { attempts, capture } = setup([true, false]);
    capture.burst('a');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toEqual(['a', 'a']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts the delays again on a new typed line, keeping one timer per placement', async () => {
    const { attempts, capture } = setup();
    capture.burst('a');
    await vi.advanceTimersByTimeAsync(15);
    expect(attempts).toHaveLength(2);
    capture.burst('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(1);
    // The first burst's 20 ms step is gone: the next attempt waits the first delay.
    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toHaveLength(4);
  });

  it('runs a single attempt for a status change without a timer', async () => {
    const { attempts, capture } = setup();
    capture.once('a');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toEqual(['a']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps trying after an attempt that failed to read', async () => {
    let calls = 0;
    const capture = new SnapshotCapture({
      attempt: async () => {
        calls++;
        if (calls === 1) throw new Error('unreadable');
        return false;
      },
      delays: [10],
    });
    capture.burst('a');
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toBe(2);
  });

  it('cancels one placement, and closes for good at shutdown', async () => {
    const { attempts, capture } = setup();
    capture.burst('a');
    capture.burst('b');
    await vi.advanceTimersByTimeAsync(0);
    capture.cancel('a');
    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toEqual(['a', 'b', 'b']);
    capture.close();
    expect(vi.getTimerCount()).toBe(0);
    capture.burst('c');
    capture.once('c');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toEqual(['a', 'b', 'b']);
  });
});

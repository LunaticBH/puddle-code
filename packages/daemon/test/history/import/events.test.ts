/**
 * `history-import` coalescing (memory and history M5): at most four events a
 * second per import, the newest running state never lost, the final state at
 * once, and no timer held while nothing runs. The clock and the timers are
 * injected, so no test waits for real time.
 */
import { describe, expect, it } from 'vitest';
import {
  CoalescedEvents,
  HISTORY_EVENT_INTERVAL_MS,
  type EventTimers,
} from '../../../src/history/import/events.js';

function fakeTime() {
  let now = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  let next = 1;
  const api: EventTimers = {
    set: (callback, ms) => {
      const handle = next++;
      timers.set(handle, { at: now + ms, callback });
      return handle;
    },
    clear: (handle) => {
      timers.delete(handle as number);
    },
  };
  return {
    clock: () => now,
    timers: api,
    held: () => timers.size,
    /** Moves the clock on, running every timer that falls due, in order. */
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = end;
    },
  };
}

describe('CoalescedEvents', () => {
  it('sends at most one event per interval per import, and the newest state each time', () => {
    const time = fakeTime();
    const sent: Array<[number, number]> = [];
    const events = new CoalescedEvents<number>((value) => sent.push([time.clock(), value]), {
      clock: time.clock,
      timers: time.timers,
    });
    // A hundred states a second for two seconds.
    for (let i = 0; i < 200; i++) {
      events.progress('a', i);
      time.advance(10);
    }
    time.advance(HISTORY_EVENT_INTERVAL_MS);
    for (let i = 1; i < sent.length; i++) {
      expect(sent[i]![0] - sent[i - 1]![0]).toBeGreaterThanOrEqual(HISTORY_EVENT_INTERVAL_MS);
    }
    // Four a second: two seconds and the trailing flush.
    expect(sent.length).toBeLessThanOrEqual(9);
    expect(sent.at(-1)![1]).toBe(199);
    expect(time.held()).toBe(0);
    expect(events.pendingTimers()).toBe(0);
  });

  it('sends the final state at once, cancels the held one and forgets the import', () => {
    const time = fakeTime();
    const sent: string[] = [];
    const events = new CoalescedEvents<string>((value) => sent.push(value), {
      clock: time.clock,
      timers: time.timers,
    });
    events.progress('a', 'first');
    events.progress('a', 'held');
    expect(time.held()).toBe(1);
    events.final('a', 'completed');
    expect(sent).toEqual(['first', 'completed']);
    expect(time.held()).toBe(0);
    time.advance(10 * HISTORY_EVENT_INTERVAL_MS);
    expect(sent).toEqual(['first', 'completed']);
    // A final state with no progress before it still arrives.
    events.final('b', 'failed');
    expect(sent.at(-1)).toBe('failed');
    expect(events.pendingTimers()).toBe(0);
  });

  it('keeps imports apart and holds no timer once a quiet interval has passed', () => {
    const time = fakeTime();
    const sent: string[] = [];
    const events = new CoalescedEvents<string>((value) => sent.push(value), {
      clock: time.clock,
      timers: time.timers,
    });
    events.progress('a', 'a1');
    events.progress('b', 'b1');
    expect(sent).toEqual(['a1', 'b1']);
    time.advance(HISTORY_EVENT_INTERVAL_MS);
    events.progress('a', 'a2');
    expect(sent).toEqual(['a1', 'b1', 'a2']);
    expect(time.held()).toBe(0);
    // A listener that throws does not stop the next event.
    const throwing = new CoalescedEvents<string>(
      () => {
        throw new Error('listener');
      },
      { clock: time.clock, timers: time.timers },
    );
    expect(() => throwing.final('c', 'x')).not.toThrow();
  });
});

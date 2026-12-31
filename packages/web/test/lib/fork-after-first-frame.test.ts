import { describe, expect, it } from 'vitest';
import { createFrameQueue, type FrameScheduler } from '../../src/lib/hooks/fork-after-first-frame';

/** A frame scheduler the test steps by hand. */
function frames() {
  let next = 1;
  const pending = new Map<number, () => void>();
  const scheduler: FrameScheduler = {
    request(callback) {
      const handle = next++;
      pending.set(handle, callback);
      return handle;
    },
    cancel(handle) {
      pending.delete(handle);
    },
  };
  return {
    scheduler,
    pending: () => pending.size,
    /** Runs the frame callbacks requested so far, as one animation frame does. */
    frame() {
      const now = [...pending.entries()];
      pending.clear();
      for (const [, callback] of now) callback();
    },
  };
}

describe('frame queue', () => {
  it('runs nothing on the frame it is asked in, then one waiting run per frame in order', () => {
    const clock = frames();
    const queue = createFrameQueue(clock.scheduler);
    const ran: string[] = [];
    queue.later(() => ran.push('a'));
    queue.later(() => ran.push('b'));
    queue.later(() => ran.push('c'));
    expect(ran).toEqual([]);
    expect(clock.pending()).toBe(1);
    clock.frame();
    expect(ran).toEqual(['a']);
    clock.frame();
    expect(ran).toEqual(['a', 'b']);
    clock.frame();
    expect(ran).toEqual(['a', 'b', 'c']);
  });

  it('holds no frame once every run is in', () => {
    const clock = frames();
    const queue = createFrameQueue(clock.scheduler);
    queue.later(() => {});
    clock.frame();
    expect(clock.pending()).toBe(0);
    expect(queue.scheduled()).toBe(false);
  });

  it('a cancel before its frame removes the run, and the last cancel releases the frame', () => {
    const clock = frames();
    const queue = createFrameQueue(clock.scheduler);
    const ran: string[] = [];
    const cancelA = queue.later(() => ran.push('a'));
    const cancelB = queue.later(() => ran.push('b'));
    cancelA();
    expect(queue.scheduled()).toBe(true);
    cancelB();
    expect(queue.scheduled()).toBe(false);
    expect(clock.pending()).toBe(0);
    clock.frame();
    expect(ran).toEqual([]);
  });

  it('a cancel after its run changes nothing', () => {
    const clock = frames();
    const queue = createFrameQueue(clock.scheduler);
    const ran: string[] = [];
    const cancel = queue.later(() => ran.push('a'));
    clock.frame();
    cancel();
    expect(ran).toEqual(['a']);
    expect(clock.pending()).toBe(0);
  });
});

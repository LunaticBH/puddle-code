import { describe, expect, it } from 'vitest';
import { createFrameSlots } from '../../src/features/chat/frame-slots';

describe('live inline frames (chat-mode C19)', () => {
  it('gives at most four frames near the viewport a slot, in order', () => {
    const slots = createFrameSlots(4);
    for (const id of ['a', 'b', 'c', 'd', 'e']) slots.want(id);
    expect(['a', 'b', 'c', 'd', 'e'].map((id) => slots.isLive(id))).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(slots.liveCount()).toBe(4);
  });

  it('passes a slot to the first waiting frame when a live one leaves the viewport', () => {
    const slots = createFrameSlots(2);
    for (const id of ['a', 'b', 'c', 'd']) slots.want(id);
    slots.leave('a');
    expect(slots.isLive('a')).toBe(false);
    expect(slots.isLive('c')).toBe(true);
    expect(slots.isLive('d')).toBe(false);
    // A frame that left is no longer waiting.
    slots.leave('b');
    expect(slots.isLive('d')).toBe(true);
    expect(slots.liveCount()).toBe(2);
  });

  it('a frame that comes near takes the slot of one lingering out of view', () => {
    const slots = createFrameSlots(2);
    slots.want('a');
    slots.want('b');
    slots.want('c');
    expect(slots.isLive('c')).toBe(false);
    // a moves out of view: c, near and waiting, takes its slot at once.
    slots.away('a');
    expect(slots.isLive('a')).toBe(false);
    expect(slots.isLive('c')).toBe(true);
    // b moves out of view with nobody waiting: it lingers and keeps its slot.
    slots.away('b');
    expect(slots.isLive('b')).toBe(true);
    // d comes near and takes the lingering slot.
    slots.want('d');
    expect(slots.isLive('b')).toBe(false);
    expect(slots.isLive('d')).toBe(true);
    // b comes back near: a near frame never takes another near frame's slot.
    slots.want('b');
    expect(slots.isLive('b')).toBe(false);
    expect(slots.liveCount()).toBe(2);
    // a far frame's slot goes to the first near frame waiting.
    slots.leave('c');
    expect(slots.isLive('b')).toBe(true);
  });

  it('an explicitly previewed frame counts as near', () => {
    const slots = createFrameSlots(1);
    slots.want('a');
    slots.force('b');
    expect(slots.isLive('a')).toBe(false);
    // a waits near, but b is near too, so b keeps the slot.
    slots.want('c');
    expect(slots.isLive('b')).toBe(true);
    slots.away('b');
    expect(slots.isLive('a')).toBe(true);
  });

  it('an explicit preview takes the slot held longest, out of view first', () => {
    const slots = createFrameSlots(2);
    slots.want('a');
    slots.want('b');
    slots.force('c');
    // a and b are both near: the one live longest gives way.
    expect(slots.isLive('a')).toBe(false);
    expect(slots.isLive('b')).toBe(true);
    expect(slots.isLive('c')).toBe(true);
    // c is on screen too, so the slot held longest among near frames goes.
    slots.want('c');
    slots.force('d');
    expect(slots.isLive('b')).toBe(false);
    expect(slots.liveCount()).toBe(2);
    // A forced frame that scrolls away gives its slot back, and a near frame
    // that gave way takes it again.
    slots.leave('c');
    expect(slots.isLive('a')).toBe(true);
  });

  it('forgets an unmounted frame and tells listeners of every change', () => {
    const slots = createFrameSlots(1);
    let changes = 0;
    const stop = slots.subscribe(() => changes++);
    slots.want('a');
    slots.want('b');
    expect(changes).toBe(1);
    slots.forget('a');
    expect(slots.isLive('b')).toBe(true);
    expect(changes).toBe(2);
    stop();
    slots.forget('b');
    expect(changes).toBe(2);
    expect(slots.liveCount()).toBe(0);
  });

  it('repeats change nothing', () => {
    const slots = createFrameSlots(1);
    let changes = 0;
    slots.subscribe(() => changes++);
    slots.want('a');
    slots.want('a');
    slots.force('a');
    slots.leave('b');
    slots.forget('b');
    expect(changes).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';
import { ReadSlots } from '../../src/history/read-slots.js';

const settled = async (promise: Promise<unknown>): Promise<string> => {
  let state = 'pending';
  promise.then(
    () => (state = 'resolved'),
    () => (state = 'rejected'),
  );
  await Promise.resolve();
  await Promise.resolve();
  return state;
};

describe('ReadSlots (memory and history M9a)', () => {
  it('runs two, lines up eight and refuses the eleventh', async () => {
    const slots = new ReadSlots(2, 8);
    const taken = Array.from({ length: 10 }, () => slots.take('p'));
    expect(taken.every((slot) => slot !== null)).toBe(true);
    expect(slots.take('p')).toBeNull();
    expect(slots.counts('p')).toEqual({ running: 2, waiting: 8 });
    expect(taken.map((slot) => slot!.running)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(await settled(taken[2]!.ready)).toBe('pending');
    taken[0]!.release();
    expect(await settled(taken[2]!.ready)).toBe('resolved');
    expect(taken[2]!.running).toBe(true);
    // Another key is independent.
    expect(slots.take('q')?.running).toBe(true);
  });

  it('frees a waiting slot that leaves the line and forgets an empty key', async () => {
    const slots = new ReadSlots(1, 2);
    const first = slots.take('p')!;
    const second = slots.take('p')!;
    const third = slots.take('p')!;
    second.release();
    second.release();
    expect(await settled(second.ready)).toBe('rejected');
    expect(slots.counts('p')).toEqual({ running: 1, waiting: 1 });
    first.release();
    expect(await settled(third.ready)).toBe('resolved');
    third.release();
    first.release();
    expect(slots.size).toBe(0);
  });

  it('refuses every slot still in line, per key or for all', async () => {
    const slots = new ReadSlots(1, 4);
    const running = slots.take('p')!;
    const waiting = slots.take('p')!;
    const other = [slots.take('q')!, slots.take('q')!];
    slots.refuse('p', () => new Error('busy'));
    await expect(waiting.ready).rejects.toThrow('busy');
    expect(await settled(other[1]!.ready)).toBe('pending');
    slots.refuse(null, () => new Error('busy'));
    await expect(other[1]!.ready).rejects.toThrow('busy');
    running.release();
    other[0]!.release();
    other[1]!.release();
    waiting.release();
    expect(slots.size).toBe(0);
  });
});

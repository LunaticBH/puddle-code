import { expect, it } from 'vitest';
import { TerminalPacing } from '../../src/ws/pacing.js';
import { RedrawEncoder } from '../../src/ws/redraw.js';
import { RedrawDecoder } from '../../../cli/src/lib/serve/redraw.js';

it('limits outstanding samples, ignores unrelated receipts and recovers as delivery improves', () => {
  let now = 0;
  const pace = new TerminalPacing(() => now);
  expect(pace.interval()).toBe(16);
  for (let i = 1; i <= 8; i++) {
    expect(pace.sample()).toBe(i);
    expect(pace.sample()).toBeUndefined();
    now += 100;
  }
  expect(pace.blocked()).toBe(true);
  pace.received(99);
  expect(pace.blocked()).toBe(true);
  expect(pace.interval()).toBe(210);
  pace.received(8);
  expect(pace.blocked()).toBe(false);
  expect(pace.interval()).toBe(33);
  now += 100;
  const seq = pace.sample()!;
  now += 267;
  pace.received(seq);
  expect(pace.interval()).toBe(85);
});
it('sends a changed region and recovers exact text across successive frames', () => {
  const encode = new RedrawEncoder();
  const decode = new RedrawDecoder();
  const view = Symbol();
  const frame = (text: string) => ({
    t: 'output' as const,
    session: 's',
    term: 'agent',
    data: 'a'.repeat(4000) + text + 'b'.repeat(2000),
  });
  const first = frame('hello');
  const second = frame('界');
  expect(decode.decode(encode.encode(view, first, true))).toEqual(first);
  const patch = encode.encode(view, second, true);
  expect(patch).toMatchObject({ splice: [4000, 2000] });
  expect(decode.decode(patch)).toEqual(second);
  expect(decode.decode(encode.encode(view, first, true))).toEqual(first);
});

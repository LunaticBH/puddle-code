import { expect, it } from 'vitest';
import { ReplayHistory } from '../../src/ws/history.js';
import { RuntimeBufferBudget } from '../../src/runtime/resources/budget.js';

it('pipelines adjacent pages without duplicating rows or accepting the old cursor', () => {
  const transcript = Array.from({ length: 8000 }, (_, i) => 'text-' + i + '\r\n').join('');
  const history = ReplayHistory.create(
    transcript,
    24,
    new RuntimeBufferBudget({ bytes: 1000000, count: 1 }),
  )!;
  const start = history.initial();
  let result = start.data;
  let token: string | undefined = start.before;
  let calls = 0;
  while (token) {
    const page = history.take(token, 4)!;
    expect(history.take(token)).toBeNull();
    result = page.data + result;
    token = page.before;
    calls++;
  }
  expect(result).toBe(transcript);
  expect(calls).toBeLessThanOrEqual(3);
});

import { expect, it } from 'vitest';
import { shiftedRows } from '../../src/features/terminal/scroll/preview';

it('requires a coherent vertical shift of distinct rows before previewing a TUI scroll', () => {
  const a = ['header', 'one', 'two', 'three', 'four', 'footer'];
  const b = ['header', 'two', 'three', 'four', 'five', 'footer'];
  expect(shiftedRows(a, b)).toBe(true);
  expect(shiftedRows(b, a)).toBe(true);
  expect(shiftedRows(a, a)).toBe(false);
  expect(shiftedRows(a, [...a.slice(0, -1), 'spinner'])).toBe(false);
  expect(shiftedRows(['a', 'b', 'a', 'b'], ['b', 'a', 'b', 'a'])).toBe(false);
});

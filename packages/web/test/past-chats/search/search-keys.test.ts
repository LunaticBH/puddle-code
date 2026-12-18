import { describe, expect, it } from 'vitest';
import { searchKeyAction } from '../../../src/features/past-chats/search/search-keys';

describe('keys in a search field (memory and history M11a)', () => {
  it('maps every row', () => {
    const rows: Array<[string, number | null, number, ReturnType<typeof searchKeyAction>]> = [
      ['ArrowDown', null, 3, { kind: 'move', delta: 1 }],
      ['ArrowDown', 1, 3, { kind: 'move', delta: 1 }],
      ['ArrowUp', null, 3, { kind: 'move', delta: -1 }],
      ['ArrowUp', 2, 3, { kind: 'move', delta: -1 }],
      ['ArrowDown', null, 0, null],
      ['ArrowUp', null, 0, null],
      ['Enter', 0, 3, { kind: 'open' }],
      ['Enter', null, 3, null],
      ['Escape', 1, 3, { kind: 'clear-active' }],
      ['Escape', null, 3, null],
      ['Home', 1, 3, null],
      ['End', null, 3, null],
      ['ArrowLeft', 1, 3, null],
      ['a', 1, 3, null],
      ['Tab', 1, 3, null],
    ];
    for (const [key, active, count, expected] of rows)
      expect(searchKeyAction(key, { active, count }), `${key} ${active} ${count}`).toEqual(
        expected,
      );
  });
});

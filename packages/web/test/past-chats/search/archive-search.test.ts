import { describe, expect, it } from 'vitest';
import {
  clearArchiveSearch,
  readArchiveSearch,
  writeArchiveSearch,
} from '../../../src/features/past-chats/search/archive-search';

/** A history that records each `replaceState` call and keeps the state it was given. */
function stub(state: unknown) {
  const calls: unknown[][] = [];
  const history = {
    state,
    replaceState(...args: unknown[]) {
      calls.push(args);
      history.state = args[0];
    },
  };
  return { history: history as unknown as History, calls, get: () => history.state };
}

describe('the archive page’s message search on its history entry (memory and history M11a)', () => {
  it('reads a valid text and ignores extra fields', () => {
    expect(readArchiveSearch({ archiveSearch: { text: 'sourdough', other: 1 }, more: true })).toBe(
      'sourdough',
    );
    expect(readArchiveSearch({ archiveSearch: { text: ' a b ' } })).toBe(' a b ');
    expect(readArchiveSearch({ archiveSearch: { text: 'x'.repeat(200) } })).toBe('x'.repeat(200));
  });

  it('reads null for anything else', () => {
    for (const usr of [
      undefined,
      null,
      'text',
      7,
      {},
      { archiveSearch: null },
      { archiveSearch: 'text' },
      { archiveSearch: {} },
      { archiveSearch: { text: 12 } },
      { archiveSearch: { text: 'x'.repeat(201) } },
      { archiveSearch: { text: 'a' } },
      { archiveSearch: { text: ' a\u0001 ' } },
    ])
      expect(readArchiveSearch(usr), JSON.stringify(usr)).toBeNull();
  });

  it('writes the text with one replaceState that keeps the entry and the address', () => {
    const { history, calls, get } = stub({
      key: 'k1',
      idx: 3,
      extra: 'kept',
      usr: { other: 'kept', archiveSearch: { text: 'old' } },
    });
    writeArchiveSearch('sourdough', history);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    expect(calls[0]![1]).toBe('');
    expect(get()).toEqual({
      key: 'k1',
      idx: 3,
      extra: 'kept',
      usr: { other: 'kept', archiveSearch: { text: 'sourdough' } },
    });
  });

  it('writes from a null state or a usr that is not an object', () => {
    const empty = stub(null);
    writeArchiveSearch('ab', empty.history);
    expect(empty.get()).toEqual({ usr: { archiveSearch: { text: 'ab' } } });
    const odd = stub({ key: 'k', usr: 'text' });
    writeArchiveSearch('ab', odd.history);
    expect(odd.get()).toEqual({ key: 'k', usr: { archiveSearch: { text: 'ab' } } });
  });

  it('writes nothing for a text the reader refuses', () => {
    const { history, calls } = stub({ key: 'k', usr: null });
    writeArchiveSearch('a', history);
    writeArchiveSearch('x'.repeat(201), history);
    writeArchiveSearch('  ', history);
    expect(calls).toHaveLength(0);
  });

  it('clears only the search, with one replaceState that keeps the rest', () => {
    const { history, calls, get } = stub({
      key: 'k1',
      idx: 3,
      extra: 'kept',
      usr: { other: 'kept', archiveSearch: { text: 'old' } },
    });
    clearArchiveSearch(history);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    expect(get()).toEqual({ key: 'k1', idx: 3, extra: 'kept', usr: { other: 'kept' } });
  });

  it('clears nothing when the entry holds no search', () => {
    for (const state of [null, { key: 'k' }, { key: 'k', usr: null }, { usr: { other: 1 } }]) {
      const { history, calls } = stub(state);
      clearArchiveSearch(history);
      expect(calls, JSON.stringify(state)).toHaveLength(0);
    }
  });
});

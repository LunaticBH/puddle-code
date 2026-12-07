import { describe, expect, it, vi } from 'vitest';
import { keyedStore } from '../../../src/features/chat/composer/keyed-store';
import {
  createPending,
  loadPending,
  storePending,
  type PendingMessage,
} from '../../../src/features/chat/composer/pending';

/**
 * Pending messages and drafts shared by every view in a window (chat-mode
 * C16b review): two chat panes of one session must not overwrite each
 * other's records in session storage.
 */

function storageStub(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  } as Storage;
}

const record = (id: string, text: string) => {
  const made = createPending({
    id,
    text,
    now: 1,
    status: 'waiting_input',
    entries: [],
    atEnd: true,
    newestAt: null,
  });
  if (!made) throw new Error('no record');
  return made;
};

const noStore = () => {};

describe('a store shared by two views', () => {
  it('keeps both panes’ pending messages through a reload', () => {
    const storage = storageStub();
    const store = keyedStore<PendingMessage[]>(
      (key) => loadPending(key, () => storage),
      (key, value) => storePending(key, value, () => storage),
    );
    const paneA = vi.fn();
    const paneB = vi.fn();
    store.subscribe('k', paneA);
    store.subscribe('k', paneB);
    // Pane A sends X, then pane B sends Y.
    store.set('k', [...store.get('k'), record('x', 'X')]);
    store.set('k', [...store.get('k'), record('y', 'Y')]);
    expect(paneA).toHaveBeenCalledTimes(2);
    expect(paneB).toHaveBeenCalledTimes(2);
    expect(loadPending('k', () => storage).map((item) => item.id)).toEqual(['x', 'y']);
  });

  it('returns the same value on repeated reads, and reloads once nothing subscribes', () => {
    const load = vi.fn(() => ['loaded']);
    const store = keyedStore<string[]>(load, noStore);
    expect(store.get('k')).toBe(store.get('k'));
    const leave = store.subscribe('k', () => {});
    store.set('k', ['changed']);
    expect(store.get('k')).toEqual(['changed']);
    leave();
    expect(store.get('k')).toEqual(['loaded']);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('tells only the listeners of the changed key', () => {
    const store = keyedStore<string>(() => '', noStore);
    const one = vi.fn();
    const other = vi.fn();
    store.subscribe('one', one);
    store.subscribe('other', other);
    store.set('one', 'text');
    expect(one).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });
});

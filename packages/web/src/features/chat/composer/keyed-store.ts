/**
 * One value per storage key, shared by every view in the window (chat-mode
 * C16b review). Two chat panes of one session, or a chat and a phone
 * composer, read and write the same pending list and draft instead of each
 * holding its own copy and overwriting the other's in session storage.
 *
 * A key is loaded from storage on its first read and written through on
 * every change. Its cached copy is dropped once its last subscriber leaves,
 * so the cache holds only keys on screen, and the next read loads it again.
 */
export interface KeyedStore<T> {
  get(key: string): T;
  set(key: string, value: T): void;
  subscribe(key: string, listener: () => void): () => void;
}

export function keyedStore<T>(
  load: (key: string) => T,
  store: (key: string, value: T) => void,
): KeyedStore<T> {
  const values = new Map<string, T>();
  const listeners = new Map<string, Set<() => void>>();
  return {
    get(key) {
      if (values.has(key)) return values.get(key) as T;
      // Cached even before the first subscriber: React reads a snapshot before
      // it subscribes, and two reads must return the same value.
      const value = load(key);
      values.set(key, value);
      return value;
    },
    set(key, value) {
      values.set(key, value);
      store(key, value);
      for (const listener of [...(listeners.get(key) ?? [])]) listener();
    },
    subscribe(key, listener) {
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        const current = listeners.get(key);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) {
          listeners.delete(key);
          values.delete(key);
        }
      };
    },
  };
}

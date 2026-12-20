import { describe, expect, it } from 'vitest';
import {
  MEMORY_DRAFT_LIMIT,
  MEMORY_DRAFTS_STORAGE_KEY,
  MemoryDrafts,
  memoryDraftKey,
  memoryDrafts,
  type DraftStorage,
} from '../../src/features/project-memory/draft-store';

const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

/** A Map-backed storage that records every write and can refuse writes. */
function storage(initial?: string) {
  const map = new Map<string, string>();
  if (initial !== undefined) map.set(MEMORY_DRAFTS_STORAGE_KEY, initial);
  const writes: string[] = [];
  const removals: string[] = [];
  let refuse: (value: string) => boolean = () => false;
  const store: DraftStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      writes.push(value);
      if (refuse(value)) throw new DOMException('quota', 'QuotaExceededError');
      map.set(key, value);
    },
    removeItem: (key) => {
      removals.push(key);
      map.delete(key);
    },
  };
  return {
    store,
    writes,
    removals,
    stored: () => map.get(MEMORY_DRAFTS_STORAGE_KEY) ?? null,
    parsed: () => JSON.parse(map.get(MEMORY_DRAFTS_STORAGE_KEY) ?? 'null'),
    refuseWhen: (rule: (value: string) => boolean) => {
      refuse = rule;
    },
  };
}

/** A stand-in for `addEventListener` that holds the pagehide listener. */
function listener() {
  let held: (() => void) | null = null;
  let added = 0;
  let removed = 0;
  return {
    listen: (type: 'pagehide', fn: () => void) => {
      expect(type).toBe('pagehide');
      held = fn;
      added += 1;
      return () => {
        held = null;
        removed += 1;
      };
    },
    fire: () => held?.(),
    get held() {
      return held !== null;
    },
    get added() {
      return added;
    },
    get removed() {
      return removed;
    },
  };
}

function setup(initial?: string) {
  const s = storage(initial);
  const l = listener();
  const drafts = new MemoryDrafts({ storage: s.store, listen: l.listen });
  return { s, l, drafts };
}

const key = (name: string) => memoryDraftKey('scope', 'p1', '00000000c2', 'place', name);

describe('memoryDraftKey', () => {
  it('joins the five parts with NUL', () => {
    expect(key('MEMORY.md')).toBe('scope\u0000p1\u000000000000c2\u0000place\u0000MEMORY.md');
  });

  it('keeps keys that differ only in scope or profile apart', () => {
    const { drafts } = setup();
    const a = memoryDraftKey('host-a', 'p1', 'x', 'place', 'MEMORY.md');
    const b = memoryDraftKey('host-b', 'p1', 'x', 'place', 'MEMORY.md');
    const c = memoryDraftKey('host-a', 'p2', 'x', 'place', 'MEMORY.md');
    drafts.put(a, { baseSha: SHA, text: 'a', at: 1 });
    drafts.put(b, { baseSha: SHA, text: 'b', at: 2 });
    drafts.put(c, { baseSha: SHA, text: 'c', at: 3 });
    expect(drafts.keys()).toHaveLength(3);
    expect(drafts.get(a)?.text).toBe('a');
    expect(drafts.get(b)?.text).toBe('b');
    expect(drafts.get(c)?.text).toBe('c');
  });
});

describe('MemoryDrafts', () => {
  it('puts, gets, removes and lists keys', () => {
    const { drafts } = setup();
    expect(drafts.get(key('a'))).toBeNull();
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    expect(drafts.get(key('a'))).toEqual({ baseSha: SHA, text: 'one', at: 1 });
    expect(drafts.keys()).toEqual([key('a')]);
    drafts.remove(key('a'));
    expect(drafts.get(key('a'))).toBeNull();
    expect(drafts.keys()).toEqual([]);
  });

  it('notifies once for a key added and once for a key removed', () => {
    const { drafts } = setup();
    let heard = 0;
    drafts.subscribe(() => (heard += 1));
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    expect(heard).toBe(1);
    drafts.remove(key('a'));
    expect(heard).toBe(2);
    drafts.remove(key('a'));
    expect(heard).toBe(2);
  });

  it('notifies nothing, keeps keys() and writes nothing over 100 puts to one key', () => {
    const { s, drafts } = setup();
    drafts.put(key('a'), { baseSha: SHA, text: 'start', at: 0 });
    const keys = drafts.keys();
    expect(Object.isFrozen(keys)).toBe(true);
    let heard = 0;
    drafts.subscribe(() => (heard += 1));
    for (let i = 1; i <= 100; i++) drafts.put(key('a'), { baseSha: SHA, text: `t${i}`, at: i });
    expect(heard).toBe(0);
    expect(drafts.keys()).toBe(keys);
    expect(s.writes).toEqual([]);
    expect(drafts.get(key('a'))?.text).toBe('t100');
  });

  it('stops notifying a listener once it unsubscribes', () => {
    const { drafts } = setup();
    let heard = 0;
    const stop = drafts.subscribe(() => (heard += 1));
    stop();
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    expect(heard).toBe(0);
  });

  it('drops the oldest draft by time for the seventeenth, and from storage too', () => {
    const { s, drafts } = setup();
    expect(MEMORY_DRAFT_LIMIT).toBe(16);
    // Times out of insertion order, so the oldest is not the first put.
    for (let i = 0; i < 16; i++)
      drafts.put(key(`f${i}`), { baseSha: SHA, text: `t${i}`, at: i === 5 ? -1 : 100 + i });
    drafts.flush();
    drafts.put(key('f16'), { baseSha: SHA, text: 't16', at: 200 });
    expect(drafts.keys()).toHaveLength(16);
    expect(drafts.get(key('f5'))).toBeNull();
    expect(drafts.get(key('f16'))?.text).toBe('t16');
    expect(s.stored()).not.toContain('"t5"');
  });

  it('flushes every draft newest first as version 1', () => {
    const { s, l, drafts } = setup();
    drafts.put(key('a'), { baseSha: SHA, text: 'old', at: 1 });
    drafts.put(key('b'), { baseSha: SHA2, text: 'new', at: 2 });
    l.fire();
    expect(s.parsed()).toEqual({
      v: 1,
      drafts: [
        { key: key('b'), baseSha: SHA2, text: 'new', at: 2 },
        { key: key('a'), baseSha: SHA, text: 'old', at: 1 },
      ],
    });
  });

  it('keeps the newest drafts that fit when the first write is refused', () => {
    const { s, drafts } = setup();
    drafts.put(key('a'), { baseSha: SHA, text: 'oldest', at: 1 });
    drafts.put(key('b'), { baseSha: SHA, text: 'middle', at: 2 });
    drafts.put(key('c'), { baseSha: SHA, text: 'newest', at: 3 });
    let tries = 0;
    s.refuseWhen(() => ++tries === 1);
    drafts.flush();
    expect(s.writes).toHaveLength(2);
    expect(s.parsed().drafts.map((d: { text: string }) => d.text)).toEqual(['newest', 'middle']);
  });

  it('ends with the key removed and no throw when every write is refused', () => {
    const { s, drafts } = setup(JSON.stringify({ v: 1, drafts: [] }));
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    drafts.put(key('b'), { baseSha: SHA, text: 'two', at: 2 });
    s.refuseWhen(() => true);
    expect(() => drafts.flush()).not.toThrow();
    expect(s.writes).toHaveLength(2);
    expect(s.stored()).toBeNull();
  });

  it('removes the key when it holds no draft', () => {
    const { s, drafts } = setup(JSON.stringify({ v: 1, drafts: [] }));
    drafts.flush();
    expect(s.stored()).toBeNull();
    expect(s.writes).toEqual([]);
  });

  it('never throws when the storage itself throws on every call', () => {
    const throwing: DraftStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    const l = listener();
    const drafts = new MemoryDrafts({ storage: throwing, listen: l.listen });
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    expect(() => drafts.flush()).not.toThrow();
    expect(() => drafts.remove(key('a'))).not.toThrow();
  });

  it('removes a dropped draft from storage at once, with no pagehide', () => {
    const stored = JSON.stringify({
      v: 1,
      drafts: [{ key: key('a'), baseSha: SHA, text: 'kept', at: 5 }],
    });
    const { s, l, drafts } = setup(stored);
    expect(drafts.get(key('a'))?.text).toBe('kept');
    drafts.remove(key('a'));
    expect(s.stored()).toBeNull();
    expect(l.held).toBe(false);
  });

  it('rewrites storage at once when one of two drafts is dropped', () => {
    const { s, drafts } = setup();
    drafts.put(key('a'), { baseSha: SHA, text: 'stays', at: 1 });
    drafts.put(key('b'), { baseSha: SHA, text: 'goes', at: 2 });
    drafts.flush();
    drafts.remove(key('b'));
    expect(s.parsed().drafts.map((d: { text: string }) => d.text)).toEqual(['stays']);
  });

  it('ignores a value that does not parse, whole, and never throws', () => {
    for (const bad of ['{', '"text"', 'null', '[]', JSON.stringify({ v: 2, drafts: [] })]) {
      const { drafts } = setup(bad);
      expect(drafts.keys()).toEqual([]);
    }
  });

  it('ignores a bad entry alone', () => {
    const good = { key: key('good'), baseSha: SHA, text: 'good', at: 1 };
    const stored = JSON.stringify({
      v: 1,
      drafts: [
        good,
        { key: key('upper'), baseSha: 'A'.repeat(64), text: 'x', at: 1 },
        { key: key('short'), baseSha: 'a'.repeat(63), text: 'x', at: 1 },
        { key: key('text'), baseSha: SHA, text: 5, at: 1 },
        { key: key('at'), baseSha: SHA, text: 'x', at: 'now' },
        { key: key('infinite'), baseSha: SHA, text: 'x', at: null },
        { key: 7, baseSha: SHA, text: 'x', at: 1 },
        'not an object',
      ],
    });
    const { drafts } = setup(stored);
    expect(drafts.keys()).toEqual([key('good')]);
    expect(drafts.get(key('good'))).toEqual({ baseSha: SHA, text: 'good', at: 1 });
  });

  it('reads storage once on construction and writes nothing then', () => {
    let reads = 0;
    const s = storage(
      JSON.stringify({ v: 1, drafts: [{ key: key('a'), baseSha: SHA, text: 'one', at: 1 }] }),
    );
    const counting: DraftStorage = {
      ...s.store,
      getItem: (k) => {
        reads += 1;
        return s.store.getItem(k);
      },
    };
    const drafts = new MemoryDrafts({ storage: counting, listen: listener().listen });
    drafts.get(key('a'));
    drafts.keys();
    expect(reads).toBe(1);
    expect(s.writes).toEqual([]);
  });

  it('holds the pagehide listener only while it keeps a draft', () => {
    const { l, drafts } = setup();
    expect(l.held).toBe(false);
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    drafts.put(key('b'), { baseSha: SHA, text: 'two', at: 2 });
    expect(l.held).toBe(true);
    expect(l.added).toBe(1);
    drafts.remove(key('a'));
    expect(l.held).toBe(true);
    drafts.remove(key('b'));
    expect(l.held).toBe(false);
    expect(l.removed).toBe(1);
  });

  it('holds the listener from construction when storage kept a draft', () => {
    const stored = JSON.stringify({
      v: 1,
      drafts: [{ key: key('a'), baseSha: SHA, text: 'kept', at: 5 }],
    });
    const { l } = setup(stored);
    expect(l.held).toBe(true);
  });

  it('removes its listener on dispose and notifies no one after', () => {
    const { l, drafts } = setup();
    let heard = 0;
    drafts.subscribe(() => (heard += 1));
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    drafts.dispose();
    expect(l.held).toBe(false);
    drafts.remove(key('a'));
    expect(heard).toBe(1);
  });

  it('works with no storage at all', () => {
    const l = listener();
    const drafts = new MemoryDrafts({ storage: null, listen: l.listen });
    drafts.put(key('a'), { baseSha: SHA, text: 'one', at: 1 });
    expect(() => drafts.flush()).not.toThrow();
    expect(drafts.get(key('a'))?.text).toBe('one');
  });

  it('has a default instance that runs without a window', () => {
    expect(memoryDrafts.keys()).toEqual([]);
  });
});

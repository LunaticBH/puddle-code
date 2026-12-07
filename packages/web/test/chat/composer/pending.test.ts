import { describe, expect, it } from 'vitest';
import { chatEntry as e, fixtureAt } from '../../../src/dev/preview/chat';
import * as pendingModule from '../../../src/features/chat/composer/pending';
import {
  PENDING_LIMITS,
  createPending,
  loadPending,
  matchPending,
  normaliseMessage,
  observeStatus,
  pendingKey,
  pendingState,
  putBack,
  storePending,
} from '../../../src/features/chat/composer/pending';

/**
 * Pending messages (chat-mode C16b, roadmap 3.8). A sent message leaves the
 * field for a pending bubble, and the stored record keeps it until the
 * matching user entry appears in the transcript. Nothing is ever resent.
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

const history = [
  e.user('u1', 1, 'yes'),
  e.assistant('a1', 2, 'Done.', 'm1'),
  e.user('u2', 3, 'What next?'),
  e.assistant('a2', 4, 'Your call.', 'm2'),
];

/** A message sent while Claude waited, with nothing shown yet. */
const quick = (id: string, text: string) =>
  createPending({ id, text, now: 1, status: 'waiting_input', entries: [] });

describe('normalised matching', () => {
  it('ignores line endings, runs of whitespace and the ends', () => {
    expect(normaliseMessage('  one\r\ntwo   three\t\n')).toBe('one two three');
    expect(normaliseMessage('é')).toBe(normaliseMessage('é'));
  });

  it('matches the user entry that arrives after the send', () => {
    const pending = createPending({
      id: 'p1',
      text: 'Tell me\r\nmore',
      now: 1_000,
      status: 'waiting_input',
      entries: history,
    });
    const later = [...history, e.user('u3', 5, 'Tell me\nmore  ')];
    const result = matchPending([pending], later);
    expect(result.matched).toEqual(['p1']);
    expect(result.pending).toEqual([]);
  });

  it('never matches an entry that was already shown when the message was sent', () => {
    const pending = createPending({
      id: 'p1',
      text: 'yes',
      now: 1_000,
      status: 'waiting_input',
      entries: history,
    });
    expect(matchPending([pending], history).matched).toEqual([]);
    // An older "yes" restored from before the window, written before the send, is not it.
    const restored = [e.user('u0', 0, 'yes', { at: fixtureAt(0) }), ...history];
    expect(matchPending([pending], restored).matched).toEqual([]);
    const later = [...history, e.user('u3', 5, 'yes')];
    expect(matchPending([pending], later).matched).toEqual(['p1']);
  });

  it('gives each entry to one pending message, oldest first', () => {
    const first = createPending({ id: 'p1', text: 'ok', now: 1, status: 'running', entries: [] });
    const second = createPending({ id: 'p2', text: 'ok', now: 2, status: 'running', entries: [] });
    const one = matchPending([first, second], [e.user('u1', 1, 'ok')]);
    expect(one.matched).toEqual(['p1']);
    expect(one.pending.map((item) => item.id)).toEqual(['p2']);
  });

  it('matches a cut entry by its head, and never an assistant or branch entry', () => {
    const long = 'x'.repeat(200);
    const pending = quick('p1', long);
    const cut = e.user('u1', 1, 'x'.repeat(120));
    cut.parts = [{ type: 'text', text: 'x'.repeat(120), bytes: 200, cut: true }];
    expect(matchPending([pending], [cut]).matched).toEqual(['p1']);
    const other = quick('p2', 'hello');
    expect(
      matchPending(
        [other],
        [e.assistant('a1', 1, 'hello', 'm1'), e.user('u2', 2, 'hello', { branch: true })],
      ).matched,
    ).toEqual([]);
  });
});

describe('no resend path', () => {
  it('exposes nothing that writes to a terminal', () => {
    const names = Object.keys(pendingModule);
    expect(names.some((name) => /send|write|retry|resend/i.test(name))).toBe(false);
  });
});

describe('the timeout', () => {
  it('starts only after waiting_input, and a running turn resets it', () => {
    let [pending] = [
      createPending({ id: 'p1', text: 'hi', now: 0, status: 'running', entries: [] }),
    ];
    expect(pending.queued).toBe(true);
    expect(pendingState(pending, 120_000)).toBe('queued');
    [pending] = observeStatus([pending], 'waiting_input', 5_000);
    expect(pendingState(pending, 5_000 + PENDING_LIMITS.overdueMs - 1)).toBe('queued');
    expect(pendingState(pending, 5_000 + PENDING_LIMITS.overdueMs)).toBe('overdue');
    [pending] = observeStatus([pending], 'running', 40_000);
    expect(pendingState(pending, 200_000)).toBe('queued');
    // A second waiting_input keeps the first time it was seen.
    [pending] = observeStatus([pending], 'waiting_input', 50_000);
    [pending] = observeStatus([pending], 'waiting_input', 60_000);
    expect(pending.waitingSince).toBe(50_000);
  });

  it('starts at the send when Claude was already waiting, and on a stopped session', () => {
    const waiting = createPending({
      id: 'p1',
      text: 'hi',
      now: 1_000,
      status: 'waiting_input',
      entries: [],
    });
    expect(waiting.queued).toBe(false);
    expect(pendingState(waiting, 1_000)).toBe('sending');
    expect(pendingState(waiting, 1_000 + PENDING_LIMITS.overdueMs)).toBe('overdue');
    const [stopped] = observeStatus(
      [createPending({ id: 'p2', text: 'hi', now: 0, status: 'running', entries: [] })],
      'exited',
      2_000,
    );
    expect(stopped.waitingSince).toBe(2_000);
  });
});

describe('the stored record', () => {
  it('survives a reload while pending', () => {
    const storage = storageStub();
    const key = pendingKey('session-1', 'agent');
    expect(key).toBe('puddle.chat.pending:session-1:agent');
    const pending = createPending({
      id: 'p1',
      text: 'keep me',
      now: 1_000,
      status: 'waiting_input',
      entries: history,
    });
    storePending(key, [pending], () => storage);
    expect(loadPending(key, () => storage)).toEqual([pending]);
    storePending(key, [], () => storage);
    expect(storage.getItem(key)).toBeNull();
  });

  it('reads a damaged or oversized record as nothing pending, and survives refused storage', () => {
    const storage = storageStub();
    storage.setItem('k', '{"not":"a list"}');
    expect(loadPending('k', () => storage)).toEqual([]);
    storage.setItem('k', 'not json');
    expect(loadPending('k', () => storage)).toEqual([]);
    const refused = () => {
      throw new Error('denied');
    };
    expect(loadPending('k', refused)).toEqual([]);
    expect(() => storePending('k', [], refused)).not.toThrow();
  });

  it('keeps at most the newest bounded set of seen ids', () => {
    const many = Array.from({ length: 50 }, (_, index) => e.user(`u${index}`, index, 'same'));
    const pending = createPending({
      id: 'p1',
      text: 'same',
      now: 1,
      status: 'waiting_input',
      entries: many,
    });
    expect(pending.seen.length).toBeLessThanOrEqual(PENDING_LIMITS.seenIds);
    expect(pending.seen.at(-1)).toBe('u49');
  });
});

describe('Put back in the composer', () => {
  it('restores the text and removes the bubble', () => {
    const pending = quick('p1', 'lost');
    expect(putBack([pending], 'p1', '')).toEqual({ pending: [], draft: 'lost' });
  });

  it('keeps what the field holds now, after the restored text', () => {
    const pending = quick('p1', 'lost');
    expect(putBack([pending], 'p1', 'new words').draft).toBe('lost\n\nnew words');
    expect(putBack([pending], 'other', 'new words')).toEqual({
      pending: [pending],
      draft: 'new words',
    });
  });
});

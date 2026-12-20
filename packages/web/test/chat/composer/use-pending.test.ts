import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatEntry as e } from '../../../src/dev/preview/chat';
import {
  PENDING_LIMITS,
  createPending,
  pendingKey,
  storePending,
  type PendingMessage,
} from '../../../src/features/chat/composer/pending';
import {
  usePendingMessages,
  type PendingMessages,
} from '../../../src/features/chat/composer/use-pending';

/**
 * The same-render rule (F2 review). A bubble whose record the transcript
 * already shows goes in the same render as that record, before any effect
 * stores the match, so a message never shows twice (SPEC "Sending from the
 * chat"). A server render runs the hook's render alone and never its
 * effects, so what it returns is exactly what the first render shows.
 */

// The server renderer asks for a server snapshot, which the browser-only hook
// never passes. Its browser snapshot is the same value here.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      getServer?: () => T,
    ) => actual.useSyncExternalStore(subscribe, get, getServer ?? get),
  };
});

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

beforeEach(() => vi.stubGlobal('sessionStorage', storageStub()));
afterEach(() => vi.unstubAllGlobals());

function bubble(id: string, text: string): PendingMessage {
  const record = createPending({
    id,
    text,
    now: 1,
    status: 'waiting_input',
    entries: [],
    atEnd: true,
    newestAt: null,
  });
  if (!record) throw new Error('no record');
  return record;
}

/** What the hook returns in its first render, with no effect run. */
function firstRender(
  session: string,
  stored: readonly PendingMessage[],
  entries: Parameters<typeof usePendingMessages>[2],
): PendingMessages {
  storePending(pendingKey(session, 'agent'), stored);
  let seen: PendingMessages | null = null;
  function Probe() {
    seen = usePendingMessages(session, 'agent', entries, 'waiting_input');
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (!seen) throw new Error('not rendered');
  return seen;
}

describe('a bubble and its record in one render (F2)', () => {
  it('leaves out a bubble whose command record is shown, before any effect', () => {
    const result = firstRender(
      'same-render-command',
      [bubble('p1', '/cost')],
      [e.command('c1', 2, '/cost', null)],
    );
    expect(result.pending).toEqual([]);
  });

  it('leaves out a plain message whose user record is shown, before any effect', () => {
    const result = firstRender(
      'same-render-plain',
      [bubble('p1', 'What next?')],
      [e.user('u1', 2, 'What next?')],
    );
    expect(result.pending).toEqual([]);
  });

  it('still counts the stored list as full', () => {
    const stored = Array.from({ length: PENDING_LIMITS.count }, (_, index) =>
      bubble(`p${index}`, '/cost'),
    );
    const result = firstRender('same-render-full', stored, [e.command('c1', 2, '/cost', null)]);
    expect(result.pending.map((message) => message.id)).toEqual(
      stored.slice(1).map((message) => message.id),
    );
    expect(result.full).toBe(true);
  });

  it('keeps a bubble with no record', () => {
    const result = firstRender(
      'same-render-none',
      [bubble('p1', '/cost')],
      [e.command('c1', 2, '/model', null)],
    );
    expect(result.pending.map((message) => message.id)).toEqual(['p1']);
  });
});

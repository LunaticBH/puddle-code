import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { HistoryResolveResponse } from '@puddle/shared';
import { ApiError } from '../../../src/lib/transport/api';
import { PAST_CHAT_LINK_LINES } from '../../../src/features/past-chats/links/messages';
import {
  PastChatLinkOpener,
  type PastChatLinkOpenerDeps,
} from '../../../src/features/past-chats/links/opener-core';

// The framework-free opener of links to past chats (memory and history M10c). Stub deps only:
// no DOM, no router and no timer.
const P = '0000000001';
const U = '0b5e7c1a-3f2d-4e6a-9b8c-7d6e5f4a3b2c';
const ARCHIVED = '2d3e4f5a-6b7c-4d8e-9fa0-b1c2d3e4f5a6';
const chatLink = (ref: string, profile = P) => `puddle://chat/${profile}/claude-code/${ref}?m=${U}`;
const CHAT = chatLink('ref-1');
const OTHER = chatLink('ref-2');
const ARCHIVE = `puddle://archive/${P}/${ARCHIVED}`;
const SESSION_ROUTE = '/project/0000000002/session/00000000-0000-4000-8000-0000000000c1';

interface Pending {
  profile: string;
  link: string;
  signal: AbortSignal;
  resolve: (reply: HistoryResolveResponse) => void;
  reject: (error: unknown) => void;
}

function setup(overrides: Partial<PastChatLinkOpenerDeps> = {}) {
  const requests: Pending[] = [];
  const navigations: { path: string; state: unknown }[] = [];
  const place = { key: 'k1', path: '/project/0000000002', home: null as string | null };
  let profile: string | null = P;
  const deps: PastChatLinkOpenerDeps = {
    profile: () => profile,
    locationKey: () => place.key,
    pathname: () => place.path,
    home: () => place.home,
    resolve: (asked, link, signal) =>
      new Promise((resolve, reject) => {
        requests.push({ profile: asked, link, signal, resolve, reject });
      }),
    navigate: (path, state) => {
      navigations.push({ path, state });
    },
    ...overrides,
  };
  const opener = new PastChatLinkOpener(deps);
  return {
    opener,
    requests,
    navigations,
    place,
    setProfile: (next: string | null) => {
      profile = next;
    },
  };
}

/** Lets the reply's promise callbacks run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const target = (value: object): HistoryResolveResponse =>
  ({ result: 'target', target: value }) as HistoryResolveResponse;

afterEach(() => {
  vi.useRealTimers();
});

describe('PastChatLinkOpener', () => {
  it('words every line as the brief writes it, frozen', () => {
    expect(PAST_CHAT_LINK_LINES).toEqual({
      looking: 'Looking for that message…',
      busy: 'Puddle is busy with its history. Click the link again in a moment.',
      unavailable: 'That chat cannot be read just now.',
      moved: 'Puddle cannot find that message in the chat now.',
      openConversation: 'Open the conversation',
      failed: 'Puddle could not look up that link.',
      otherProfile: 'This link is for another profile, so it was not opened.',
      copyLink: 'Copy link',
      copied: 'Link copied.',
      copyFailed: 'Could not copy the link. Allow clipboard access and try again.',
      nothingToCopy: 'None of the messages from you or Claude shown here can be linked to.',
    });
    expect(Object.isFrozen(PAST_CHAT_LINK_LINES)).toBe(true);
  });

  it('sets looking before the resolver answers, and sends one request per click', () => {
    const { opener, requests } = setup();
    opener.open('a', CHAT);
    expect(opener.statusOf('a')).toEqual({ kind: 'looking', link: CHAT });
    expect(Object.isFrozen(opener.statusOf('a'))).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ profile: P, link: CHAT });
    opener.open('a', CHAT);
    opener.open('b', CHAT);
    expect(requests).toHaveLength(1);
    expect(opener.statusOf('b')).toBeNull();
  });

  it('opens a session target once, with exactly its reveal', async () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', CHAT);
    requests[0]!.resolve(
      target({ kind: 'session', project: '0000000002', session: 'c1', cursor: 'l20' }),
    );
    await settle();
    expect(navigations).toEqual([
      {
        path: '/project/0000000002/session/c1',
        state: { chatReveal: { session: 'c1', cursor: 'l20' } },
      },
    ]);
    expect(opener.statusOf('a')).toBeNull();
  });

  it('opens a conversation target once, with exactly its reveal', async () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', CHAT);
    requests[0]!.resolve(
      target({ kind: 'conversation', agent: 'claude-code', ref: 'ref-1', cursor: 'l50' }),
    );
    await settle();
    expect(navigations).toEqual([
      { path: '/conversation/claude-code/ref-1', state: { conversationReveal: 'l50' } },
    ]);
    expect(opener.statusOf('a')).toBeNull();
  });

  it('says failed for a conversation target whose path the view refuses', async () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', CHAT);
    requests[0]!.resolve(
      target({ kind: 'conversation', agent: 'claude-code', ref: '..', cursor: 'l50' }),
    );
    await settle();
    expect(navigations).toEqual([]);
    expect(opener.statusOf('a')).toEqual({ kind: 'failed', link: CHAT });
  });

  it('opens an archive target from the resolver as an archive link', async () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', CHAT);
    requests[0]!.resolve(target({ kind: 'archive', uuid: ARCHIVED, message: 7 }));
    opener.open('b', OTHER);
    requests[1]!.resolve(target({ kind: 'archive', uuid: ARCHIVED, message: null }));
    await settle();
    // The first reply came for a request the second click aborted.
    expect(navigations).toEqual([{ path: `/archive/${ARCHIVED}`, state: undefined }]);
  });

  it('opens an archive link at once, with and without a message, asking nothing', () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', `${ARCHIVE}?m=12`);
    opener.open('a', ARCHIVE);
    expect(requests).toEqual([]);
    expect(navigations).toEqual([
      { path: `/archive/${ARCHIVED}`, state: { archiveReveal: 12 } },
      { path: `/archive/${ARCHIVED}`, state: undefined },
    ]);
    expect(opener.statusOf('a')).toBeNull();
  });

  it('maps moved and every error to its line, never to moved', async () => {
    const cases: [unknown, string][] = [
      [new ApiError(503, 'history_busy', 'busy'), 'busy'],
      [new ApiError(503, 'history_unavailable', 'unavailable'), 'unavailable'],
      [new ApiError(503, 'host_maintenance', 'paused'), 'failed'],
      [new ApiError(400, 'invalid_request', 'refused'), 'failed'],
      [new ApiError(404, 'not_found', 'gone'), 'failed'],
      [new ApiError(409, 'conflict', 'conflict'), 'failed'],
      [new ApiError(500, 'internal', 'broken'), 'failed'],
      [new ApiError(503, 'something_else', 'other'), 'failed'],
      [new ZodError([]), 'failed'],
      [new TypeError('Failed to fetch'), 'failed'],
      ['a string', 'failed'],
    ];
    for (const [error, kind] of cases) {
      const { opener, requests, navigations } = setup();
      opener.open('a', CHAT);
      requests[0]!.reject(error);
      await settle();
      expect(opener.statusOf('a'), String(error)).toEqual({ kind, link: CHAT });
      expect(navigations).toEqual([]);
    }
    const { opener, requests } = setup();
    opener.open('a', CHAT);
    requests[0]!.resolve({ result: 'moved' });
    await settle();
    expect(opener.statusOf('a')).toEqual({ kind: 'moved', link: CHAT });
  });

  it('counts a resolver that throws at once as failed', async () => {
    const { opener } = setup({
      resolve: () => {
        throw new TypeError('no transport');
      },
    });
    opener.open('a', CHAT);
    await settle();
    expect(opener.statusOf('a')).toEqual({ kind: 'failed', link: CHAT });
  });

  it('opens the conversation from the moved line, with no state', async () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', chatLink('preview-moved'));
    requests[0]!.resolve({ result: 'moved' });
    await settle();
    opener.openConversation('a');
    expect(navigations).toEqual([
      { path: '/conversation/claude-code/preview-moved', state: undefined },
    ]);
    expect(opener.statusOf('a')).toBeNull();
  });

  it('opens nothing from openConversation without a moved line', () => {
    const { opener, navigations } = setup();
    opener.openConversation('a');
    opener.open('a', CHAT);
    opener.openConversation('b');
    expect(navigations).toEqual([]);
  });

  it('asks nothing for a refused text, with no profile or for another profile', () => {
    const { opener, requests, navigations, setProfile } = setup();
    for (const text of ['', 'puddle://chat/x', `${CHAT}#x`, `javascript:window.__hostile=7`])
      opener.open('a', text);
    expect(opener.statusOf('a')).toBeNull();
    setProfile(null);
    opener.open('a', CHAT);
    expect(opener.statusOf('a')).toBeNull();
    setProfile(P);
    const elsewhere = chatLink('ref-1', '0000000009');
    opener.open('a', elsewhere);
    expect(opener.statusOf('a')).toEqual({ kind: 'otherProfile', link: elsewhere });
    expect(requests).toEqual([]);
    expect(navigations).toEqual([]);
  });

  it('aborts a lookup and clears its line for a different link, which then asks', async () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', CHAT);
    opener.open('b', OTHER);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.signal.aborted).toBe(true);
    expect(opener.statusOf('a')).toBeNull();
    expect(opener.statusOf('b')).toEqual({ kind: 'looking', link: OTHER });
    requests[0]!.resolve(
      target({ kind: 'session', project: '0000000002', session: 'c1', cursor: 'l20' }),
    );
    await settle();
    expect(navigations).toEqual([]);
  });

  it('aborts a lookup for an archive link or another profile, and its late reply does nothing', async () => {
    for (const second of [ARCHIVE, chatLink('ref-1', '0000000009')]) {
      const { opener, requests, navigations } = setup();
      opener.open('a', CHAT);
      opener.open('b', second);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.signal.aborted).toBe(true);
      expect(opener.statusOf('a')).toBeNull();
      requests[0]!.resolve(
        target({ kind: 'session', project: '0000000002', session: 'c1', cursor: 'l20' }),
      );
      await settle();
      expect(navigations.filter((entry) => entry.path.startsWith('/project'))).toEqual([]);
    }
  });

  it('clears the line and navigates nothing once the owner moved on', async () => {
    const { opener, requests, navigations, place } = setup();
    opener.open('a', CHAT);
    place.key = 'k2';
    place.path = '/project/0000000002/session/other';
    requests[0]!.resolve(
      target({ kind: 'session', project: '0000000002', session: 'c1', cursor: 'l20' }),
    );
    await settle();
    expect(navigations).toEqual([]);
    expect(opener.statusOf('a')).toBeNull();
    // An error after moving on shows no line either.
    opener.open('a', OTHER);
    place.key = 'k3';
    requests[1]!.reject(new ApiError(503, 'history_busy', 'busy'));
    await settle();
    expect(opener.statusOf('a')).toBeNull();
  });

  it("navigates once when the location moved to the view's own route", async () => {
    // A mousedown in a pane that is not active pushes its own session route, which in a
    // desktop window lands after the click.
    const { opener, requests, navigations, place } = setup();
    place.home = SESSION_ROUTE;
    opener.open('a', CHAT);
    place.key = 'k2';
    place.path = SESSION_ROUTE;
    requests[0]!.resolve(
      target({ kind: 'session', project: '0000000002', session: 'c9', cursor: 'l20' }),
    );
    await settle();
    expect(navigations).toEqual([
      {
        path: '/project/0000000002/session/c9',
        state: { chatReveal: { session: 'c9', cursor: 'l20' } },
      },
    ]);
  });

  it('notifies only the changed owners, keeps one status object and drops empty listener sets', () => {
    const { opener } = setup();
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    const offA = opener.subscribe('a', a);
    const offB = opener.subscribe('b', b);
    const offC = opener.subscribe('c', c);
    opener.open('a', CHAT);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    const first = opener.statusOf('a');
    expect(opener.statusOf('a')).toBe(first);
    opener.open('b', chatLink('ref-1', '0000000009'));
    // The line moved from a to b: a is told it cleared, b is told of its line, c hears nothing.
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(1);
    expect(c).not.toHaveBeenCalled();
    expect(opener.statusOf('a')).toBeNull();
    offA();
    offB();
    offC();
    expect(opener.listenerOwners()).toEqual([]);
    const again = opener.subscribe('a', a);
    expect(opener.listenerOwners()).toEqual(['a']);
    again();
    expect(opener.listenerOwners()).toEqual([]);
  });

  it('release aborts its owner only, and its late reply does nothing', async () => {
    const { opener, requests, navigations } = setup();
    opener.open('a', CHAT);
    opener.release('b');
    expect(requests[0]!.signal.aborted).toBe(false);
    opener.release('a');
    expect(requests[0]!.signal.aborted).toBe(true);
    expect(opener.statusOf('a')).toBeNull();
    requests[0]!.resolve(
      target({ kind: 'session', project: '0000000002', session: 'c1', cursor: 'l20' }),
    );
    await settle();
    expect(navigations).toEqual([]);
    // A line that is not looking clears too.
    opener.open('a', chatLink('ref-1', '0000000009'));
    opener.release('a');
    expect(opener.statusOf('a')).toBeNull();
  });

  it('dispose aborts and clears everything, and later calls do nothing', async () => {
    const { opener, requests, navigations } = setup();
    const listener = vi.fn();
    opener.subscribe('a', listener);
    opener.open('a', CHAT);
    opener.dispose();
    expect(requests[0]!.signal.aborted).toBe(true);
    expect(opener.statusOf('a')).toBeNull();
    requests[0]!.resolve({ result: 'moved' });
    await settle();
    opener.open('a', OTHER);
    opener.open('a', ARCHIVE);
    expect(requests).toHaveLength(1);
    expect(navigations).toEqual([]);
    expect(opener.statusOf('a')).toBeNull();
    expect(opener.listenerOwners()).toEqual([]);
  });

  it('starts no timer', async () => {
    vi.useFakeTimers();
    const { opener, requests } = setup();
    opener.open('a', CHAT);
    expect(vi.getTimerCount()).toBe(0);
    requests[0]!.reject(new ApiError(503, 'history_busy', 'busy'));
    await Promise.resolve();
    await Promise.resolve();
    expect(opener.statusOf('a')?.kind).toBe('busy');
    expect(vi.getTimerCount()).toBe(0);
    opener.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { transcriptPageQuerySchema } from '@puddle/shared';
import { transcriptPage } from '../../src/dev/preview/chat';
import type { TranscriptHintHandlers } from '../../src/features/chat/state/live';
import {
  acquireChatStore,
  followChatTranscript,
  releaseChatStore,
  transcriptPagePath,
} from '../../src/features/chat/queries';

describe('chat queries', () => {
  it('builds only the query keys the daemon accepts', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    for (const query of [
      { limit: 100 },
      { before: 'abc', limit: 50 },
      { after: 'x_y-z', limit: 1 },
    ]) {
      const path = transcriptPagePath(id, query);
      expect(path.startsWith(`/api/sessions/${id}/transcript?`)).toBe(true);
      const search = new URL(path, 'http://host').searchParams;
      const parsed = transcriptPageQuerySchema.safeParse(Object.fromEntries(search));
      expect(parsed.success).toBe(true);
      expect([...search.keys()].sort()).toEqual(Object.keys(query).sort());
    }
  });

  it('shares one store per session and disposes it after the last release', async () => {
    let calls = 0;
    const fetchPage = async () => {
      calls += 1;
      return transcriptPage([]);
    };
    const first = acquireChatStore('session-a', fetchPage);
    const second = acquireChatStore('session-a', fetchPage);
    expect(second).toBe(first);
    await first.ensureLoaded();
    await second.ensureLoaded();
    expect(calls).toBe(1);
    releaseChatStore('session-a');
    await first.pullNewer();
    expect(calls).toBe(2);
    releaseChatStore('session-a');
    // Disposed: no further requests, and a new acquire gets a fresh store.
    await first.pullNewer();
    expect(calls).toBe(2);
    const third = acquireChatStore('session-a', fetchPage);
    expect(third).not.toBe(first);
    releaseChatStore('session-a');
  });
});

describe('live chat hints', () => {
  it('follows a session once however many panes show it', async () => {
    const subscribed: string[] = [];
    const released: string[] = [];
    const source = {
      subscribeTranscript: (session: string) => {
        subscribed.push(session);
        return () => released.push(session);
      },
    };
    const store = acquireChatStore('session-live', async () => transcriptPage([]));
    const first = followChatTranscript('session-live', store, source);
    const second = followChatTranscript('session-live', store, source);
    expect(subscribed).toEqual(['session-live']);
    first();
    first();
    expect(released).toEqual([]);
    second();
    expect(released).toEqual(['session-live']);
    // Following again subscribes again.
    followChatTranscript('session-live', store, source)();
    expect(subscribed).toEqual(['session-live', 'session-live']);
    releaseChatStore('session-live');
  });

  it('tells every pane whether the shared subscription is followed', () => {
    const held: { handlers: TranscriptHintHandlers | null } = { handlers: null };
    const source = {
      subscribeTranscript: (_session: string, given: TranscriptHintHandlers) => {
        held.handlers = given;
        return () => undefined;
      },
    };
    const store = acquireChatStore('session-state', async () => transcriptPage([]));
    const one: boolean[] = [];
    const two: boolean[] = [];
    const releaseOne = followChatTranscript('session-state', store, source, (f) => one.push(f));
    held.handlers!.onSubscribed?.();
    // A pane joining later hears the current state at once.
    const releaseTwo = followChatTranscript('session-state', store, source, (f) => two.push(f));
    held.handlers!.onUnavailable?.();
    expect(one).toEqual([false, true, false]);
    expect(two).toEqual([true, false]);
    releaseOne();
    held.handlers!.onSubscribed?.();
    expect(one).toEqual([false, true, false]);
    expect(two).toEqual([true, false, true]);
    releaseTwo();
    releaseChatStore('session-state');
  });
});

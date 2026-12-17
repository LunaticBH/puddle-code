import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  transcriptPageSchema,
  type TranscriptEntry,
  type TranscriptPageResponse,
  type TranscriptResetReason,
} from '@puddle/shared';
import { chatEntry as e, previewTranscriptReply } from '../../src/dev/preview/chat';
import { ChatStore, type ChatPageQuery } from '../../src/features/chat/state/chat-store';
import {
  followTranscript,
  pullsOnStatusChange,
  type TranscriptHintHandlers,
  type TranscriptHintSource,
} from '../../src/features/chat/state/live';

/**
 * Live chat (chat-mode C11): the transcript's WS hints drive the chat store.
 * A change pulls `after=<newer>` once, a reset reloads the newest page, and a
 * subscription sent again after a reconnect catches up with one pull.
 */

function fakeDaemon(initial: TranscriptEntry[]) {
  const daemon = {
    entries: [...initial],
    calls: [] as ChatPageQuery[],
    /** Runs once, right after the next page was read. */
    afterRead: null as (() => void) | null,
    async fetchPage(query: ChatPageQuery): Promise<TranscriptPageResponse> {
      daemon.calls.push(query);
      const search = new URLSearchParams();
      if (query.before) search.set('before', query.before);
      if (query.after) search.set('after', query.after);
      search.set('limit', String(query.limit));
      const response = previewTranscriptReply(daemon.entries, search);
      const after = daemon.afterRead;
      daemon.afterRead = null;
      after?.();
      const body = await response.json();
      if (!response.ok)
        throw Object.assign(new Error('refused'), {
          status: response.status,
          code: body.error.code,
        });
      return transcriptPageSchema.parse({ ...body, agent_session_ref: 'preview-ref' });
    },
  };
  return daemon;
}

function conversation(count: number, start = 0): TranscriptEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const line = start + index;
    return line % 2 === 0
      ? e.user(`u${line}`, line, `Question ${line}`)
      : e.assistant(`a${line}`, line, `Answer ${line}`, `m${line}`);
  });
}

/** A hint source the test drives by hand. */
function fakeSource() {
  const handlers = new Map<string, TranscriptHintHandlers>();
  const source: TranscriptHintSource & {
    handlers: typeof handlers;
    released: string[];
  } = {
    handlers,
    released: [],
    subscribeTranscript(session, given) {
      handlers.set(session, given);
      return () => {
        source.released.push(session);
        handlers.delete(session);
      };
    },
  };
  return source;
}

const ids = (chat: ChatStore) => chat.getSnapshot().entries.map((entry) => entry.id);

describe('live chat transcript', () => {
  it('pulls newer entries once per change hint', async () => {
    const daemon = fakeDaemon(conversation(4));
    const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
    const source = fakeSource();
    const release = followTranscript(chat, 'session-1', source);
    await chat.ensureLoaded();
    expect(daemon.calls).toEqual([{ limit: 10 }]);
    daemon.entries.push(...conversation(2, 4));
    source.handlers.get('session-1')!.onChanged();
    await chat.idle();
    expect(daemon.calls).toHaveLength(2);
    expect(daemon.calls[1]).toMatchObject({ after: expect.any(String) });
    expect(ids(chat)).toEqual(['u0', 'a1', 'u2', 'a3', 'u4', 'a5']);
    release();
    expect(source.released).toEqual(['session-1']);
    chat.dispose();
  });

  it.each<TranscriptResetReason>(['truncated', 'replaced', 'missing'])(
    'reloads the newest page on a %s reset',
    async (reason) => {
      const daemon = fakeDaemon(conversation(4));
      const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
      const source = fakeSource();
      followTranscript(chat, 'session-1', source);
      await chat.ensureLoaded();
      // The file was rewritten: what was shown no longer holds.
      daemon.entries = conversation(3, 100);
      source.handlers.get('session-1')!.onReset(reason);
      await chat.idle();
      expect(daemon.calls.at(-1)).toEqual({ limit: 10 });
      expect(ids(chat)).toEqual(['u100', 'a101', 'u102']);
      chat.dispose();
    },
  );

  it('hands a reset to the store as a reset, never as the owner asking for the newest page', async () => {
    const daemon = fakeDaemon(conversation(4));
    const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
    const source = fakeSource();
    followTranscript(chat, 'session-1', source);
    await chat.ensureLoaded();
    const reset = vi.spyOn(chat, 'reset');
    const loadNewest = vi.spyOn(chat, 'loadNewest');
    source.handlers.get('session-1')!.onReset('replaced');
    expect(reset).toHaveBeenCalledTimes(1);
    expect(loadNewest).not.toHaveBeenCalled();
    await chat.idle();
    chat.dispose();
  });

  it('catches up once the first page is shown when subscribed while it loads', async () => {
    const daemon = fakeDaemon(conversation(2));
    const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
    const source = fakeSource();
    followTranscript(chat, 'session-1', source);
    // Subscribed while the first page is still loading. Claude writes its last
    // lines after that page was read and before the follower's first pass,
    // which takes them as its baseline and sends no hint for them.
    daemon.afterRead = () => daemon.entries.push(...conversation(2, 2));
    const loading = chat.ensureLoaded();
    source.handlers.get('session-1')!.onSubscribed?.();
    await loading;
    await vi.waitFor(() => expect(daemon.calls).toHaveLength(2));
    await chat.idle();
    expect(daemon.calls[1]).toMatchObject({ after: expect.any(String) });
    expect(ids(chat)).toEqual(['u0', 'a1', 'u2', 'a3']);
    // Only once: later snapshots ask nothing more.
    chat.setReading('older');
    chat.setReading('newest');
    await chat.idle();
    expect(daemon.calls).toHaveLength(2);
    chat.dispose();
  });

  it('asks nothing after release when subscribed before the first page', async () => {
    const daemon = fakeDaemon(conversation(2));
    const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
    const source = fakeSource();
    const release = followTranscript(chat, 'session-1', source);
    source.handlers.get('session-1')!.onSubscribed?.();
    release();
    await chat.ensureLoaded();
    await chat.idle();
    expect(daemon.calls).toEqual([{ limit: 10 }]);
    chat.dispose();
  });

  it('reports whether the transcript is followed, from confirmation to refusal', async () => {
    const daemon = fakeDaemon(conversation(2));
    const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
    const source = fakeSource();
    const following: boolean[] = [];
    followTranscript(chat, 'session-1', source, (value) => following.push(value));
    await chat.ensureLoaded();
    expect(following).toEqual([]);
    source.handlers.get('session-1')!.onSubscribed?.();
    source.handlers.get('session-1')!.onUnavailable?.();
    expect(following).toEqual([true, false]);
    chat.dispose();
  });

  it('catches up with one pull when subscribed again', async () => {
    const daemon = fakeDaemon(conversation(2));
    const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
    const source = fakeSource();
    followTranscript(chat, 'session-1', source);
    await chat.ensureLoaded();
    await chat.idle();
    expect(daemon.calls).toEqual([{ limit: 10 }]);
    daemon.entries.push(...conversation(2, 2));
    source.handlers.get('session-1')!.onSubscribed?.();
    await chat.idle();
    expect(daemon.calls).toHaveLength(2);
    expect(daemon.calls[1]).toMatchObject({ after: expect.any(String) });
    expect(ids(chat)).toEqual(['u0', 'a1', 'u2', 'a3']);
    chat.dispose();
  });
});

describe('pulls from the status stream beside live hints', () => {
  const at = (status: string, activity: string | null, ref: string | null) => ({
    status,
    activity,
    ref,
  });

  it('pulls on a status or agent session ref change whether followed or not', () => {
    for (const following of [true, false]) {
      expect(pullsOnStatusChange(at('idle', 'a', 'r'), at('running', 'a', 'r'), following)).toBe(
        true,
      );
      expect(pullsOnStatusChange(at('idle', 'a', 'r'), at('idle', 'a', 's'), following)).toBe(true);
      expect(pullsOnStatusChange(at('idle', 'a', 'r'), at('idle', 'a', 'r'), following)).toBe(
        false,
      );
    }
  });

  it('pulls on activity only while the transcript is not followed', () => {
    // Refused, still waiting for its reply or queued: the activity is the only hint.
    expect(pullsOnStatusChange(at('running', 'a', 'r'), at('running', 'b', 'r'), false)).toBe(true);
    expect(pullsOnStatusChange(at('running', 'a', 'r'), at('running', 'b', 'r'), true)).toBe(false);
  });
});

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  listeners = new Map<string, Array<(evt: unknown) => void>>();
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type: string, fn: (evt: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.emit('close', {});
  }
  emit(type: string, evt: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(evt);
  }
  receive(message: unknown) {
    this.emit('message', { data: JSON.stringify(message) });
  }
  get messages(): Array<{ t: string } & Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw));
  }
}

describe('live chat through the WebSocket manager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    });
    vi.stubGlobal('window', { location: { protocol: 'http:', host: '127.0.0.1:7433' } });
    vi.stubGlobal('WebSocket', FakeWebSocket);
    localStorage.setItem('puddle.browser-authorisation', 'test-token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('re-sends the subscription after a 1012 close and catches up with one after pull', async () => {
    vi.resetModules();
    const { WsManager } = await import('../../src/lib/transport/ws');
    const ws = new WsManager();
    const daemon = fakeDaemon(conversation(2));
    const chat = new ChatStore({ fetchPage: (query) => daemon.fetchPage(query), pageLimit: 10 });
    followTranscript(chat, 'session-1', ws);
    const first = FakeWebSocket.instances[0]!;
    first.emit('open', {});
    first.receive({ t: 'authenticated' });
    expect(first.messages).toContainEqual({ t: 'subscribe-transcript', session: 'session-1' });
    first.receive({ t: 'transcript-subscribed', session: 'session-1' });
    await chat.ensureLoaded();
    await chat.idle();
    // The first page, then one catch-up once it showed.
    expect(daemon.calls).toHaveLength(2);
    const before = daemon.calls.length;

    // The gateway closes the socket when a runtime terminal changes (resume).
    first.emit('close', { code: 1012, reason: 'runtime_terminal_changed' });
    daemon.entries.push(...conversation(2, 2));
    await vi.advanceTimersByTimeAsync(500);
    const second = FakeWebSocket.instances[1]!;
    expect(second).toBeDefined();
    second.emit('open', {});
    second.receive({ t: 'authenticated' });
    expect(second.messages).toContainEqual({ t: 'subscribe-transcript', session: 'session-1' });
    // Nothing is pulled until the daemon confirms: only then are hints certain again.
    await vi.advanceTimersByTimeAsync(0);
    expect(daemon.calls).toHaveLength(before);
    second.receive({ t: 'transcript-subscribed', session: 'session-1' });
    await vi.waitFor(() => expect(daemon.calls).toHaveLength(before + 1));
    await chat.idle();
    expect(daemon.calls.at(-1)).toMatchObject({ after: expect.any(String) });
    expect(ids(chat)).toEqual(['u0', 'a1', 'u2', 'a3']);

    // A live hint then pulls once more.
    daemon.entries.push(...conversation(1, 4));
    second.receive({ t: 'transcript-changed', session: 'session-1' });
    await vi.waitFor(() => expect(ids(chat)).toEqual(['u0', 'a1', 'u2', 'a3', 'u4']));
    expect(daemon.calls).toHaveLength(before + 2);
    chat.dispose();
  });
});

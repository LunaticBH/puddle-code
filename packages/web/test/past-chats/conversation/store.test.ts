import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatEntry as e, transcriptPage } from '../../../src/dev/preview/chat';
import { ApiError } from '../../../src/lib/transport/api';
import {
  conversationFetcher,
  createConversationStore,
} from '../../../src/features/past-chats/conversation/store';

const PATH = '/api/profiles/0000000001/history/conversations/claude-code/ref-1/transcript';

/** A stub `api`: records each call and answers with the next reply. */
function stubApi(...replies: Array<unknown>) {
  const calls: Array<{ method: string; path: string; body: unknown; signal?: AbortSignal }> = [];
  const request = async (method: string, path: string, body?: unknown, signal?: AbortSignal) => {
    calls.push({ method, path, body, signal });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { calls, request };
}

const page = (ref = 'ref-1') =>
  transcriptPage([e.user('u1', 1, 'Hello'), e.assistant('a1', 2, 'Hi', 'm1')], {
    agent_session_ref: ref,
  });

function abortError(): Error {
  return Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the conversation view fetch (memory and history M10b)', () => {
  it('asks the history route with only the keys the query sets, never agent', async () => {
    const api = stubApi(page(), page(), page());
    const { fetchPage } = conversationFetcher('0000000001', 'claude-code', 'ref-1', api.request);
    await fetchPage({ limit: 50 });
    await fetchPage({ before: 'l20', limit: 50 });
    await fetchPage({ after: 'l30', limit: 25 });
    expect(api.calls.map((call) => [call.method, call.path])).toEqual([
      ['GET', `${PATH}?limit=50`],
      ['GET', `${PATH}?before=l20&limit=50`],
      ['GET', `${PATH}?after=l30&limit=25`],
    ]);
    for (const call of api.calls) {
      expect(new URL(call.path, 'http://x').searchParams.has('agent')).toBe(false);
      expect(call.body).toBeUndefined();
    }
  });

  it('passes the signal and parses the reply with the shared schema', async () => {
    const good = stubApi(page());
    const controller = new AbortController();
    const { fetchPage } = conversationFetcher('0000000001', 'claude-code', 'ref-1', good.request);
    expect((await fetchPage({ limit: 10 }, controller.signal)).entries).toHaveLength(2);
    expect(good.calls[0]!.signal).toBe(controller.signal);

    const bad = stubApi({ entries: 'not a page' });
    const broken = conversationFetcher('0000000001', 'claude-code', 'ref-1', bad.request);
    await expect(broken.fetchPage({ limit: 10 })).rejects.toThrow();
    expect(broken.lastFailure()).toEqual({ status: 0, code: 'network' });
  });

  it('records the status and code of a failure, and clears it on success', async () => {
    const api = stubApi(
      new ApiError(503, 'history_busy', 'busy'),
      new ApiError(404, 'not_found', 'No such conversation'),
      new TypeError('Failed to fetch'),
      page(),
    );
    const fetcher = conversationFetcher('0000000001', 'claude-code', 'ref-1', api.request);
    expect(fetcher.lastFailure()).toBeNull();
    await expect(fetcher.fetchPage({ limit: 10 })).rejects.toBeInstanceOf(ApiError);
    expect(fetcher.lastFailure()).toEqual({ status: 503, code: 'history_busy' });
    await expect(fetcher.fetchPage({ limit: 10 })).rejects.toBeInstanceOf(ApiError);
    expect(fetcher.lastFailure()).toEqual({ status: 404, code: 'not_found' });
    await expect(fetcher.fetchPage({ limit: 10 })).rejects.toBeInstanceOf(TypeError);
    expect(fetcher.lastFailure()).toEqual({ status: 0, code: 'network' });
    await fetcher.fetchPage({ limit: 10 });
    expect(fetcher.lastFailure()).toBeNull();
  });

  it('records nothing for an abort', async () => {
    const api = stubApi(new ApiError(503, 'history_unavailable', 'x'), abortError());
    const fetcher = conversationFetcher('0000000001', 'claude-code', 'ref-1', api.request);
    await expect(fetcher.fetchPage({ limit: 10 })).rejects.toBeInstanceOf(ApiError);
    await expect(fetcher.fetchPage({ limit: 10 })).rejects.toThrow('aborted');
    expect(fetcher.lastFailure()).toEqual({ status: 503, code: 'history_unavailable' });

    const aborted = stubApi(new TypeError('Failed to fetch'));
    const controller = new AbortController();
    controller.abort();
    const later = conversationFetcher('0000000001', 'claude-code', 'ref-1', aborted.request);
    await expect(later.fetchPage({ limit: 10 }, controller.signal)).rejects.toThrow();
    expect(later.lastFailure()).toBeNull();
  });

  it('builds a store that never asks again by itself after a 503 or a pending page', async () => {
    vi.useFakeTimers();
    const pending = transcriptPage([], { pending: true, agent_session_ref: 'ref-1' });
    const api = stubApi(new ApiError(503, 'history_busy', 'busy'), pending);
    const { fetchPage } = conversationFetcher('0000000001', 'claude-code', 'ref-1', api.request);
    const store = createConversationStore(fetchPage);
    try {
      store.ensureLoaded();
      await vi.waitFor(() => expect(store.getSnapshot().status).toBe('error'));
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.calls).toHaveLength(1);

      store.loadNewest();
      await vi.waitFor(() => expect(store.getSnapshot().status).toBe('pending'));
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.calls).toHaveLength(2);
    } finally {
      store.dispose();
    }
  });
});

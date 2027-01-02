import { transcriptPageSchema, type TranscriptPageResponse } from '@puddle/shared';
import { ApiError, api } from '../../../lib/transport/api';
import { ChatStore, type ChatPageQuery } from '../../chat/state/chat-store';

/** The status and code of the view's last failed read, for its wording. */
export interface ConversationFailure {
  status: number;
  code: string;
}

type Request = (
  method: 'GET',
  path: string,
  body?: undefined,
  signal?: AbortSignal,
) => Promise<unknown>;

function aborted(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
}

/**
 * Pages of one past conversation through the history route (application
 * fork 90, memory and history M10b). Only the keys the query sets are sent,
 * never `agent`. The last failure is kept for the view's wording, an abort
 * records nothing and a success clears it.
 */
export function conversationFetcher(
  profile: string,
  agent: string,
  ref: string,
  request: Request = (method, path, body, signal) => api(method, path, body, signal),
): {
  fetchPage: (query: ChatPageQuery, signal?: AbortSignal) => Promise<TranscriptPageResponse>;
  lastFailure: () => ConversationFailure | null;
} {
  let last: ConversationFailure | null = null;
  const base =
    `/api/profiles/${encodeURIComponent(profile)}/history/conversations/` +
    `${encodeURIComponent(agent)}/${encodeURIComponent(ref)}/transcript`;
  return {
    async fetchPage(query, signal) {
      const search = new URLSearchParams();
      if (query.before !== undefined) search.set('before', query.before);
      if (query.after !== undefined) search.set('after', query.after);
      search.set('limit', String(query.limit));
      try {
        const page = transcriptPageSchema.parse(
          await request('GET', `${base}?${search}`, undefined, signal),
        );
        last = null;
        return page;
      } catch (error) {
        if (!aborted(error, signal))
          last =
            error instanceof ApiError
              ? { status: error.status, code: error.code }
              : { status: 0, code: 'network' };
        throw error;
      }
    },
    lastFailure: () => last,
  };
}

/**
 * The view's own store. It never asks again by itself: only Try again does,
 * so a 503 or a pending page waits for the owner.
 */
export function createConversationStore(
  fetchPage: (query: ChatPageQuery, signal?: AbortSignal) => Promise<TranscriptPageResponse>,
): ChatStore {
  return new ChatStore({ fetchPage, schedule: () => () => undefined });
}

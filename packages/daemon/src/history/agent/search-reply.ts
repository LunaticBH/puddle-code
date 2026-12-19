/**
 * An agent search's reply from the worker's (memory and history M12b). Pure:
 * it reads only the reply and the coverage it is given.
 *
 * - A title is cut to `AGENT_HISTORY_LIMITS.titleChars` at a code point
 *   boundary. `title_cut` also says when the index may have cut it, as the
 *   owner's reply does.
 * - A hit's link comes only from `formatHistoryLink`. A chat hit with no
 *   record uuid, or a chat with no agent or ref, has `link: null`: the link
 *   grammar names no chat without its message. A formatter refusal is null too.
 * - Fitting (contract S10): while the body passes `replyBytes`, the last hit
 *   of the last conversation is dropped, then a conversation left with none,
 *   and `trimmed` is set. A valid search is never refused for its size.
 */
import {
  AGENT_HISTORY_LIMITS,
  AGENT_HISTORY_VERSION,
  HISTORY_SEARCH_LIMITS,
  agentHistorySearchResponseSchema,
  formatHistoryLink,
  type AgentHistoryConversation,
  type AgentHistoryHit,
  type AgentHistorySearchResponse,
  type HistoryIndexCoverage,
  type HistoryLink,
} from '@puddle/shared';
import type { z } from 'zod';
import { HistoryError } from '../errors.js';
import type { indexSearchContract } from '../worker/tasks/index-contracts.js';
import { cutAtCodePoint } from './errors.js';

type SearchReply = z.infer<typeof indexSearchContract.output>;
type WorkerConversation = SearchReply['conversations'][number];

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** A title cut to the agent's bound, and whether it was or may have been cut. */
export function agentTitle(
  title: string | null,
  cutBefore = false,
): { title: string | null; title_cut: boolean } {
  if (title === null) return { title: null, title_cut: cutBefore };
  const cut = cutAtCodePoint(title, AGENT_HISTORY_LIMITS.titleChars);
  return {
    title: cut,
    title_cut:
      cutBefore || cut.length < title.length || title.length >= HISTORY_SEARCH_LIMITS.titleChars,
  };
}

function format(link: HistoryLink): string | null {
  try {
    return formatHistoryLink(link);
  } catch {
    return null;
  }
}

function hitLink(
  profile: string,
  source: WorkerConversation['source'],
  target: WorkerConversation['hits'][number]['target'],
): string | null {
  if (target.kind === 'archive')
    return format({ kind: 'archive', profile, uuid: source.key, message: target.message });
  if (target.record === null || source.agent === null || source.ref === null) return null;
  return format({
    kind: 'chat',
    profile,
    agent: source.agent,
    ref: source.ref,
    message: target.record,
  });
}

export function agentSearchReply(
  profile: string,
  reply: SearchReply,
  coverage: HistoryIndexCoverage,
): AgentHistorySearchResponse {
  const conversations: AgentHistoryConversation[] = reply.conversations.map(({ source, hits }) => ({
    source: source.kind,
    ...agentTitle(source.title),
    updated: source.updated,
    hits: hits.map((hit): AgentHistoryHit => ({
      role: hit.role,
      at: hit.at,
      excerpt: hit.snippet,
      link: hitLink(profile, source, hit.target),
    })),
  }));
  const body: AgentHistorySearchResponse = {
    v: AGENT_HISTORY_VERSION,
    conversations,
    coverage: { known: coverage.known, searched: coverage.caught_up, building: coverage.building },
    incomplete: reply.cut || reply.partial,
    trimmed: false,
  };
  fit(body);
  const parsed = agentHistorySearchResponseSchema.safeParse(body);
  if (!parsed.success) throw new HistoryError('history_worker_bad_message');
  return parsed.data;
}

/** Drops whole hits from the end until the body fits its bound. */
function fit(body: AgentHistorySearchResponse): void {
  const limit = AGENT_HISTORY_LIMITS.replyBytes;
  let size = bytes(body);
  while (size > limit && body.conversations.length > 0) {
    if (!body.trimmed) {
      body.trimmed = true;
      size = bytes(body);
    }
    // Each dropped hit's size once, then the whole body measured again.
    while (size > limit && body.conversations.length > 0) {
      const last = body.conversations[body.conversations.length - 1]!;
      const hit = last.hits.pop();
      if (hit !== undefined) size -= bytes(hit) + 1;
      if (last.hits.length === 0) {
        body.conversations.pop();
        size -= bytes(last) + 1;
      }
    }
    size = bytes(body);
  }
}

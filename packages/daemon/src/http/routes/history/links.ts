/**
 * Past-chat links (application 28.80, memory and history M9b, SPEC §6
 * "History links"). Local and SSH only: the profile access middleware refuses
 * every history path for a remote lease, and the connector has no row for
 * either route.
 *
 * - `GET /api/profiles/:id/history/resolve?link=<link>`: where a link opens.
 * - `GET /api/profiles/:id/history/conversations/:agent/:ref/transcript`: a
 *   page of a conversation, in the session transcript route's page shape.
 *
 * The resolve query holds a ref and a record uuid, and the conversation
 * route's path a ref: neither is ever logged, put in an error message or
 * echoed anywhere but the reply.
 */
import { Hono, type Context } from 'hono';
import {
  HISTORY_LINK_AGENT_PATTERN,
  HISTORY_LINK_REF_CHARS,
  historyConversationPageQuerySchema,
  historyResolveQuerySchema,
  type HistoryConversationPageQuery,
  type HistoryLink,
  type HistoryResolveResponse,
  type TranscriptPageResponse,
} from '@puddle/shared';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import { HistoryError } from '../../../history/errors.js';
import type { HistorySearch } from '../../../history/search-service.js';
import {
  ConversationPageError,
  TranscriptServiceError,
} from '../../../sessions/transcript/service.js';
import { ApiError } from '../../errors.js';
import { hexIdParam } from '../../validate.js';
import { transcriptApiError } from '../sessions.js';
import { historyApiError } from './errors.js';

export interface HistoryLinkRouteDeps {
  profiles: Pick<ProfileStore, 'get'>;
  historySearch: Pick<HistorySearch, 'resolve' | 'conversationPage'>;
}

/** Each key once: a repeated key is refused as an unknown one is. */
function singleKeys(c: Context, invalid: () => Error): Record<string, string> {
  const single: Record<string, string> = {};
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (values.length !== 1) throw invalid();
    single[key] = values[0]!;
  }
  return single;
}

const invalidLink = () => ApiError.badRequest('invalid_query', 'The link is not valid');
const invalidPage = () =>
  transcriptApiError(new TranscriptServiceError('transcript_invalid_request'));

/** The link, or 400 for anything the grammar refuses, before any work. */
function resolveQuery(c: Context): HistoryLink {
  const parsed = historyResolveQuerySchema.safeParse(singleKeys(c, invalidLink));
  if (!parsed.success) throw invalidLink();
  return parsed.data.link;
}

function pageQuery(c: Context): HistoryConversationPageQuery {
  const parsed = historyConversationPageQuerySchema.safeParse(singleKeys(c, invalidPage));
  if (!parsed.success) throw invalidPage();
  return parsed.data;
}

/** One body for every refusal, so a reply never tells why a conversation is not shown. */
const NO_CONVERSATION = () => new ApiError(404, 'not_found', 'No such conversation');

function conversationApiError(error: unknown): unknown {
  if (error instanceof ConversationPageError) {
    if (error.code === 'conversation_missing') return NO_CONVERSATION();
    return historyApiError(
      new HistoryError(error.code === 'conversation_busy' ? 'history_busy' : 'history_unavailable'),
    );
  }
  if (error instanceof TranscriptServiceError) return transcriptApiError(error);
  return historyApiError(error);
}

export function historyLinkRoutes(deps: HistoryLinkRouteDeps): Hono {
  return new Hono()
    .get('/:id/history/resolve', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const link = resolveQuery(c);
      // Another profile's link answers as an unknown profile does.
      if (link.profile !== profile) throw ApiError.notFound('profile', link.profile);
      c.header('cache-control', 'no-store');
      try {
        return c.json<HistoryResolveResponse>(
          await deps.historySearch.resolve(profile, link, c.req.raw.signal),
        );
      } catch (error) {
        throw historyApiError(error);
      }
    })
    .get('/:id/history/conversations/:agent/:ref/transcript', async (c) => {
      const profile = deps.profiles.get(hexIdParam(c)).id;
      const agent = c.req.param('agent');
      const ref = c.req.param('ref');
      if (
        !HISTORY_LINK_AGENT_PATTERN.test(agent) ||
        ref.length < 1 ||
        ref.length > HISTORY_LINK_REF_CHARS
      )
        throw invalidPage();
      const query = pageQuery(c);
      c.header('cache-control', 'no-store');
      try {
        return c.json<TranscriptPageResponse>(
          await deps.historySearch.conversationPage(profile, agent, ref, query),
        );
      } catch (error) {
        throw conversationApiError(error);
      }
    });
}

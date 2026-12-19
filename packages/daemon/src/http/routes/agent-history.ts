/**
 * The agent history routes (memory and history M12b, SPEC §6 "Agent history
 * routes"): `GET /agent-history/search` and `GET /agent-history/context`, for
 * the past-chat search skill. Outside `/api`, so no lease, connection token,
 * profile access check or remote route reaches them. The only credential is a
 * history grant's token (M12a), read from `Authorization` alone.
 *
 * One handler runs every check in order, never reading a body:
 *
 * 1. Host: loopback with the daemon's own port, else 403 `forbidden_host`.
 * 2. Origin: any `Origin` header at all is 403 `forbidden_origin`. Only a
 *    program, never a browser page, calls these routes.
 * 3. Method and path: only `GET /search` and `GET /context`, else 404.
 * 4. Token: `Authorization: Bearer <token>`, looked up and dropped. Any
 *    refusal is the same fixed 401. From here every reply carries the grant's
 *    reply key in `Puddle-History-Reply`, success or error.
 * 5. Query: a repeated or unknown key, or a value the schema refuses, is 400
 *    `invalid_query`. With no query at all this is the skill's probe
 *    (contract T28): it costs no work and counts against no limit.
 * 6. Maintenance admission, 503 `host_maintenance` while held.
 * 7. The request limits, 429 with `Retry-After`.
 * 8. The work, with the request's signal.
 * 9. The grant still current, else the fixed 401, and the work's reply is
 *    dropped unsent. A client that left before the work settled gets no
 *    body and no reply key.
 *
 * Every reply is JSON with `cache-control: no-store`, answered here through
 * `answer`, so nothing is thrown to `app.onError`. Nothing logs a token, a
 * reply key, a query, a link, a title or an excerpt: an unexpected error logs
 * only its class name.
 */
import {
  AGENT_HISTORY_ERRORS,
  AGENT_HISTORY_LIMITS,
  AGENT_HISTORY_REPLY_HEADER,
  AGENT_HISTORY_VERSION,
  agentHistoryContextQuerySchema,
  agentHistorySearchQuerySchema,
  type AgentHistoryErrorCode,
} from '@puddle/shared';
import { Hono, type Context } from 'hono';
import type { HostAdmission } from '../../host/lifecycle/admission.js';
import { AgentLinkGone } from '../../history/agent/errors.js';
import { AgentHistoryLimited } from '../../history/agent/limits.js';
import { HistoryError } from '../../history/errors.js';
import type { HistorySearch } from '../../history/search-service.js';
import type { HistoryGrant, HistoryGrants } from '../../security/history-grants.js';
import { isLoopbackHostWithPort } from '../../security/middleware.js';
import {
  ConversationPageError,
  TranscriptServiceError,
} from '../../sessions/transcript/service.js';
import { ApiError } from '../errors.js';

export interface AgentHistoryRouteDeps {
  grants: Pick<HistoryGrants, 'lookup' | 'isCurrent' | 'port'>;
  admission?: Pick<HostAdmission, 'enter'>;
  historySearch: Pick<HistorySearch, 'agentAdmit' | 'agentSearch' | 'agentContext'>;
}

type Status = (typeof AGENT_HISTORY_ERRORS)[AgentHistoryErrorCode]['status'] | 200;

const BEARER = 'Bearer ';

/** Each code's fixed body. Its size never depends on the request. */
function errorBody(code: AgentHistoryErrorCode) {
  return { v: AGENT_HISTORY_VERSION, error: { code, message: AGENT_HISTORY_ERRORS[code].message } };
}

/**
 * The one way a reply leaves: JSON, `no-store`, the reply key only with an
 * accepted grant. The header is set on this response alone, never on the
 * context, so no later reply can carry it.
 */
function answer(
  status: Status,
  body: unknown,
  grant: HistoryGrant | null,
  retryAfter?: number,
): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=UTF-8',
    'cache-control': 'no-store',
  });
  if (grant !== null) headers.set(AGENT_HISTORY_REPLY_HEADER, grant.reply);
  if (retryAfter !== undefined) headers.set('retry-after', String(retryAfter));
  return new Response(JSON.stringify(body), { status, headers });
}

/**
 * What a request whose client left gets: no body and no reply key. 499 is
 * the usual "client closed request" status. Nobody receives it.
 */
function gone(): Response {
  return new Response(null, { status: 499, headers: { 'cache-control': 'no-store' } });
}

function refuse(code: AgentHistoryErrorCode, grant: HistoryGrant | null): Response {
  return answer(AGENT_HISTORY_ERRORS[code].status, errorBody(code), grant);
}

/** The query's keys, or null when one is repeated or not `allowed`. */
function singleKeys(c: Context, allowed: readonly string[]): Record<string, string> | null {
  const single: Record<string, string> = {};
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (values.length !== 1 || !allowed.includes(key)) return null;
    single[key] = values[0]!;
  }
  return single;
}

const BUSY_CODES = new Set([
  'transcript_busy',
  'transcript_cursor_stale',
  'transcript_cursor_invalid',
]);

/** The code a service outcome answers, or `internal`. */
function outcome(error: unknown): AgentHistoryErrorCode {
  if (error instanceof AgentLinkGone) return 'history_link_gone';
  if (error instanceof HistoryError) {
    switch (error.code) {
      case 'history_busy':
      case 'history_worker_cancelled':
        return 'history_busy';
      case 'history_slow':
        return 'history_slow';
      case 'history_query_empty':
        return 'history_query_empty';
      case 'history_worker_draining':
        return 'host_maintenance';
      case 'history_archive_missing':
        return 'history_link_gone';
      default:
        return 'history_unavailable';
    }
  }
  if (error instanceof TranscriptServiceError)
    return BUSY_CODES.has(error.code) ? 'history_busy' : 'history_unavailable';
  if (error instanceof ConversationPageError) {
    if (error.code === 'conversation_missing') return 'history_link_gone';
    if (error.code === 'conversation_busy') return 'history_busy';
    return 'history_unavailable';
  }
  if (error instanceof ApiError && error.code === 'host_maintenance') return 'host_maintenance';
  return 'internal';
}

function logUnexpected(error: unknown): void {
  // Only the class name: a message may quote a path, a title or a query.
  console.error(
    error instanceof Error
      ? `agent-history: unexpected ${error.name}`
      : 'agent-history: unexpected value',
  );
}

export function agentHistoryRoutes(deps: AgentHistoryRouteDeps): Hono {
  const app = new Hono();
  app.all('*', async (c) => {
    // 1. Host: the daemon's own loopback address, read per request.
    if (!isLoopbackHostWithPort(c.req.header('host'), deps.grants.port()))
      return refuse('forbidden_host', null);
    // 2. Origin: no browser page may call these routes, a local one included.
    if (c.req.header('origin') !== undefined) return refuse('forbidden_origin', null);
    // 3. Method and path.
    const path = c.req.path.slice('/agent-history'.length);
    const route = path === '/search' ? 'search' : path === '/context' ? 'context' : null;
    if (c.req.method !== 'GET' || route === null) return refuse('not_found', null);
    // 4. The token, from `Authorization` only, dropped once looked up.
    const authorization = c.req.header('authorization');
    const grant =
      authorization !== undefined && authorization.startsWith(BEARER)
        ? deps.grants.lookup(authorization.slice(BEARER.length))
        : null;
    if (grant === null) return refuse('history_grant_refused', null);
    // 5. The query, before any work: the probe (T28) ends here.
    let parsed:
      | { route: 'search'; query: ReturnType<typeof agentHistorySearchQuerySchema.parse> }
      | { route: 'context'; query: ReturnType<typeof agentHistoryContextQuerySchema.parse> };
    if (route === 'search') {
      const keys = singleKeys(c, ['q', 'limit']);
      const query = keys === null ? null : agentHistorySearchQuerySchema.safeParse(keys);
      if (!query?.success) return refuse('invalid_query', grant);
      parsed = { route, query: query.data };
    } else {
      const keys = singleKeys(c, ['link', 'before', 'after']);
      const query = keys === null ? null : agentHistoryContextQuerySchema.safeParse(keys);
      if (!query?.success) return refuse('invalid_query', grant);
      parsed = { route, query: query.data };
    }
    // 6. Maintenance admission.
    let release: (() => void) | undefined;
    try {
      release = deps.admission?.enter();
    } catch {
      return refuse('host_maintenance', grant);
    }
    try {
      // 7. The limits, recorded only for admitted requests.
      let ticket: { release(): void };
      try {
        ticket = deps.historySearch.agentAdmit(grant.profileId, grant.runtimeId);
      } catch (error) {
        if (!(error instanceof AgentHistoryLimited)) throw error;
        return answer(
          AGENT_HISTORY_ERRORS.history_agent_limited.status,
          errorBody('history_agent_limited'),
          grant,
          error.retryAfterSeconds,
        );
      }
      // 8. The work. 9. The grant still current, whatever it answered.
      let body: unknown;
      let code: AgentHistoryErrorCode | null = null;
      try {
        const signal = c.req.raw.signal;
        body =
          parsed.route === 'search'
            ? await deps.historySearch.agentSearch(
                grant.profileId,
                grant.runtimeId,
                parsed.query,
                signal,
              )
            : await deps.historySearch.agentContext(
                grant.profileId,
                grant.runtimeId,
                parsed.query.link,
                parsed.query.before,
                parsed.query.after,
                signal,
              );
      } catch (error) {
        code = outcome(error);
        if (code === 'internal') logUnexpected(error);
      } finally {
        ticket.release();
      }
      // The client left: nobody reads a reply, so none is written, the reply
      // key included. The adapter only closes the request it holds.
      if (c.req.raw.signal.aborted) return gone();
      if (!deps.grants.isCurrent(grant)) return refuse('history_grant_refused', null);
      if (code !== null) return refuse(code, grant);
      const text = JSON.stringify(body);
      // Fitting keeps every reply within its bound: a larger one is a bug.
      if (Buffer.byteLength(text) > AGENT_HISTORY_LIMITS.replyBytes) {
        console.error('agent-history: reply over its bound');
        return refuse('internal', grant);
      }
      return answer(200, body, grant);
    } catch (error) {
      logUnexpected(error);
      return refuse('internal', grant);
    } finally {
      release?.();
    }
  });
  return app;
}

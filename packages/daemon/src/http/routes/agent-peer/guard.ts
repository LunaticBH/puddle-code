/**
 * The guard of the agent peer routes (peer agents X11, roadmap 3.11, SPEC §6
 * "Agent peer routes"). Outside `/api`, so no lease, connection token, profile
 * access check or remote route reaches them. The only credential is a peer
 * grant's token (X10), read from `Authorization` alone. Every route is a row
 * of one table, and one handler runs every check in order:
 *
 * 1. Host: loopback with the daemon's own port, else 403 `forbidden_host`.
 * 2. Origin: any `Origin` header at all is 403 `forbidden_origin`.
 * 3. Method and path: a row of the table, else 404 `not_found`.
 * 4. Token: `Authorization: Bearer <token>`, looked up and dropped. Any
 *    refusal is the same fixed 401 `not_set_up`. From here every reply
 *    carries the grant's reply key in `Puddle-Peer-Reply`, success or error.
 * 5. Helper: `Puddle-Peer-Helper` must name a number this daemon serves, else
 *    409 `helper_outdated`, before any work.
 * 6. Scope: a `child` grant reaches only the rows that admit it (the probe,
 *    whoami, guide and report), else 403 `not_permitted`.
 * 7. Query and body: a repeated or unknown query key, a POST or PUT whose
 *    `Content-Type` is not JSON or whose body a strict schema refuses, is 400
 *    `invalid_request`. A body over 96 KiB is 413 `request_too_large`.
 * 8. Maintenance admission, 503 `host_maintenance` while held.
 * 9. The flood guard (`peers/limits.ts`) for cheap requests, 429
 *    `rate_limited` with `Retry-After`. Owner limits belong to the work.
 * 10. The work, with the request's signal. An open wait's signal also aborts
 *     when any maintenance pause is taken, and the work then answers the
 *     current status, so a wait never holds admission through a drain.
 * 11. The grant still current. A read whose grant changed gets the fixed 401
 *     and its reply is dropped. A mutating request gets 409 `grant_changed`
 *     with only its request id, so the helper observes instead of resending.
 *
 * A row with `wait` is a long-poll when its key names one. A long-poll is not
 * counted, unless it returns at once: when the thing it waits on is settled,
 * or the caller already has a wait open on the same key, the work runs with
 * `immediate` and the request counts as cheap.
 *
 * Every reply is JSON with `cache-control: no-store`, answered here, so nothing
 * is thrown to `app.onError`. Nothing logs a token, a reply key, a query or a
 * body: an unexpected error logs only its class name.
 */
import {
  PEER_REPLY_HEADER,
  PEER_ROUTE_ERRORS,
  PEER_ROUTE_LIMITS,
  PEER_SERVED_HELPERS,
  type PeerRouteErrorCode,
} from '@puddle/shared';
import { Hono, type Context } from 'hono';
import type { ZodType } from 'zod';
import type { RuntimeStore } from '../../../db/stores/runtimes.js';
import type { HostAdmission } from '../../../host/lifecycle/admission.js';
import {
  PeerFloodGuard,
  PeerRateLimited,
  PeerSlotAbandoned,
  type PeerSlot,
} from '../../../peers/limits.js';
import { peerMoveBriefingMoveId } from '../../../peers/move-briefing.js';
import { isLoopbackHostWithPort } from '../../../security/middleware.js';
import type { PeerGrant, PeerGrants, PeerScope } from '../../../security/peer-grants.js';
import { ApiError } from '../../errors.js';

const PREFIX = '/agent-peer';
const BEARER = 'Bearer ';
const HELPER = /^[1-9][0-9]{0,5}$/;
const SEGMENT = /^[A-Za-z0-9_.-]{1,128}$/;

/** The calling chat: its grant's profile and runtime, and the placement it runs now. */
export interface PeerCaller {
  readonly profileId: string;
  readonly runtimeId: string;
  readonly sessionId: string;
  readonly scope: PeerScope;
}

export interface PeerRequest {
  readonly caller: PeerCaller;
  readonly params: Readonly<Record<string, string>>;
  /** The query as the row's schema parsed it, else `{}`. */
  readonly query: unknown;
  /** The body as the row's schema parsed it, else undefined. */
  readonly body: unknown;
  /**
   * The request's signal. An open wait's also aborts on a maintenance pause,
   * and the wait then returns the current state, as `immediate` does.
   */
  readonly signal: AbortSignal;
  /** A wait that must return the current state at once. */
  readonly immediate: boolean;
}

export interface PeerReply {
  status?: 200 | 201 | 202;
  body: unknown;
}

export interface PeerRouteSpec {
  method: 'GET' | 'POST' | 'PUT';
  /** Relative to `/agent-peer`, with `:name` for one path segment. `''` is the probe. */
  path: string;
  scopes: readonly PeerScope[];
  /** `read` is cheap and drops its reply when the grant changed. `mutate` is neither. */
  kind: 'read' | 'mutate';
  /** Strict. Absent: the row takes no query. */
  query?: ZodType;
  /** Strict. Required on POST and PUT rows. */
  body?: ZodType;
  wait?: {
    /** The thing waited on, or null when this request is not a wait. */
    key(request: Omit<PeerRequest, 'immediate' | 'signal'>): string | null;
    /** Whether it has settled, so the wait returns at once. */
    settled?(request: Omit<PeerRequest, 'immediate' | 'signal'>): boolean;
  };
  handle(request: PeerRequest): PeerReply | Promise<PeerReply>;
}

/**
 * A refusal the work answers with its code and the reply key. `retryAfter`, in
 * whole seconds, goes in `Retry-After` (an owner's start window, X12).
 * `text` replaces the code's default copy where that copy would be untrue,
 * and must be a fixed shared constant, never built from a request.
 */
export class PeerRouteError extends Error {
  constructor(
    readonly code: PeerRouteErrorCode,
    readonly retryAfter?: number,
    readonly text?: string,
  ) {
    super(code);
    this.name = 'PeerRouteError';
  }
}

export interface PeerGuardDeps {
  grants: Pick<PeerGrants, 'lookup' | 'isCurrent' | 'port'>;
  runtimes: Pick<RuntimeStore, 'get'>;
  /** `pausing` ends open waits when maintenance pauses. Absent: no admission at all. */
  admission?: Pick<HostAdmission, 'enter' | 'pausing'>;
  flood?: PeerFloodGuard;
  /** The helper numbers served. Default `PEER_SERVED_HELPERS`. */
  served?: readonly number[];
}

type Status = (typeof PEER_ROUTE_ERRORS)[PeerRouteErrorCode]['status'] | 200 | 201 | 202;

function errorBody(code: PeerRouteErrorCode, text?: string) {
  return { error: { code, message: text ?? PEER_ROUTE_ERRORS[code].message } };
}

/** The one way a reply leaves. The reply key goes only with an accepted grant. */
function answer(
  status: Status,
  body: unknown,
  grant: PeerGrant | null,
  retryAfter?: number,
): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=UTF-8',
    'cache-control': 'no-store',
  });
  if (grant !== null) headers.set(PEER_REPLY_HEADER, grant.reply);
  if (retryAfter !== undefined) headers.set('retry-after', String(retryAfter));
  return new Response(JSON.stringify(body), { status, headers });
}

function refuse(
  code: PeerRouteErrorCode,
  grant: PeerGrant | null,
  retryAfter?: number,
  text?: string,
): Response {
  return answer(PEER_ROUTE_ERRORS[code].status, errorBody(code, text), grant, retryAfter);
}

/** What a request whose client left gets: no body and no reply key. */
function gone(): Response {
  return new Response(null, { status: 499, headers: { 'cache-control': 'no-store' } });
}

function logUnexpected(error: unknown): void {
  // Only the class name: a message may quote a title, a note or a body.
  console.error(
    error instanceof Error
      ? `agent-peer: unexpected ${error.name}`
      : 'agent-peer: unexpected value',
  );
}

interface Compiled {
  spec: PeerRouteSpec;
  segments: string[];
}

function compile(routes: readonly PeerRouteSpec[]): Compiled[] {
  return routes.map((spec) => {
    if ((spec.method === 'POST' || spec.method === 'PUT') && !spec.body)
      throw new Error(`Peer route ${spec.method} ${spec.path} needs a body schema`);
    return { spec, segments: spec.path === '' ? [] : spec.path.slice(1).split('/') };
  });
}

/** The params of `path` against `segments`, or null when it does not match. */
function match(segments: string[], parts: string[]): Record<string, string> | null {
  if (segments.length !== parts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < segments.length; i += 1) {
    const pattern = segments[i]!;
    const part = parts[i]!;
    if (pattern.startsWith(':')) {
      if (!SEGMENT.test(part)) return null;
      params[pattern.slice(1)] = part;
    } else if (pattern !== part) return null;
  }
  return params;
}

/** The query's keys, or null when one is repeated. */
function singleKeys(c: Context): Record<string, string> | null {
  const single: Record<string, string> = {};
  for (const [key, values] of Object.entries(c.req.queries())) {
    if (values.length !== 1) return null;
    single[key] = values[0]!;
  }
  return single;
}

type BodyRead = { ok: true; value: unknown } | { ok: false; code: PeerRouteErrorCode };

/** Reads at most `bodyBytes` of JSON, refusing a wrong type or a larger body. */
async function readBody(c: Context): Promise<BodyRead> {
  const type = c.req.header('content-type');
  if (type === undefined || !/^application\/json\s*(;|$)/i.test(type.trim()))
    return { ok: false, code: 'invalid_request' };
  const limit = PEER_ROUTE_LIMITS.bodyBytes;
  const declared = c.req.header('content-length');
  if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > limit)
    return { ok: false, code: 'request_too_large' };
  const stream = c.req.raw.body;
  if (stream === null) return { ok: false, code: 'invalid_request' };
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, code: 'request_too_large' };
    }
    chunks.push(value);
  }
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false, code: 'invalid_request' };
  }
}

/** The request id a mutating body names, for `grant_changed`. */
function requestIdOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const id = (body as { request_id?: unknown }).request_id;
  return typeof id === 'string' ? id : undefined;
}

export function agentPeerRoutes(deps: PeerGuardDeps, routes: readonly PeerRouteSpec[]): Hono {
  const table = compile(routes);
  const served = new Set(deps.served ?? PEER_SERVED_HELPERS);
  const flood = deps.flood ?? new PeerFloodGuard();
  /** Open waits per caller placement, by key. */
  const waits = new Map<string, Set<string>>();

  const handle = async (c: Context): Promise<Response> => {
    // 1. Host: the daemon's own loopback address, read per request.
    if (!isLoopbackHostWithPort(c.req.header('host'), deps.grants.port()))
      return refuse('forbidden_host', null);
    // 2. Origin: no browser page may call these routes, a local one included.
    if (c.req.header('origin') !== undefined) return refuse('forbidden_origin', null);
    // 3. Method and path.
    const rest = c.req.path.slice(PREFIX.length);
    if (rest !== '' && !rest.startsWith('/')) return refuse('not_found', null);
    const parts = rest === '' ? [] : rest.slice(1).split('/');
    let found: { spec: PeerRouteSpec; params: Record<string, string> } | null = null;
    for (const row of table) {
      if (row.spec.method !== c.req.method) continue;
      const params = match(row.segments, parts);
      if (params) {
        found = { spec: row.spec, params };
        break;
      }
    }
    if (found === null) return refuse('not_found', null);
    const { spec, params } = found;
    // 4. The token, from `Authorization` only, dropped once looked up.
    const authorization = c.req.header('authorization');
    const grant =
      authorization !== undefined && authorization.startsWith(BEARER)
        ? deps.grants.lookup(authorization.slice(BEARER.length))
        : null;
    if (grant === null) return refuse('not_set_up', null);
    let sessionId: string | null = null;
    try {
      const binding = deps.runtimes.get(grant.runtimeId);
      if (binding !== null && binding.profile_id === grant.profileId)
        sessionId = binding.active_session_id;
    } catch {
      sessionId = null;
    }
    if (sessionId === null) return refuse('not_set_up', null);
    // 5. The helper number, before any work.
    const helper = c.req.header('puddle-peer-helper');
    if (helper === undefined || !HELPER.test(helper) || !served.has(Number(helper)))
      return refuse('helper_outdated', grant);
    const caller: PeerCaller = {
      profileId: grant.profileId,
      runtimeId: grant.runtimeId,
      sessionId,
      scope: grant.scope,
    };
    // 6. Scope.
    if (!spec.scopes.includes(grant.scope)) return refuse('not_permitted', grant);
    // 7. Query and body.
    const keys = singleKeys(c);
    if (keys === null) return refuse('invalid_request', grant);
    let query: unknown = {};
    if (spec.query) {
      const parsed = spec.query.safeParse(keys);
      if (!parsed.success) return refuse('invalid_request', grant);
      query = parsed.data;
    } else if (Object.keys(keys).length > 0) return refuse('invalid_request', grant);
    let body: unknown;
    if (spec.body) {
      const read = await readBody(c);
      if (!read.ok) return refuse(read.code, grant);
      const parsed = spec.body.safeParse(read.value);
      if (!parsed.success) return refuse('invalid_request', grant);
      body = parsed.data;
      // A move's briefing request id is the daemon's own (X16): no helper
      // request may send it or take it before the move does.
      const requestId = requestIdOf(body);
      if (requestId !== undefined && peerMoveBriefingMoveId(requestId) !== null)
        return refuse('invalid_request', grant);
    }
    // 8. Maintenance admission.
    let release: (() => void) | undefined;
    try {
      release = deps.admission?.enter();
    } catch {
      return refuse('host_maintenance', grant);
    }
    let slot: PeerSlot | null = null;
    let waitKey: string | null = null;
    let open: Set<string> | null = null;
    try {
      // 9. The flood guard, for cheap requests only.
      const request = { caller, params, query, body };
      let immediate = false;
      if (spec.wait) {
        const key = spec.wait.key(request);
        if (key !== null) {
          open = waits.get(sessionId) ?? null;
          if (open?.has(key) || spec.wait.settled?.(request) === true) immediate = true;
          else waitKey = key;
        }
      }
      if (spec.kind === 'read' && waitKey === null) {
        try {
          slot = await flood.admit(sessionId, c.req.raw.signal);
        } catch (error) {
          if (error instanceof PeerRateLimited)
            return answer(
              PEER_ROUTE_ERRORS.rate_limited.status,
              errorBody('rate_limited'),
              grant,
              error.retryAfterSeconds,
            );
          if (error instanceof PeerSlotAbandoned) return gone();
          throw error;
        }
      }
      if (waitKey !== null) {
        open = waits.get(sessionId) ?? new Set<string>();
        waits.set(sessionId, open);
        open.add(waitKey);
      }
      // 10. The work. 11. The grant still current, whatever it answered.
      let reply: PeerReply | null = null;
      let code: PeerRouteErrorCode | null = null;
      let retryAfter: number | undefined;
      let text: string | undefined;
      try {
        // An open wait also ends when maintenance pauses, the routine pause
        // included, and answers the current status. So it never holds
        // admission through a pause's drain, and the helper simply waits again.
        const pausing = waitKey !== null ? deps.admission?.pausing() : undefined;
        const signal = pausing ? AbortSignal.any([c.req.raw.signal, pausing]) : c.req.raw.signal;
        reply = await spec.handle({ ...request, signal, immediate });
      } catch (error) {
        if (error instanceof PeerRouteError) {
          code = error.code;
          retryAfter = error.retryAfter;
          text = error.text;
        } else if (error instanceof ApiError && error.code === 'host_maintenance')
          code = 'host_maintenance';
        else {
          code = 'internal';
          logUnexpected(error);
        }
      }
      if (c.req.raw.signal.aborted) return gone();
      if (!deps.grants.isCurrent(grant)) {
        if (spec.kind === 'read') return refuse('not_set_up', null);
        const requestId = requestIdOf(body);
        return answer(
          PEER_ROUTE_ERRORS.grant_changed.status,
          {
            ...errorBody('grant_changed'),
            ...(requestId !== undefined ? { request_id: requestId } : {}),
          },
          grant,
        );
      }
      if (code !== null) return refuse(code, grant, retryAfter, text);
      return answer(reply!.status ?? 200, reply!.body, grant);
    } catch (error) {
      logUnexpected(error);
      return refuse('internal', grant);
    } finally {
      slot?.release();
      if (waitKey !== null && open !== null) {
        open.delete(waitKey);
        if (open.size === 0 && waits.get(sessionId) === open) waits.delete(sessionId);
      }
      release?.();
    }
  };

  const app = new Hono();
  app.all('/', handle);
  app.all('/*', handle);
  return app;
}

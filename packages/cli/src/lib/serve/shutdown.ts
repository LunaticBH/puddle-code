import type { IncomingMessage, ServerResponse } from 'node:http';
import { frontendShutdownPostSchema, frontendShutdownQuerySchema } from '@puddle/shared';
import { ShutdownRouteError, type FrontendShutdown } from '../host/shutdown/engine.js';
import { fail, json, readJson } from './http-auth.js';

/**
 * /frontend/shutdown behind exact frontend Host/Origin and browser authority (fork 67).
 * One mutation at a time. Progress is answered from memory, so polling it reaches no host.
 */
export function shutdownHandler(control: FrontendShutdown | undefined) {
  let mutating = false;
  let reviewing = 0;
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    authorised: () => boolean,
    signal: AbortSignal,
  ) => {
    if (!control) return fail(res, 404, 'shutdown_unavailable');
    if (req.method !== 'GET' && req.method !== 'POST') return fail(res, 405, 'method_not_allowed');
    const url = new URL(req.url!, 'http://localhost');
    const query = frontendShutdownQuerySchema.parse(Object.fromEntries(url.searchParams));
    if (
      [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length > 1) ||
      (req.method === 'POST' && url.search)
    )
      return fail(res, 400, 'bad_request');
    const body =
      req.method === 'POST' ? frontendShutdownPostSchema.parse(await readJson(req)) : null;
    if (!authorised()) return fail(res, 401, 'browser_rejected');
    if (!body && query.attempt) {
      const progress = control.progress(query.attempt);
      if (progress === undefined) return fail(res, 404, 'shutdown_unknown');
      // The daemon was lost mid-attempt: what stopped is unknown, and nothing is guessed.
      if (progress === null) return fail(res, 503, 'shutdown_unavailable');
      return json(res, 200, progress);
    }
    if (body && mutating) return fail(res, 409, 'shutdown_busy');
    if (!body && reviewing >= 2) return fail(res, 409, 'shutdown_busy');
    if (body) mutating = true;
    else reviewing++;
    try {
      if (!body) return json(res, 200, await control.review(authorised, signal));
      if ('abandon' in body)
        return json(res, 200, await control.abandon(body.abandon, authorised, signal));
      // Accepted by the daemon: the attempt runs on without this request.
      return json(res, 202, await control.start(body, authorised, signal));
    } catch (error) {
      // Helper and SSH output may name private paths. Only the route's own code is sent.
      if (error instanceof ShutdownRouteError) return fail(res, error.status, error.code);
      return fail(res, 503, 'shutdown_unavailable');
    } finally {
      if (body) mutating = false;
      else reviewing--;
    }
  };
}

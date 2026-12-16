/**
 * Closes the connection of a refused request whose body is still arriving (X2
 * review). The daemon sets Node's `requestTimeout` to 0 so a multi-hour export
 * upload is not cut. Once a request is answered, Node keeps reading and
 * dropping the rest of its body and keeps the connection open while bytes
 * come, so without this a client with no credential could hold a connection
 * for ever by sending a byte every few minutes.
 *
 * A 401 or 403 whose body has not ended gets `REFUSED_BODY_GRACE_MS` for it to
 * end, then the connection is destroyed. The grace lets an honest client that
 * already sent its body read the answer. One timer per such connection, cleared
 * when the body ends or the connection closes. No other answer is affected:
 * an authorised client's slow body is left as it was.
 */
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

/** How long a refused request's body may go on arriving. */
export const REFUSED_BODY_GRACE_MS = 30_000;

export interface RefusedBodyTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: RefusedBodyTimers = {
  set: (callback, ms) => {
    const timer = setTimeout(callback, ms);
    timer.unref();
    return timer;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function closeRefusedBodies(
  server: Pick<Server, 'on'>,
  timers: RefusedBodyTimers = realTimers,
): void {
  server.on('request', (request: IncomingMessage, response: ServerResponse) => {
    response.once('finish', () => {
      if (request.complete) return;
      if (response.statusCode !== 401 && response.statusCode !== 403) return;
      const socket = request.socket;
      const timer = timers.set(() => {
        if (!request.complete) socket.destroy();
      }, REFUSED_BODY_GRACE_MS);
      const clear = () => timers.clear(timer);
      request.once('end', clear);
      socket.once('close', clear);
    });
  });
}

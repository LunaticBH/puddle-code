import { z } from 'zod';
import {
  historyRouteUrl,
  removeRouteFile,
  routeFilePath,
  writeRouteFile,
  type RouteFileOps,
} from '../history/route-file.js';
import { PEER_REPLY_PATTERN, PEER_TOKEN_PATTERN } from '../security/peer-token.js';

/**
 * The peer route file (peer agents X10, roadmap 3.3): one line in
 * `runtimes/<runtime id>/` telling that runtime's pinned peer helper where
 * Puddle listens, its token, the reply key that proves the daemon is real and
 * the grant's scope. It is host storage, not a wire shape, and no launch
 * variable carries it, so a grant changes no launch record. Helper 1
 * (`peers/helper/puddle-peer.mjs`) reads it on every call and depends on
 * three facts tested here: it sits in the runtime folder (the parent of
 * `helpers/`), its content is exactly `JSON.stringify(route) + '\n'` with
 * these five keys and no other, and the port is written in plain decimal.
 * Change none of them without bumping `peerHelper`.
 *
 * Owner-only means private to the OS user, not to one runtime: every chat
 * runs as that user and can read any other runtime's file (roadmap 2.7, 3.1).
 */
export const PEER_ROUTE_FILE = 'peer-route.json';
export const PEER_ROUTE_TEMPORARY = 'peer-route.json.tmp';

export const peerRouteSchema = z.strictObject({
  version: z.literal(1),
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/),
  token: z.string().regex(PEER_TOKEN_PATTERN),
  reply: z.string().regex(PEER_REPLY_PATTERN),
  scope: z.enum(['caller', 'child']),
});
export type PeerRoute = z.infer<typeof peerRouteSchema>;

/** The file's path. It validates the id and creates nothing. */
export function peerRoutePath(home: string, runtimeId: string): string {
  return routeFilePath(home, runtimeId, PEER_ROUTE_FILE);
}

/** The same address as the history route: loopback and the daemon's port. */
export const peerRouteUrl = historyRouteUrl;

/**
 * Writes the route with the history route's private writer: a fixed
 * temporary file, a rename, private folders checked first. Never throws.
 */
export async function writePeerRoute(
  home: string,
  runtimeId: string,
  route: PeerRoute,
  options: { current(): boolean; files?: RouteFileOps; platform?: NodeJS.Platform },
): Promise<'written' | 'stale' | 'failed'> {
  if (!peerRouteSchema.safeParse(route).success) return 'failed';
  return writeRouteFile(home, runtimeId, PEER_ROUTE_FILE, route, options);
}

/** Removes the route and its temporary file. Never creates a folder and never throws. */
export function removePeerRoute(
  home: string,
  runtimeId: string,
  files?: RouteFileOps,
): Promise<'removed' | 'absent' | 'failed'> {
  return removeRouteFile(home, runtimeId, PEER_ROUTE_FILE, files);
}

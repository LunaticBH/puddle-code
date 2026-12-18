/** The session a project route names, else null. */
export function routeSession(route: string): string | null {
  return /\/session\/([^/]+)$/.exec(route)?.[1] ?? null;
}

/**
 * The history state a desktop project route writes (memory and history
 * M10d): the current entry's other fields, a fresh `key`, and router state
 * that names the session as a notification activation does. A reveal adds
 * M10a's `chatReveal` for that session, so the workspace's consumer runs as
 * for a local push. A route with no session ignores the reveal.
 *
 * The caller passes a fresh key on every write. M10a consumes a reveal once
 * per location key, so a reused key would drop a second reveal sent to the
 * same window, and a missing key reads as `default`, which an earlier entry
 * may share.
 */
export function projectRouteState(
  current: unknown,
  route: string,
  key: string,
  reveal?: { cursor: string },
): Record<string, unknown> {
  const session = routeSession(route);
  const base = typeof current === 'object' && current !== null ? current : {};
  return {
    ...base,
    key,
    usr: session
      ? {
          notificationSession: session,
          ...(reveal ? { chatReveal: { session, cursor: reveal.cursor } } : {}),
        }
      : null,
  };
}

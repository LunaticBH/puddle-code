import type { DesktopProjectRoute } from '@puddle/shared';
import { readChatReveal, type ChatRevealTarget } from '../../chat/reveal/state';
import { routeSession } from './route-state';

/**
 * The chat reveal a push carries for the session its path names, else null
 * (memory and history M10d). A reveal for another session is not a reveal
 * here: the workspace would never take it.
 */
export function routeReveal(path: string, state: unknown): ChatRevealTarget | null {
  const reveal = readChatReveal(state);
  if (!reveal || !/^\/project\/[0-9a-f]{10}\/session\//.test(path)) return null;
  return routeSession(path) === reveal.session ? reveal : null;
}

/**
 * The desktop project route request. It carries the reveal's cursor only to
 * a shell with the `chatReveal` capability, so an older shell never receives
 * the field.
 */
export function routeRequest(
  profileId: string,
  path: string,
  reveal: ChatRevealTarget | null,
  flag: boolean,
): DesktopProjectRoute {
  return reveal && flag
    ? { profileId, route: path, reveal: { cursor: reveal.cursor } }
    : { profileId, route: path };
}

export interface RevealAfterRouteInput {
  /** The push carried a reveal for its own session. */
  reveal: boolean;
  /** Main answered that another window handles the route. */
  handled: boolean;
  /** The shell has `windows.chatReveal`. */
  flag: boolean;
  /** This renderer took the reveal into its restored history entry. */
  carried: boolean;
  /** A newer routing intent replaced it before main answered. */
  superseded: boolean;
}

/**
 * What became of a reveal once main answered its route. `local`: not
 * handled, so the push runs here with its state. `carried`: the restore
 * took it in this window. `sent`: the shell forwarded it. `dropped`: handled
 * by a shell that cannot pass it on, so the source says so. A superseded
 * reveal says nothing, because the owner already moved on and the loss may
 * be that move's, not the shell's.
 */
export function revealAfterRoute(
  input: RevealAfterRouteInput,
): 'none' | 'local' | 'carried' | 'sent' | 'dropped' {
  if (!input.reveal) return 'none';
  if (!input.handled) return 'local';
  if (input.carried) return 'carried';
  if (input.superseded) return 'none';
  return input.flag ? 'sent' : 'dropped';
}

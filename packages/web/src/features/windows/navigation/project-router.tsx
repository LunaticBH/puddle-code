import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPath, UNSAFE_NavigationContext, useLocation } from 'react-router';
import { toast } from 'sonner';
import { desktopWindowRouteSchema } from '@puddle/shared';
import { desktopBridge } from '../../../lib/desktop';
import { toastError } from '../../../lib/transport/errors';
import { CHAT_REVEAL_LINES } from '../../chat/reveal/messages';
import { useCurrentProfileId } from '../../profile/profile-store';
import { desktopWindowContext } from '../window-context';
import { navigateProjectRoute } from './project-actions';
import { ApprovedRoutes, rendererOnlyRoute } from './renderer-routes';
import { revealAfterRoute, routeReveal, routeRequest } from './reveal-route';
import {
  clearRestoreReveal,
  holdRestoreReveal,
  releaseRestoreReveal,
  type RestoreReveal,
} from './restore-reveal';

/**
 * The renderer-only routes pushed in this renderer, for its whole life
 * (memory and history M10b). The router never sends a renderer-only route to
 * the bridge: pushed in any window, one opens there, and Back or Forward to
 * one pushed here renders with no ask. A reload, or a history entry from
 * before one, keeps it in the host window and returns a project or pane
 * window to its project quietly, as M7 decided for the archive.
 */
const pushedRoutes = new ApprovedRoutes();

/** Whether the shell forwards a project route's chat reveal (memory and history M10d). */
const chatRevealFlag = () => desktopBridge()?.windows?.chatReveal === true;

/**
 * Once main has answered a route that carried a chat reveal: releases this
 * call's restore slot and, when another window handles the route and this
 * shell cannot pass the reveal on, says so in this window. A reveal the
 * restore took here, or one a newer routing intent replaced, says nothing.
 */
function settleReveal(
  held: RestoreReveal | null,
  reveal: boolean,
  handled: boolean,
  flag: boolean,
): void {
  if (held) releaseRestoreReveal(held);
  const after = revealAfterRoute({
    reveal,
    handled,
    flag,
    carried: held?.carried ?? false,
    superseded: held?.superseded ?? false,
  });
  if (after === 'dropped') toast(CHAT_REVEAL_LINES.notCarried);
}

/** One routing boundary covers links, palette actions, notifications and history visits. */
export function ProjectWindowRouter({ children }: { children: ReactNode }) {
  const navigation = useContext(UNSAFE_NavigationContext);
  const location = useLocation();
  const profileId = useCurrentProfileId();
  const bridge = desktopBridge()?.windows?.projects;
  const context = desktopWindowContext();
  const approved = useRef<string | null>(null);
  const [, render] = useState(0);
  const intent = useRef(0);
  const key = `${profileId}:${location.pathname}`;
  const identity = context?.identity;
  const anchored =
    identity &&
    identity.kind !== 'host' &&
    (location.pathname === `/project/${identity.projectId}` ||
      location.pathname.startsWith(`/project/${identity.projectId}/session/`));
  if (context?.stagingTransfer || context?.stagingArrangement || anchored) approved.current = key;

  const value = useMemo(() => {
    if (!bridge || !profileId) return navigation;
    const intercept =
      (method: 'push' | 'replace'): typeof navigation.navigator.push =>
      (...args) => {
        const [to, state] = args;
        const path =
          (typeof to === 'string' ? to : createPath(to)).split(/[?#]/)[0] || location.pathname;
        // A replace to the path already shown is a view clearing its own
        // router state, not a routing intent, so it leaves the restore slot
        // alone. Every other push or replace replaces or clears it.
        const own = method === 'replace' && path === location.pathname;
        const reveal = desktopWindowRouteSchema.safeParse(path).success
          ? routeReveal(path, state)
          : null;
        const held = reveal
          ? holdRestoreReveal({
              profileId,
              route: path,
              ...reveal,
              carried: false,
              superseded: false,
            })
          : null;
        if (!reveal && !own) clearRestoreReveal();
        if (rendererOnlyRoute(path)) {
          const pushed = `${profileId}:${path}`;
          pushedRoutes.add(pushed);
          approved.current = pushed;
          // A replace to the path already shown is a view clearing its own
          // router state, not the owner asking for another place, so an
          // earlier push still waiting on the bridge is not dropped by it.
          if (method === 'push' || path !== location.pathname) ++intent.current;
          navigation.navigator[method](...args);
          return;
        }
        if (!desktopWindowRouteSchema.safeParse(path).success) {
          navigation.navigator[method](...args);
          return;
        }
        const request = ++intent.current;
        const flag = chatRevealFlag();
        void bridge
          .route(routeRequest(profileId, path, reveal, flag))
          .then((handled) => {
            // This describes this push, whatever came after it.
            settleReveal(held, reveal !== null, handled, flag);
            if (request !== intent.current || handled) return;
            approved.current = `${profileId}:${path}`;
            navigation.navigator[method](...args);
          })
          .catch((error: unknown) => {
            // A failed route keeps the router's error, with main's reason.
            if (held) releaseRestoreReveal(held);
            toastError(error);
          });
      };
    return {
      ...navigation,
      navigator: {
        ...navigation.navigator,
        push: intercept('push'),
        replace: intercept('replace'),
      },
    };
  }, [bridge, profileId, navigation, location.pathname]);

  useEffect(() => {
    if (!bridge || !profileId || approved.current === key || pushedRoutes.has(key)) return;
    let active = true;
    const fallback = () => {
      const identity = context?.identity;
      const route = identity && identity.kind !== 'host' ? `/project/${identity.projectId}` : '/';
      approved.current = `${profileId}:${route}`;
      navigateProjectRoute(route);
      render((value) => value + 1);
    };
    if (rendererOnlyRoute(location.pathname)) {
      if (context?.identity && context.identity.kind !== 'host') fallback();
      else {
        approved.current = key;
        render((value) => value + 1);
      }
      return;
    }
    // An unmediated visit or a `navigate-project` from another window may
    // carry a reveal M10a has not consumed yet. Holding it lets the restore
    // this route may start take it (memory and history M10d).
    const route = location.pathname;
    const reveal = routeReveal(route, location.state);
    const flag = chatRevealFlag();
    const held = reveal
      ? holdRestoreReveal({ profileId, route, ...reveal, carried: false, superseded: false })
      : null;
    if (!reveal) clearRestoreReveal();
    void bridge
      .route(routeRequest(profileId, route, reveal, flag))
      .then((handled) => {
        // Before `active`: a restore unmounts this router before main answers.
        settleReveal(held, reveal !== null, handled, flag);
        if (!active) return;
        if (handled) fallback();
        else {
          approved.current = key;
          render((value) => value + 1);
        }
      })
      .catch((error: unknown) => {
        if (held) releaseRestoreReveal(held);
        if (active) {
          toastError(error);
          fallback();
        }
      });
    return () => {
      active = false;
    };
  }, [bridge, profileId, key, location.pathname, context]);

  // Gate only unmediated initial/POP navigation. Normal route changes retain the
  // same Workspace instance; staged handoffs intentionally remount its models.
  if (bridge && profileId && approved.current !== key && !pushedRoutes.has(key)) return null;
  return (
    <UNSAFE_NavigationContext.Provider value={value}>{children}</UNSAFE_NavigationContext.Provider>
  );
}

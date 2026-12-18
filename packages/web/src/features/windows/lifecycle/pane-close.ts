type PaneCloseHandler = (signal: AbortSignal) => Promise<void>;

/**
 * A pane window showing a renderer-only route (memory and history M10b) has no
 * Workspace, so no handler. It closes at once when nothing needs review, and
 * otherwise returns to its project and runs the Workspace's review there.
 */
export interface PaneCloseAway {
  /** The project route to return to, or null when the window is not on a renderer-only route. */
  route(): string | null;
  /** Completes the close when nothing needs review. False when something does. */
  closeClean(): Promise<boolean>;
  navigate(route: string): Promise<void>;
}

/** How long a returning pane waits for its Workspace to register before giving up. */
export const PANE_CLOSE_RETURN_LIMIT_MS = 15_000;

let handler: PaneCloseHandler | null = null;
let away: PaneCloseAway | null = null;
let active: AbortController | null = null;
let registered: (() => void) | null = null;

export function registerPaneClose(handlerForWorkspace: PaneCloseHandler) {
  handler = handlerForWorkspace;
  const notify = registered;
  registered = null;
  notify?.();
  return () => {
    if (handler !== handlerForWorkspace) return;
    cancelPaneClose();
    handler = null;
  };
}

export function registerPaneCloseAway(value: PaneCloseAway) {
  away = value;
  return () => {
    if (away === value) away = null;
  };
}

export function cancelPaneClose() {
  active?.abort();
  active = null;
}

/** Acknowledge dispatch immediately; a human dialogue never occupies the IPC queue. */
export function requestPaneClose(report: (error: unknown) => void) {
  if (active) return;
  const current = handler;
  const returning = current ? null : away;
  if (!current && returning?.route() == null)
    throw new Error('Wait for this pane to finish loading before closing it');
  const attempt = new AbortController();
  active = attempt;
  void (current ? current(attempt.signal) : closeAway(returning!, attempt.signal))
    .catch(report)
    .finally(() => {
      if (active === attempt) active = null;
    });
}

async function closeAway(target: PaneCloseAway, signal: AbortSignal): Promise<void> {
  if (await target.closeClean()) return;
  if (signal.aborted) return;
  if (!handler) {
    const ready = registration(signal);
    // Read again after the await: the owner may have gone back already.
    const route = target.route();
    if (route !== null) await target.navigate(route);
    await ready;
  }
  if (signal.aborted || !handler) return;
  await handler(signal);
}

/** Resolves when a Workspace registers or the attempt is cancelled, bounded. */
function registration(signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', settle);
      if (registered === settle) registered = null;
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', settle);
      if (registered === settle) registered = null;
      reject(new Error('This pane is not ready to close'));
    }, PANE_CLOSE_RETURN_LIMIT_MS);
    registered = settle;
    signal.addEventListener('abort', settle, { once: true });
  });
}

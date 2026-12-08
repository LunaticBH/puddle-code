import type { DefaultOptions, QueryClient, onlineManager } from '@tanstack/react-query';

type OnlineManager = typeof onlineManager;

type SetOnline = (online: boolean) => void;
type Listen = (setOnline: SetOnline) => (() => void) | undefined;

export interface QueryHold {
  /** Reads pause, writes fail at once, and only release() brings the network back. */
  hold(): void;
  /** Returns how many paused writes were dropped unsent. */
  release(): number;
}

/** React Query's own browser listener: the window's online and offline events. */
export const browserOnlineListener: Listen = (setOnline) => {
  if (typeof window === 'undefined') return undefined;
  const online = () => setOnline(true);
  const offline = () => setOnline(false);
  window.addEventListener('online', online, false);
  window.addEventListener('offline', offline, false);
  return () => {
    window.removeEventListener('online', online);
    window.removeEventListener('offline', offline);
  };
};

/**
 * Holds React Query while the window shows Puddle stopped. Reads pause rather than fail. A
 * write never waits to be sent to the next daemon: it fails at once, and a write that paused
 * anyway (its options read before the hold) is dropped at release, never resumed.
 */
export function createQueryHold(deps: {
  client: QueryClient;
  online: OnlineManager;
  listen: Listen;
}): QueryHold {
  let saved: DefaultOptions | null = null;
  return {
    hold() {
      if (saved) return;
      saved = deps.client.getDefaultOptions();
      deps.client.setDefaultOptions({
        ...saved,
        mutations: { ...saved.mutations, networkMode: 'always' },
      });
      // A browser online event must not lift the hold, or resume what it paused.
      deps.online.setEventListener(() => undefined);
      deps.online.setOnline(false);
    },
    release() {
      if (!saved) return 0;
      deps.client.setDefaultOptions(saved);
      saved = null;
      const cache = deps.client.getMutationCache();
      const paused = cache.getAll().filter((mutation) => mutation.state.isPaused);
      for (const mutation of paused) cache.remove(mutation);
      deps.online.setEventListener(deps.listen);
      deps.online.setOnline(true);
      return paused.length;
    },
  };
}

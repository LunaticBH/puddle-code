import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * Lists that no event keeps current: only Puddle's own actions change them, and a return to the
 * window reads nothing (roadmap responsiveness D5). When one window changes one, the other
 * windows on the same origin read it again through a BroadcastChannel, so a project added in one
 * desktop window shows in the others at once. Only a mounted query reads, and a window held
 * offline by Shut down pauses the read. Changes from another client (another frontend, the CLI)
 * do not arrive this way: `projects`, `repos` and `accounts` also read again on focus for them.
 */
export const SHARED_ROOTS: ReadonlySet<string> = new Set([
  'profiles',
  'profile-settings',
  'accounts',
  'repos',
  'projects',
  'project',
  'project-catalogue',
  'scratchpad',
  'layouts',
  'config',
  'compilation-settings',
  'compilation-defaults',
  // The history skill report (fork 94) follows a settings change in every window (T14).
  'history-skill',
]);

/** The longest key a message may carry, and the longest text part of one. */
const MAX_PARTS = 4;
const MAX_TEXT = 200;

type Part = string | number;

export interface InvalidationChannel {
  post(data: unknown): void;
  listen(listener: (data: unknown) => void): () => void;
}

/** The leading plain parts of a key: a part that is not text or a number ends it. */
export function sharedKey(key: QueryKey): Part[] {
  const parts: Part[] = [];
  for (const part of key) {
    if (typeof part !== 'string' && typeof part !== 'number') break;
    parts.push(part);
  }
  return parts;
}

/** A message from another window, or null when it is not a key of a shared list. */
function parse(data: unknown): Part[] | null {
  if (!Array.isArray(data) || data.length === 0 || data.length > MAX_PARTS) return null;
  if (typeof data[0] !== 'string' || !SHARED_ROOTS.has(data[0])) return null;
  for (const part of data) {
    if (typeof part === 'string' && part.length <= MAX_TEXT) continue;
    if (typeof part === 'number' && Number.isFinite(part)) continue;
    return null;
  }
  return data as Part[];
}

export function createWindowInvalidation(open: () => InvalidationChannel | null) {
  // One channel for posting and listening: a window never hears its own post on it.
  let channel: InvalidationChannel | null | undefined;
  const opened = () => {
    if (channel === undefined) channel = open();
    return channel;
  };
  const post = (key: QueryKey) => {
    const parts = sharedKey(key);
    if (parse(parts)) opened()?.post(parts);
  };
  return {
    /** Invalidate in this window and in every other window on the origin. */
    invalidate: (client: QueryClient, key: QueryKey): Promise<void> => {
      post(key);
      return client.invalidateQueries({ queryKey: key });
    },
    /** Set this window's copy and have every other window read it again. */
    set: <T>(
      client: QueryClient,
      key: QueryKey,
      data: T | ((old: T | undefined) => T | undefined),
    ): void => {
      client.setQueryData<T>(key, data);
      post(key);
    },
    /** Read again what another window changed. Returns the stop. */
    listen: (client: QueryClient): (() => void) => {
      const listening = opened();
      if (!listening) return () => undefined;
      return listening.listen((data) => {
        const key = parse(data);
        if (key) void client.invalidateQueries({ queryKey: key });
      });
    },
  };
}

const CHANNEL = 'puddle-queries';

const windowInvalidation = createWindowInvalidation(() => {
  if (typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel(CHANNEL);
  const listeners = new Set<(data: unknown) => void>();
  channel.onmessage = (event: MessageEvent<unknown>) => {
    for (const listener of listeners) listener(event.data);
  };
  return {
    post: (data) => channel.postMessage(data),
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

export const invalidateEverywhere = windowInvalidation.invalidate;
export const setEverywhere = windowInvalidation.set;
export const listenForOtherWindows = windowInvalidation.listen;

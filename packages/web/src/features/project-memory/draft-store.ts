/**
 * The owner's unsaved memory text, kept per window (memory and history M18b,
 * contract R5 and W8). Framework-free. Nothing here sends anything to the
 * host or logs a text.
 *
 * Typing puts a draft in memory only. The window's `sessionStorage`, which
 * the browser clears when the window closes, gets every draft on `pagehide`,
 * so a reload of the same window keeps them. Whenever a draft leaves the
 * store (a save, Discard changes, Take the file's version, a text edited
 * back to the file's own, the oldest dropped for a seventeenth), storage is
 * written again at once, so a saved or dropped text never comes back.
 */

/** At most this many drafts. A seventeenth drops the oldest by `at`. */
export const MEMORY_DRAFT_LIMIT = 16;
/** The `sessionStorage` key: `{ v: 1, drafts: [{ key, baseSha, text, at }] }`, newest first. */
export const MEMORY_DRAFTS_STORAGE_KEY = 'puddle-memory-drafts-1';

export interface MemoryDraft {
  /** The SHA-256 of the file text the owner's text was typed over. */
  baseSha: string;
  text: string;
  /** When it was last put, in milliseconds. */
  at: number;
}

export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
/** Adds a `pagehide` listener and returns its remover. */
export type DraftListen = (type: 'pagehide', fn: () => void) => () => void;

/**
 * A draft's key, scoped to host (`projectCacheScope()`), profile
 * (`useCurrentProfileId() ?? ''`), project, place and file.
 */
export function memoryDraftKey(
  scope: string,
  profileId: string,
  projectId: string,
  placeId: string,
  name: string,
): string {
  return [scope, profileId, projectId, placeId, name].join('\u0000');
}

const SHA = /^[0-9a-f]{64}$/;
const EMPTY: readonly string[] = Object.freeze([]);

function storedDrafts(raw: string | null): Array<[string, MemoryDraft]> {
  if (raw === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof value !== 'object' || value === null) return [];
  const { v, drafts } = value as { v?: unknown; drafts?: unknown };
  if (v !== 1 || !Array.isArray(drafts)) return [];
  const kept: Array<[string, MemoryDraft]> = [];
  for (const entry of drafts as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { key, baseSha, text, at } = entry as Record<string, unknown>;
    if (typeof key !== 'string' || typeof baseSha !== 'string' || !SHA.test(baseSha)) continue;
    if (typeof text !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) continue;
    kept.push([key, { baseSha, text, at }]);
  }
  return kept;
}

const newestFirst = (a: [string, MemoryDraft], b: [string, MemoryDraft]) => b[1].at - a[1].at;

export class MemoryDrafts {
  private readonly drafts = new Map<string, MemoryDraft>();
  private readonly listeners = new Set<() => void>();
  private readonly storage: DraftStorage | null;
  private readonly listen: DraftListen;
  private snapshot: readonly string[] = EMPTY;
  private unlisten: (() => void) | null = null;
  private disposed = false;

  constructor(options: { storage: DraftStorage | null; listen: DraftListen }) {
    this.storage = options.storage;
    this.listen = options.listen;
    let raw: string | null;
    try {
      raw = this.storage?.getItem(MEMORY_DRAFTS_STORAGE_KEY) ?? null;
    } catch {
      raw = null;
    }
    // Newest first, so a repeated key keeps its newest entry and the limit keeps the newest.
    for (const [key, draft] of storedDrafts(raw).sort(newestFirst)) {
      if (this.drafts.size >= MEMORY_DRAFT_LIMIT) break;
      if (!this.drafts.has(key)) this.drafts.set(key, draft);
    }
    this.snapshot = this.drafts.size === 0 ? EMPTY : Object.freeze([...this.drafts.keys()]);
    this.hold();
  }

  get(key: string): MemoryDraft | null {
    return this.drafts.get(key) ?? null;
  }

  /** Keeps a draft in memory. It never writes storage, so typing costs no storage write. */
  put(key: string, draft: MemoryDraft): void {
    if (this.disposed) return;
    const added = !this.drafts.has(key);
    let dropped = false;
    if (added && this.drafts.size >= MEMORY_DRAFT_LIMIT) {
      const oldest = [...this.drafts].sort((a, b) => a[1].at - b[1].at)[0]![0];
      this.drafts.delete(oldest);
      dropped = true;
    }
    this.drafts.set(key, { baseSha: draft.baseSha, text: draft.text, at: draft.at });
    if (!added) return;
    if (dropped) this.flush();
    this.changed();
  }

  /** Drops a draft and writes storage at once, so it never comes back. */
  remove(key: string): void {
    if (this.disposed || !this.drafts.delete(key)) return;
    this.flush();
    this.changed();
  }

  /** The same frozen array until a key is added or removed. */
  keys(): readonly string[] {
    return this.snapshot;
  }

  /** Hears a key added or removed, never a changed text. Returns the remover. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Writes every draft, newest first, leaving the oldest out until it fits. Never throws. */
  flush(): void {
    const storage = this.storage;
    if (storage === null) return;
    const entries = [...this.drafts].sort(newestFirst);
    while (entries.length > 0) {
      const drafts = entries.map(([key, draft]) => ({ key, ...draft }));
      try {
        storage.setItem(MEMORY_DRAFTS_STORAGE_KEY, JSON.stringify({ v: 1, drafts }));
        return;
      } catch {
        entries.pop();
      }
    }
    try {
      storage.removeItem(MEMORY_DRAFTS_STORAGE_KEY);
    } catch {
      // Nothing left to keep, and nothing more to try.
    }
  }

  /** Stops the `pagehide` listener and every subscriber. The drafts stay in memory. */
  dispose(): void {
    this.disposed = true;
    this.unlisten?.();
    this.unlisten = null;
    this.listeners.clear();
  }

  private changed(): void {
    this.snapshot = this.drafts.size === 0 ? EMPTY : Object.freeze([...this.drafts.keys()]);
    this.hold();
    for (const listener of [...this.listeners]) listener();
  }

  /** Listens for `pagehide` only while a draft is held. */
  private hold(): void {
    if (this.disposed) return;
    if (this.drafts.size > 0 && this.unlisten === null)
      this.unlisten = this.listen('pagehide', () => this.flush());
    else if (this.drafts.size === 0 && this.unlisten !== null) {
      this.unlisten();
      this.unlisten = null;
    }
  }
}

function windowStorage(): DraftStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    // A browser can refuse storage access outright.
    return null;
  }
}

const windowListen: DraftListen = (type, fn) => {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(type, fn);
  return () => window.removeEventListener(type, fn);
};

/** This window's drafts. */
export const memoryDrafts = new MemoryDrafts({ storage: windowStorage(), listen: windowListen });

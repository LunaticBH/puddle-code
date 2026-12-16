/**
 * The chat list's cache in the history worker (memory and history M6, X1
 * F16): one profile's sorted manifest and superseded counts, as the last list
 * read them. It lives in this small module, with no `@puddle/shared` import,
 * so the worker can drop it before any other task without loading the list.
 * At the archive's cap it holds about 75 MiB, which an import must not have
 * to share with its own copy of the manifest.
 */
import type { ManifestEntry } from './manifest.js';

export interface ListCache {
  key: string;
  entries: ManifestEntry[];
  /** Each entry's title in lower case, for `q`. */
  titles: string[];
  superseded: Map<string, number>;
}

/** The worker serves one profile, so one entry is enough. It dies with the worker. */
let cache: ListCache | null = null;

export function listCache(): ListCache | null {
  return cache;
}

export function setListCache(value: ListCache | null): void {
  cache = value;
}

/** Drops the cache, so its memory can be collected. */
export function dropListCache(): void {
  cache = null;
}

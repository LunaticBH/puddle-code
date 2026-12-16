/**
 * The history worker's one open index (memory and history M8a). A worker
 * thread serves one profile, so it holds at most one index, kept open between
 * slices. The runner calls `closeOpenIndex` before it ends the thread, so
 * draining a profile's worker (profile deletion, maintenance, shutdown) closes
 * the file first and leaves nothing open in the profile's folder.
 *
 * This module stays tiny and free of `better-sqlite3`: the worker's entry
 * imports it at start.
 */

interface OpenIndex {
  profilesDir: string;
  profile: string;
  close(): void;
}

let current: OpenIndex | null = null;

export function openIndexHandle(): OpenIndex | null {
  return current;
}

export function setOpenIndex(index: OpenIndex): void {
  closeOpenIndex();
  current = index;
}

/** Closes the open index, if any. True when one was open. */
export function closeOpenIndex(): boolean {
  const index = current;
  current = null;
  if (!index) return false;
  index.close();
  return true;
}

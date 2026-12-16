/**
 * The worker's open index (memory and history M8a): opened on the first index
 * task and kept between slices, closed by the `close` task or when the worker
 * ends (`handle.ts`). A request for another profile or folder closes the open
 * one first. A size cap given at open stays until the index is closed.
 */
import {
  closeIndex,
  openIndex,
  type HistoryIndex,
  type IndexOpen,
  type IndexOpenDeps,
  type IndexOpenInput,
} from './db.js';
import { nodeArchiveFs } from '../files.js';
import { closeOpenIndex, openIndexHandle, setOpenIndex } from './handle.js';

let current: HistoryIndex | null = null;

export async function holdIndex(
  input: IndexOpenInput,
  deps: IndexOpenDeps = {},
): Promise<IndexOpen> {
  const open = openIndexHandle();
  if (
    current &&
    open &&
    current.profile === input.profile &&
    current.profilesDir === input.profilesDir &&
    (input.maxBytes === undefined || input.maxBytes === current.maxBytes)
  ) {
    return { state: 'ready', index: current, rebuilt: null };
  }
  closeOpenIndex();
  const opened = await openIndex(input, deps);
  if (opened.state !== 'ready') return opened;
  const index = opened.index;
  current = index;
  setOpenIndex({
    profilesDir: index.profilesDir,
    profile: index.profile,
    close: () => {
      if (current === index) current = null;
      closeIndex(index);
    },
  });
  return opened;
}

/**
 * Closes the index and deletes it after SQLite proved it corrupt mid-use, so
 * the next open makes a fresh one. A delete that fails leaves the file for
 * the next open's own checks.
 */
export async function discardIndex(index: HistoryIndex, deps: IndexOpenDeps = {}): Promise<void> {
  closeOpenIndex();
  if (current === index) current = null;
  closeIndex(index);
  const fs = deps.fs ?? nodeArchiveFs;
  for (const path of [index.file, `${index.file}-journal`]) await fs.unlink(path).catch(() => {});
}

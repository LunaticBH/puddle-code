/**
 * Removes a chat folder that was never registered, within a bound (memory and
 * history M16a, contract C10 and V4). Only a folder directly under its root is
 * ever removed: any other path is a programming error and throws before any
 * file call. A folder that is a link, a junction, not a folder at all or not
 * the folder its maker saw is left alone.
 *
 * The walk is X3's `removeTree`, reused: it runs on the daemon's thread as
 * small asynchronous calls, so the thread stays free between them. Its signal
 * fires at the caller's signal or at the deadline, whichever comes first, and
 * the pause between its retries ends at once when it fires. So the call ends
 * within one file call of the deadline, never about 1.5 s later. The only
 * timer is that deadline, cleared when the call ends.
 *
 * The folder's identity (`dev`, `ino` and birth time) is a best-effort guard,
 * never a proof: on Windows the file id changes when a record is reused, while
 * on Linux an inode number can be reused at once and only a later birth time
 * tells a remade folder apart. A birth time of 0 means there is none to
 * compare: a file system without one, or libuv's fallback on Linux without
 * statx, where it is really the change time and every new entry moves it. Then
 * only `dev` and `ino` are compared. On a share with no stable file id it can
 * only refuse a removal, never widen one.
 *
 * Nothing is logged and nothing throws past the guard.
 */
import { isAbsolute, relative, resolve } from 'node:path';
import * as fsp from 'node:fs/promises';
import { removeTree, type TreeFs } from '../http/tree-removal.js';

/** The default bound: about 60,000 files at the rate X3 measured on Windows. */
export const CHAT_FOLDER_REMOVAL_MS = 10_000;

export type FolderRemovalCause = 'not_a_folder' | 'busy' | 'deadline' | 'stopped' | 'failed';
export type FolderRemoval = { removed: true } | { removed: false; cause: FolderRemovalCause };

export interface FolderIdentity {
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
}

export interface RemoveFolderOptions {
  /** The folder's parent. The path must be directly under it. */
  root: string;
  /**
   * The folder as its maker saw it, from `lstat(path, { bigint: true })`, with
   * `birthtimeNs` 0 when the maker saw no birth time that stays put.
   */
  identity?: FolderIdentity;
  signal?: AbortSignal;
  /** `CHAT_FOLDER_REMOVAL_MS` by default. */
  deadlineMs?: number;
  platform?: NodeJS.Platform;
  fs?: TreeFs;
  sleep?: (ms: number) => Promise<void>;
}

/** Codes that mean something else holds a file, after the walk's own retries. */
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? '';

function directlyUnder(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return (
    rel !== '' &&
    !rel.startsWith('..') &&
    !isAbsolute(rel) &&
    !rel.includes('/') &&
    !rel.includes('\\')
  );
}

export async function removeFolderBounded(
  path: string,
  options: RemoveFolderOptions,
): Promise<FolderRemoval> {
  if (!directlyUnder(options.root, path))
    throw new Error('removeFolderBounded refused a path that is not directly under its root');
  const fs = options.fs ?? fsp;

  let info;
  try {
    info = await fs.lstat(path, { bigint: true });
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return { removed: true };
    return { removed: false, cause: 'failed' };
  }
  // Node's lstat reports a Windows junction as a link, so it is never a folder here.
  if (!info.isDirectory()) return { removed: false, cause: 'not_a_folder' };
  const { identity } = options;
  if (
    identity &&
    (info.dev !== identity.dev ||
      info.ino !== identity.ino ||
      (identity.birthtimeNs !== 0n && info.birthtimeNs !== identity.birthtimeNs))
  )
    return { removed: false, cause: 'not_a_folder' };

  const controller = new AbortController();
  // Which fired first decides the cause, never the error the walk throws.
  const first: { cause: 'deadline' | 'stopped' | null } = { cause: null };
  const stop = (cause: 'deadline' | 'stopped') => {
    if (first.cause !== null) return;
    first.cause = cause;
    controller.abort(new Error(`chat folder removal ${cause}`));
  };
  const onCallerStop = () => stop('stopped');
  const { signal } = options;
  if (signal?.aborted) stop('stopped');
  else signal?.addEventListener('abort', onCallerStop, { once: true });
  const deadline = setTimeout(() => stop('deadline'), options.deadlineMs ?? CHAT_FOLDER_REMOVAL_MS);

  // A retry's pause that ends, with the signal's reason, as soon as the signal fires.
  const inner = options.sleep;
  const sleep = (ms: number) =>
    new Promise<void>((done, fail) => {
      const ended = controller.signal;
      if (ended.aborted) {
        fail(ended.reason);
        return;
      }
      let timer: NodeJS.Timeout | undefined;
      let settled = false;
      const settle = (aborted: boolean) => {
        if (settled) return;
        settled = true;
        ended.removeEventListener('abort', onAbort);
        if (timer) clearTimeout(timer);
        if (aborted) fail(ended.reason);
        else done();
      };
      const onAbort = () => settle(true);
      ended.addEventListener('abort', onAbort, { once: true });
      if (inner)
        inner(ms).then(
          () => settle(false),
          () => settle(true),
        );
      else timer = setTimeout(() => settle(false), ms);
    });

  try {
    await removeTree(path, {
      platform: options.platform,
      fs,
      sleep,
      signal: controller.signal,
    });
    return { removed: true };
  } catch (error) {
    if (first.cause !== null) return { removed: false, cause: first.cause };
    return { removed: false, cause: BUSY.has(codeOf(error)) ? 'busy' : 'failed' };
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', onCallerStop);
  }
}

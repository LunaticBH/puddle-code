/**
 * The archive's notice of a manifest rebuilt or reconciled by a task that
 * does not answer the owner (memory and history M8a review).
 *
 * The list's reply carries `rebuilt` once: on the read that rebuilt or
 * reconciled the manifest. The history index reads the same view
 * (`view.ts`), and when its pass comes first the list would find the manifest
 * already written and healthy, and say nothing of what was lost. So a view
 * that does not answer the owner first records its notice in
 * `manifest.rebuilt`, beside the manifest, and the next list says it and
 * removes the file. Notices kept by several passes before a list are merged:
 * a rebuild's reason wins over a reconcile, `lost` is their union, and the
 * counts are the latest.
 *
 * The file is tiny (`NOTICE_BYTES`), written by temp and rename, read with
 * `openRegular`, and checked here by hand: the worker's reader stays free of
 * the protocol package's values.
 */
import type { HistoryArchiveListResponse } from '@puddle/shared';
import { join } from 'node:path';
import { openRegular, replaceFile, type ArchiveFs, type RenameRetry } from '../files.js';

export const NOTICE_FILE = 'manifest.rebuilt';
/** The most a notice file may hold. A larger one is not a notice. */
export const NOTICE_BYTES = 4 * 1024;

export type RebuiltNotice = NonNullable<HistoryArchiveListResponse['rebuilt']>;

const REASONS: readonly RebuiltNotice['reason'][] = ['missing', 'corrupt', 'reconciled'];
const LOST: readonly RebuiltNotice['lost'][number][] = ['account_ids', 'continued_projects'];

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function parse(text: string): RebuiltNotice | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const notice = value as Record<string, unknown>;
  if (Object.keys(notice).sort().join(',') !== 'lost,omitted,reason,unreadable') return null;
  if (!REASONS.includes(notice.reason as RebuiltNotice['reason'])) return null;
  if (!Array.isArray(notice.lost) || notice.lost.length > LOST.length) return null;
  if (!notice.lost.every((item) => LOST.includes(item as RebuiltNotice['lost'][number])))
    return null;
  if (!isCount(notice.unreadable) || !isCount(notice.omitted)) return null;
  return notice as unknown as RebuiltNotice;
}

/** `later` over `earlier`: a rebuild's reason wins, `lost` joins, the counts are the latest. */
export function mergeNotices(
  earlier: RebuiltNotice | null,
  later: RebuiltNotice | null,
): RebuiltNotice | null {
  if (earlier === null) return later;
  if (later === null) return earlier;
  const lost = LOST.filter((item) => earlier.lost.includes(item) || later.lost.includes(item));
  return {
    reason: later.reason === 'reconciled' ? earlier.reason : later.reason,
    lost,
    unreadable: later.unreadable,
    omitted: later.omitted,
  };
}

export type NoticeRead =
  | { state: 'none' }
  | { state: 'notice'; notice: RebuiltNotice }
  /** Something at the name that is not a notice: it is removed like one. */
  | { state: 'invalid' }
  /** A passing fault: the file is kept for the next read. */
  | { state: 'fault' };

/** The kept notice in `claudeAppDir`. Never throws. */
export async function readNotice(fs: ArchiveFs, claudeAppDir: string): Promise<NoticeRead> {
  let opened;
  try {
    opened = await openRegular(fs, join(claudeAppDir, NOTICE_FILE));
  } catch {
    return { state: 'fault' };
  }
  if (opened.state === 'missing') return { state: 'none' };
  if (opened.state === 'unsafe') return { state: 'invalid' };
  try {
    if (opened.size > NOTICE_BYTES) return { state: 'invalid' };
    const buffer = Buffer.alloc(opened.size);
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await opened.handle.read(buffer, read, buffer.length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    const notice = parse(buffer.subarray(0, read).toString('utf8'));
    return notice ? { state: 'notice', notice } : { state: 'invalid' };
  } catch {
    return { state: 'fault' };
  } finally {
    await opened.handle.close().catch(() => {});
  }
}

/**
 * Records `notice`, merged with any kept one. False when it could not be
 * written: the caller then leaves the manifest as it found it, so the list
 * rebuilds or reconciles it again and says so itself.
 */
export async function keepNotice(
  fs: ArchiveFs,
  claudeAppDir: string,
  notice: RebuiltNotice,
  retry: RenameRetry,
): Promise<boolean> {
  const kept = await readNotice(fs, claudeAppDir);
  if (kept.state === 'fault') return false;
  const merged = mergeNotices(kept.state === 'notice' ? kept.notice : null, notice)!;
  try {
    const written = await replaceFile(
      fs,
      claudeAppDir,
      NOTICE_FILE,
      [JSON.stringify(merged)],
      retry,
    );
    return written === 'done';
  } catch {
    return false;
  }
}

/**
 * The kept notice for the list's reply, removed once read. A notice that
 * cannot be removed now is said again by the next list, never lost.
 */
export async function takeNotice(
  fs: ArchiveFs,
  claudeAppDir: string,
): Promise<RebuiltNotice | null> {
  const kept = await readNotice(fs, claudeAppDir);
  if (kept.state === 'none' || kept.state === 'fault') return null;
  if (kept.state === 'invalid') {
    // Only a regular file is removed. Anything else at the name stays, and is never read.
    const stats = await fs.lstat(join(claudeAppDir, NOTICE_FILE)).catch(() => null);
    if (!stats?.isFile()) return null;
  }
  // A file that cannot be removed now is said by the next list too: twice rather than never.
  await fs.unlink(join(claudeAppDir, NOTICE_FILE)).catch(() => {});
  return kept.state === 'notice' ? kept.notice : null;
}

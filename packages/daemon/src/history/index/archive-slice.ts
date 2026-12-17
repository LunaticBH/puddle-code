/**
 * Reading one slice of an archive chat (memory and history M8a), through
 * M6's reader by message number, with prose already unescaped by `parts.ts`.
 * The file is probed with `openRegular` first: a thrown fault is passing and
 * leaves the source for later. Nothing is written here.
 */
import { join } from 'node:path';
import { chatFile } from '../archive/manifest.js';
import { rebuildOffsets } from '../archive/offsets-rebuild.js';
import { readPage } from '../archive/reader.js';
import { isHistoryError } from '../errors.js';
import { openRegular } from '../files.js';
import { historyPaths, probeHistoryDir, type HistoryPaths } from '../paths.js';
import type { HistoryIndex } from './db.js';
import {
  ARCHIVE_PAGE_MESSAGES,
  INDEX_SLICE_BYTES,
  INDEX_SLICE_LINES,
  type CatchUpContext,
  type CatchUpDeps,
  type Read,
  type Row,
  type SourceRow,
} from './slice.js';
import { archiveText, artifactTexts } from './text.js';

/**
 * After the reader refused a chat as unsafe. M6's reader calls any failed
 * `lstat`, `realpath` or open unsafe, a passing `EMFILE` or a Windows sharing
 * violation included, so the folders and the file are probed again: only a
 * positive link or special file refuses the source (and so marks it gone).
 * Anything else leaves it for a later slice (M8a review).
 */
export async function refusedOrDeferred(
  deps: Pick<CatchUpDeps, 'fs'>,
  paths: HistoryPaths,
  uuid: string,
): Promise<Read> {
  try {
    const folders = await probeHistoryDir(paths, paths.conversations, deps.fs);
    if (folders === 'unsafe') return { kind: 'refused' };
    if (folders === 'missing') return { kind: 'missing' };
    if (folders === 'fault') return { kind: 'deferred' };
    const probe = await openRegular(deps.fs, join(paths.claudeApp, chatFile(uuid)));
    if (probe.state === 'ok') await probe.handle.close().catch(() => {});
    if (probe.state === 'unsafe') return { kind: 'refused' };
    if (probe.state === 'missing') return { kind: 'missing' };
  } catch {
    // A passing fault: below.
  }
  return { kind: 'deferred' };
}

export async function readArchive(
  index: HistoryIndex,
  source: SourceRow,
  context: CatchUpContext,
  deps: CatchUpDeps,
): Promise<Read> {
  const uuid = source.key;
  const paths = historyPaths(index.profilesDir, index.profile);
  if (source.position > 0 && source.indexed_digest !== source.digest) return { kind: 'reset' };
  // `openRegular` is the only way an archive file is opened by name: a thrown
  // fault is passing, and leaves the source for later.
  try {
    const probe = await openRegular(deps.fs, join(paths.claudeApp, chatFile(uuid)));
    if (probe.state === 'missing') return { kind: 'missing' };
    if (probe.state === 'unsafe') return { kind: 'refused' };
    await probe.handle.close().catch(() => {});
  } catch {
    return { kind: 'deferred' };
  }
  const reader = {
    paths,
    ...(deps.text ? { text: deps.text } : {}),
    rebuild: async (chat: string) => {
      await rebuildOffsets(
        { profilesDir: index.profilesDir, profile: index.profile, uuid: chat },
        { throwIfCancelled: () => context.throwIfCancelled() },
      );
    },
  };
  const rows: Row[] = [];
  let from = source.position + 1;
  let taken = 0;
  let bytes = 0;
  let done = false;
  let last = source.position;
  try {
    while (taken < INDEX_SLICE_LINES && bytes < INDEX_SLICE_BYTES) {
      context.throwIfCancelled();
      const page = await readPage(reader, uuid, {
        from,
        limit: Math.min(ARCHIVE_PAGE_MESSAGES, INDEX_SLICE_LINES - taken),
      });
      if (source.position === 0 && from === 1) {
        for (const artifact of artifactTexts(page.chat)) {
          rows.push({ ...artifact, offset: null, length: null, number: artifact.message });
          bytes += Buffer.byteLength(artifact.text);
        }
      }
      for (const message of page.messages) {
        context.throwIfCancelled();
        await deps.onItem?.(taken);
        taken += 1;
        const text = archiveText(message);
        if (!text) continue;
        rows.push({ ...text, offset: null, length: null, number: message.number });
        bytes += Buffer.byteLength(text.text);
      }
      if (page.last !== null) last = page.last;
      if (page.last === null || page.last >= page.total) {
        done = true;
        break;
      }
      from = page.last + 1;
    }
  } catch (error) {
    if (!isHistoryError(error)) return { kind: 'deferred' };
    if (error.code === 'history_worker_cancelled') throw error;
    if (error.code === 'history_archive_missing') return { kind: 'missing' };
    if (error.code === 'history_path_unsafe') return refusedOrDeferred(deps, paths, uuid);
    return { kind: 'deferred' };
  }
  return {
    kind: 'rows',
    rows,
    update: {
      position: last,
      indexed_digest: source.digest,
    },
    more: !done,
  };
}

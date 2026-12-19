/**
 * The manifest's `continued` record of one chat (memory and history M16c,
 * contract C1 and V19). It runs in the history worker after the continue's
 * commit point, as the task `continue-record`, and only adds: it never
 * rebuilds the manifest, never touches the pending file and never changes
 * another entry. The record is a cache. It can be missing after a failure, a
 * power loss or a rebuild, so no reader takes its absence as proof.
 *
 * After the rename the archive folder is synced, as the continue builder
 * syncs a folder: the temporary file is synced by `replaceFile`, the rename
 * is not, while register's SQLite commit is.
 *
 * A raw file error never leaves the task: a full volume becomes
 * `history_continue_storage_full` and any other fault `history_unavailable`,
 * so the thread is not retired. No path or title crosses the thread.
 */
import { join } from 'node:path';
import { isStorageFull } from '../../storage/errors.js';
import { ARCHIVE_CHATS, MANIFEST_FILE, readManifest, writeManifest } from '../archive/manifest.js';
import { HistoryError, isHistoryError } from '../errors.js';
import { nodeArchiveFs, realRenameRetry, type ArchiveFs, type RenameRetry } from '../files.js';
import { historyDirExists, historyPaths } from '../paths.js';
import { syncFolder } from './exclusive-file.js';

export interface ContinueRecordInput {
  profilesDir: string;
  profile: string;
  uuid: string;
  source_digest: string;
  project_id: string;
  created: string;
}

export interface ContinueRecordDeps {
  fs?: ArchiveFs;
  /** The rename's retry, and the platform the folder flush opens for. */
  retry?: RenameRetry;
}

export async function recordContinue(
  input: ContinueRecordInput,
  deps: ContinueRecordDeps = {},
): Promise<{ outcome: 'added' }> {
  const fs = deps.fs ?? nodeArchiveFs;
  const retry = deps.retry ?? realRenameRetry();
  const paths = historyPaths(input.profilesDir, input.profile);
  if (!(await historyDirExists(paths, paths.claudeApp, fs)))
    throw new HistoryError('history_continue_unrecorded');
  try {
    const read = await readManifest(fs, join(paths.claudeApp, MANIFEST_FILE), ARCHIVE_CHATS);
    if (read.state === 'newer') throw new HistoryError('history_archive_newer');
    if (read.state !== 'ok') throw new HistoryError('history_continue_unrecorded');
    const entry = read.entries.get(input.uuid);
    if (!entry) throw new HistoryError('history_continue_unrecorded');
    if (entry.source_digest !== input.source_digest)
      throw new HistoryError('history_archive_changed');
    if (entry.continued.some((record) => record.project_id === input.project_id))
      return { outcome: 'added' };
    entry.continued.push({ project_id: input.project_id, created: input.created });
    const written = await writeManifest(fs, paths.claudeApp, read.entries, retry);
    if (written === 'busy') throw new HistoryError('history_busy');
    await syncFolder(fs, paths.claudeApp, retry.platform);
    return { outcome: 'added' };
  } catch (error) {
    if (isHistoryError(error)) throw error;
    if (isStorageFull(error)) throw new HistoryError('history_continue_storage_full');
    throw new HistoryError('history_unavailable');
  }
}

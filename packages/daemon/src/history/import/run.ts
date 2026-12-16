/**
 * One import, run inside the history worker (memory and history M4, roadmap
 * section 4.2 and D17): read the staged export parts and archive every
 * conversation the reader offers, then write the manifest, `INDEX.md` and the
 * import's report. Everything that parses, hashes, renders or writes happens
 * here, never on the daemon's thread.
 *
 * The manifest, `INDEX.md` and the report are written at the end whatever
 * happened: after success, a cancel, a storage stop and a thrown error. A
 * newer manifest refuses the import before anything is written. A worker that
 * is terminated writes nothing more, and the next import adopts what it left.
 */
import { join } from 'node:path';
import { isStorageFull } from '../../storage/errors.js';
import { inspectStorage } from '../../storage/inspect.js';
import { INDEX_FILE, writeIndex } from '../archive/listing.js';
import {
  loadManifest,
  MANIFEST_FILE,
  readManifest,
  writeManifest,
  type ManifestRead,
} from '../archive/manifest.js';
import { applyPending, clearPending, readPending } from '../archive/pending.js';
import {
  importReportSchema,
  type ArchiveCounts,
  type ImportReport,
  type ImportStatus,
} from '../archive/report.js';
import { ArchiveStore, type ArchiveAccount } from '../archive/store.js';
import { HistoryError, isHistoryError, type HistoryErrorCode } from '../errors.js';
import {
  cleanTemporaries,
  errorCode,
  nodeArchiveFs,
  realRenameRetry,
  replaceFile,
  type ArchiveFs,
  type RenameRetry,
} from '../files.js';
import { ensureHistoryDir, historyDirExists, historyPaths, importPaths } from '../paths.js';
import { readExport } from './reader.js';
import { isStagedPart } from './staging.js';
import type { ImportReadReport } from './report.js';
import { StorageGuard, type StorageProbe } from './storage.js';

export interface ImportInput {
  profilesDir: string;
  profile: string;
  importId: string;
  /** The staged ZIP parts, in the order the owner gave them. Each lies directly in `staging`. */
  parts: string[];
  /** The import's staging folder, `history/imports/<id>`, holding `spool/`. */
  staging: string;
  account: ArchiveAccount | null;
  /** The import's time in ms, for superseded names and the report. */
  now: number;
}

export type ImportPhase = 'reading' | 'writing' | 'finishing';

export interface ImportProgress {
  phase: ImportPhase;
  /** Conversations handled so far. */
  done: number;
  /** Conversations the export offers, once every part has been read. */
  total: number | null;
  /** Bytes written to the archive and the spool. */
  bytes: number;
}

export interface ImportSummary {
  status: Exclude<ImportStatus, 'failed'>;
  counts: ArchiveCounts;
  /** Chats in the manifest afterwards. */
  chats: number;
  bytes: number;
  manifestRebuilt: boolean;
  reportWritten: boolean;
}

export interface ImportContext {
  readonly cancelled: boolean;
  progress(value: ImportProgress): void;
}

export interface ImportDeps {
  fs: ArchiveFs;
  platform: NodeJS.Platform;
  probe: StorageProbe;
  retry: RenameRetry;
  /** Lower caps and test hooks. */
  renderBytes?: number;
  chats?: number;
  checkBytes?: number;
  /** The manifest checkpoint interval, `IMPORT_CHECKPOINT` by default. */
  checkpoint?: { conversations: number; bytes: number };
  /** Runs after each offered conversation, for tests. */
  afterConversation?: (done: number) => Promise<void>;
  /** The time the report's `finished` records. */
  clock?: () => number;
}

/**
 * How often an import writes its manifest as it goes (X1, F8): after this
 * many changed chats or bytes written since the last write, whichever comes
 * first. A terminated import then loses at most one batch from the manifest,
 * and the next list adopts even that from the files.
 */
export const IMPORT_CHECKPOINT = { conversations: 1_000, bytes: 256 * 1024 * 1024 };

export function defaultImportDeps(platform: NodeJS.Platform = process.platform): ImportDeps {
  return { fs: nodeArchiveFs, platform, probe: inspectStorage, retry: realRenameRetry(platform) };
}

export async function runImport(
  input: ImportInput,
  context: ImportContext,
  deps: ImportDeps,
): Promise<ImportSummary> {
  const { fs } = deps;
  const started = new Date(input.now).toISOString();
  const paths = historyPaths(input.profilesDir, input.profile);
  const staging = importPaths(paths, input.importId);
  if (
    staging.dir !== input.staging ||
    !input.parts.every((part) => isStagedPart(staging.dir, part)) ||
    !(await historyDirExists(paths, staging.spool, fs))
  ) {
    throw new HistoryError('history_path_unsafe');
  }
  // A newer manifest refuses the import before anything is made, cleaned or
  // written: its temp and aside entries may be a newer Puddle's work (M4 review).
  let earlier: ManifestRead | undefined;
  if (await historyDirExists(paths, paths.claudeApp, fs)) {
    earlier = await readManifest(fs, join(paths.claudeApp, MANIFEST_FILE), deps.chats);
    if (earlier.state === 'newer') throw new HistoryError('history_archive_newer');
  }
  const archiveDirs = [paths.claudeApp, paths.conversations, paths.artifacts, paths.reports];
  for (const dir of archiveDirs) await ensureHistoryDir(paths, dir, fs);
  let temporariesLeft = 0;
  for (const dir of archiveDirs) temporariesLeft += await cleanTemporaries(fs, dir);

  const manifest = await loadManifest(
    fs,
    paths.claudeApp,
    paths.conversations,
    input.now,
    deps.chats,
    earlier,
  );
  // Chats an earlier import changed but never recorded: read again before anything else.
  const pending = await readPending(fs, paths.claudeApp);
  const applied = await applyPending(fs, paths.conversations, manifest.entries, pending);
  if (pending.state === 'unsafe') {
    // Something other than a file stands where pending lines go. Every entry
    // was read again above: record that now and set the thing aside, before
    // any chat is written, so each chat can still be named (X1 review).
    let written;
    try {
      written = await writeManifest(fs, paths.claudeApp, manifest.entries, deps.retry);
    } catch (caught) {
      if (isStorageFull(caught)) throw new HistoryError('history_import_storage_full');
      throw caught;
    }
    if (written === 'busy') throw new HistoryError('history_busy');
    if (!(await clearPending(fs, paths.claudeApp, input.now))) {
      throw new HistoryError('history_path_unsafe');
    }
  }
  const guard = new StorageGuard([paths.claudeApp, staging.dir], deps.probe, deps.checkBytes);
  const store = new ArchiveStore({
    fs,
    paths,
    platform: deps.platform,
    now: input.now,
    account: input.account,
    entries: manifest.entries,
    spoolDir: staging.spool,
    retry: deps.retry,
    written: (bytes) => guard.add(bytes),
    stopped: () => guard.stopped,
    cancelled: () => context.cancelled,
    ...(deps.renderBytes !== undefined ? { renderBytes: deps.renderBytes } : {}),
    ...(deps.chats !== undefined ? { chats: deps.chats } : {}),
  });

  if (applied.changed) store.dirty = true;
  const checkpoint = deps.checkpoint ?? IMPORT_CHECKPOINT;
  let checkpointChanges = 0;
  let checkpointBytes = 0;
  /**
   * Writes the manifest when a batch is due, or at once after a chat whose
   * pending line could not be written (X1 review). A failed write is retried
   * at the next batch.
   */
  const maybeCheckpoint = async () => {
    const forced = store.unrecorded;
    store.unrecorded = false;
    const changes = store.changes - checkpointChanges;
    if (!forced) {
      if (changes === 0) return;
      if (changes < checkpoint.conversations && guard.bytes - checkpointBytes < checkpoint.bytes)
        return;
    }
    checkpointChanges = store.changes;
    checkpointBytes = guard.bytes;
    if (await attempt(() => writeManifest(fs, paths.claudeApp, store.entries, deps.retry))) {
      await clearPending(fs, paths.claudeApp, input.now);
    }
  };

  let status: ImportStatus = 'completed';
  let error: HistoryErrorCode | null = null;
  let thrown: unknown = null;
  let reader: ImportReadReport | null = null;
  let done = 0;
  let total: number | null = null;
  const progress = (phase: ImportProgress['phase']) =>
    context.progress({ phase, done, total, bytes: guard.bytes });
  progress('reading');
  try {
    reader = await readExport(
      {
        parts: input.parts,
        spool: staging.spool,
        cancelled: () => context.cancelled || guard.stopped,
        written: (bytes) => guard.add(bytes),
      },
      {
        conversation: async (item) => {
          total = item.total;
          // A conversation boundary: a storage stop or a cancel ends the import here.
          await guard.boundary();
          if (context.cancelled) throw new HistoryError('history_import_cancelled');
          await store.conversation(item);
          await maybeCheckpoint();
          done++;
          progress('writing');
          await deps.afterConversation?.(done);
        },
      },
    );
  } catch (caught) {
    if (
      guard.stopped ||
      isStorageFull(caught) ||
      codeOf(caught) === 'history_import_storage_full'
    ) {
      status = 'storage_full';
      error = 'history_import_storage_full';
    } else if (context.cancelled && isCancel(caught)) {
      status = 'cancelled';
    } else {
      status = 'failed';
      error = codeOf(caught);
      thrown = caught;
    }
  }

  if (status === 'completed' && reader && noConversations(reader)) {
    // Nothing to import: almost always the wrong file or a broken one. The
    // owner sees it as a failure in the state, the event and the list, without
    // reading the report. A whole, empty `conversations.json` still completes (X2).
    status = 'failed';
    error = 'history_import_unreadable';
    thrown = new HistoryError('history_import_unreadable');
  }

  progress('finishing');
  // An artifacts folder moved aside and not put back: tried once more now (X1).
  if (store.asideLeft) temporariesLeft += await cleanTemporaries(fs, paths.artifacts);
  const rebuilt = manifest.rebuilt !== null;
  let manifestWritten = false;
  if (store.dirty || rebuilt) {
    manifestWritten = await attempt(() =>
      writeManifest(fs, paths.claudeApp, store.entries, deps.retry),
    );
  }
  // Every chat the pending file names is recorded now, or was never changed.
  if (manifestWritten || !(store.dirty || rebuilt)) {
    await clearPending(fs, paths.claudeApp, input.now);
  }
  let indexWritten = false;
  if (store.dirty || rebuilt || !(await exists(fs, join(paths.claudeApp, INDEX_FILE)))) {
    indexWritten = await attempt(() => writeIndex(fs, paths.claudeApp, store.entries, deps.retry));
  }
  let kept = 0;
  for (const uuid of store.entries.keys()) if (!store.offered.has(uuid)) kept++;
  const report: ImportReport = {
    version: 1,
    import_id: input.importId,
    status,
    error,
    started,
    finished: new Date((deps.clock ?? Date.now)()).toISOString(),
    counts: store.counts,
    skipped: store.skipped,
    skipped_omitted: store.skippedOmitted,
    artifacts: store.artifacts,
    missing_files: store.missingFiles,
    adopted: store.adopted,
    kept_from_earlier: kept,
    offsets_not_written: store.offsetsNotWritten,
    manifest: {
      chats: store.entries.size,
      written: manifestWritten,
      rebuilt: manifest.rebuilt && {
        reason: manifest.rebuilt.reason,
        unreadable: manifest.rebuilt.unreadable,
        omitted: manifest.rebuilt.omitted,
        lost: ['account_ids', 'continued_projects'],
        kept_as: manifest.rebuilt.keptAs,
      },
    },
    index_written: indexWritten,
    bytes_written: guard.bytes,
    temporaries_left: temporariesLeft,
    reader,
  };
  const reportWritten = await attempt(() =>
    replaceFile(
      fs,
      paths.reports,
      `${input.importId}.json`,
      [`${JSON.stringify(importReportSchema.parse(report), null, 2)}\n`],
      deps.retry,
    ),
  );
  if (status === 'failed') throw thrown;
  return {
    status,
    counts: store.counts,
    chats: store.entries.size,
    bytes: guard.bytes,
    manifestRebuilt: rebuilt,
    reportWritten,
  };
}

/**
 * Whether the reader met no conversation at all and no part held a whole
 * `conversations.json` of the right shape: missing, cut before its first
 * conversation, of the wrong shape or unopened in every part (X2).
 */
export function noConversations(reader: ImportReadReport): boolean {
  if (reader.conversations.read + reader.conversations.skipped > 0) return false;
  // Lists past their bound cannot say which member they held: assume a whole one.
  if (reader.problemsOmitted > 0) return false;
  const members = reader.parts.reduce((sum, part) => sum + part.read.conversations, 0);
  const faulty = [...reader.endedEarly, ...reader.badMembers].filter(
    (problem) => problem.member === 'conversations.json',
  ).length;
  return members - faulty <= 0;
}

function codeOf(error: unknown): HistoryErrorCode | null {
  return isHistoryError(error) ? error.code : null;
}

function isCancel(error: unknown): boolean {
  const code = codeOf(error);
  return code === 'history_import_cancelled' || code === 'history_worker_cancelled';
}

/** Runs a closing write. A failure, a full volume included, is reported as not written. */
async function attempt(write: () => Promise<'done' | 'busy'>): Promise<boolean> {
  try {
    return (await write()) === 'done';
  } catch {
    return false;
  }
}

async function exists(fs: ArchiveFs, path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ENOENT';
  }
}

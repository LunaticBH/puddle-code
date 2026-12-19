/**
 * The archive reads behind the continue preflight (memory and history M16b),
 * apart from `HistoryArchive`, which admits and caches them. Each is bounded:
 * the chat's front matter is one 8 KiB read, the manifest one record
 * (`manifest-entry.ts`), and the artifact folder one listing of at most
 * `CONTINUE_ARTIFACT_FILES` names and one `lstat` each within a deadline.
 * `lstat` opens no handle, so nothing here holds a file an import renames.
 *
 * Nothing here logs, keeps a timer or writes.
 */
import { join } from 'node:path';
import { continueEstimateContract } from '../worker/tasks/continue-contracts.js';
import type { ContinueArtifactCounts } from '../continue/artifacts.js';
import { CONTINUE_ARTIFACT_FILES } from '../continue/limits.js';
import { HistoryError, isHistoryError } from '../errors.js';
import type { HistoryPaths } from '../paths.js';
import { FRONT_MATTER_BYTES, parseFrontMatter } from './front-matter.js';
import type { ManifestLookup } from './manifest-entry.js';
import {
  listArtifactFolder,
  nodeTextReaderFs,
  openArchiveText,
  type TextReaderOptions,
} from './text-reader.js';

/** Estimates `HistoryArchive` keeps, by chat, source digest and chat file identity. */
export const CONTINUE_ESTIMATE_CACHE = 64;
/** The artifact folder's measuring deadline, checked before each `lstat`. */
export const CONTINUE_ROOM_SCAN_MS = 1_000;
/** `lstat` calls in flight while the artifact folder is measured. */
export const CONTINUE_ROOM_SCAN_CONCURRENCY = 8;
/** Continued records a cached lookup keeps: one more than a reply lists, so a cut shows. */
export const CONTINUE_RECORDS_KEPT = 51;

/** What the preflight knows of the chat file before it starts its reads. */
export interface ContinueFacts {
  size: number;
  source_digest: string;
  /** `dev:ino:size` of the chat file. A rewrite with the same digest changes it. */
  identity: string;
}

export type ImportRecord =
  | {
      state: 'known';
      account_id: number | null;
      /** Internal only, never sent: for the label match on a reused id. */
      account_label: string | null;
      continued: readonly { project_id: string; created: string }[];
      continued_total: number;
    }
  | {
      state: 'unknown';
      reason:
        | 'import_running'
        | 'not_recorded'
        | 'manifest_unreadable'
        | 'manifest_slow'
        | 'archive_changed';
    };

export type ContinueEstimateUnknown =
  | 'import_running'
  | 'history_busy'
  | 'stopped'
  | 'archive_changed'
  | 'too_many_artifacts'
  | 'unavailable';

/**
 * The counted cost. M15a's estimate reads the artifact table whole before its
 * clock is first checked, so the artifact counts are whole even when
 * `complete` is false.
 */
export type ContinueEstimate =
  | {
      state: 'known';
      parts: number;
      tokens: number;
      complete: boolean;
      artifacts: ContinueArtifactCounts;
    }
  | { state: 'unknown'; reason: ContinueEstimateUnknown };

export type ArtifactBytes =
  | { state: 'known'; bytes: number }
  | {
      state: 'unknown';
      reason: 'import_running' | 'too_many_artifacts' | 'artifacts_slow' | 'artifacts_unreadable';
    };

/** The chat file's front matter fields the preflight needs, one open and one read of at most 8 KiB. */
export async function readContinueFacts(
  paths: HistoryPaths,
  uuid: string,
  text: TextReaderOptions,
): Promise<ContinueFacts> {
  const chat = await openArchiveText(paths, { kind: 'chat', uuid }, text);
  let digest: string | null;
  const size = chat.size;
  try {
    digest =
      parseFrontMatter(await chat.read(0, Math.min(chat.size, FRONT_MATTER_BYTES)))
        ?.source_digest ?? null;
  } finally {
    await chat.close();
  }
  if (digest === null) throw new HistoryError('history_archive_changed');
  let stats;
  try {
    stats = await (text.fs ?? nodeTextReaderFs).lstat(join(paths.conversations, `${uuid}.md`));
  } catch {
    throw new HistoryError('history_archive_changed');
  }
  return { size, source_digest: digest, identity: `${stats.dev}:${stats.ino}:${stats.size}` };
}

/** A manifest lookup as the record of one chat version. */
export function importRecordOf(
  lookup: ManifestLookup,
  digest: string,
  total: number,
): ImportRecord {
  if (lookup.state === 'absent') return { state: 'unknown', reason: 'not_recorded' };
  if (lookup.state === 'unknown') return lookup;
  const entry = lookup.entry;
  if (entry.source_digest !== digest) return { state: 'unknown', reason: 'archive_changed' };
  return {
    state: 'known',
    account_id: entry.account?.id ?? null,
    account_label: entry.account?.label ?? null,
    continued: entry.continued.slice(0, CONTINUE_RECORDS_KEPT),
    continued_total: total,
  };
}

/** The reason a failed estimate gives. Anything that is not a history error is thrown on. */
export function estimateReason(error: unknown): ContinueEstimateUnknown {
  if (!isHistoryError(error)) throw error;
  switch (error.code) {
    case 'history_busy':
      return 'history_busy';
    case 'history_worker_draining':
    case 'history_import_draining':
    case 'history_continue_cancelled':
      return 'stopped';
    case 'history_archive_changed':
      return error.details.reason === 'artifact_folder' ? 'too_many_artifacts' : 'archive_changed';
    case 'history_archive_missing':
      return 'archive_changed';
    default:
      return 'unavailable';
  }
}

/** The worker's estimate, checked strictly. */
export function parseEstimate(reply: unknown): Extract<ContinueEstimate, { state: 'known' }> {
  const parsed = continueEstimateContract.output.safeParse(reply);
  if (!parsed.success) throw new HistoryError('history_worker_bad_message');
  return { state: 'known', ...parsed.data };
}

/** Bytes of every regular file in chat `uuid`'s artifact folder, within the deadline. */
export async function measureArtifactFolder(
  paths: HistoryPaths,
  uuid: string,
  text: TextReaderOptions,
  elapsed: () => number,
): Promise<ArtifactBytes> {
  const started = elapsed();
  let names: string[];
  try {
    names = await listArtifactFolder(paths, uuid, text);
  } catch {
    return { state: 'unknown', reason: 'artifacts_unreadable' };
  }
  if (names.length > CONTINUE_ARTIFACT_FILES)
    return { state: 'unknown', reason: 'too_many_artifacts' };
  const fs = text.fs ?? nodeTextReaderFs;
  const folder = join(paths.artifacts, uuid);
  let next = 0;
  let bytes = 0;
  let failed: 'artifacts_slow' | 'artifacts_unreadable' | null = null;
  const worker = async () => {
    while (failed === null && next < names.length) {
      if (elapsed() - started > CONTINUE_ROOM_SCAN_MS) {
        failed = 'artifacts_slow';
        return;
      }
      const name = names[next++]!;
      try {
        const stats = await fs.lstat(join(folder, name));
        if (stats.isFile() && !stats.isSymbolicLink()) bytes += stats.size;
      } catch {
        failed ??= 'artifacts_unreadable';
        return;
      }
    }
  };
  // Every worker settles before the answer, so no `lstat` of this read runs after it.
  await Promise.all(
    Array.from({ length: Math.min(CONTINUE_ROOM_SCAN_CONCURRENCY, names.length) }, worker),
  );
  if (failed !== null) return { state: 'unknown', reason: failed };
  return { state: 'known', bytes };
}

/** A map that keeps at most `limit` entries, dropping the oldest inserted. */
export class BoundedCache<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly limit: number) {}

  get(key: string): V | undefined {
    return this.map.get(key);
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) this.map.delete(this.map.keys().next().value!);
  }

  /** Deletes every key that starts with `prefix`. */
  deletePrefix(prefix: string): void {
    for (const key of [...this.map.keys()]) if (key.startsWith(prefix)) this.map.delete(key);
  }
}

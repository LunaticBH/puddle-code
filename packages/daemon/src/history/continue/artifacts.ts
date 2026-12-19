/**
 * The state of each artifact row of a continued chat (memory and history
 * M15a, brief section 5, contract C14). A link row is `to_pull`. A recovered
 * row is `recovered` only when the archive's folder is proved current for
 * this chat version and holds its file within the size bound. Else it is
 * `held`, `too_large` or `missing`, and its content is never copied: the
 * transcript holds the calls that made it.
 *
 * Everything is read before the chat is streamed: the folder's mark, its
 * listing (at most `CONTINUE_ARTIFACT_FILES` names) and one `lstat` per named
 * file. So each row's state is known the moment the row is parsed.
 */
import { join } from 'node:path';
import { HistoryError } from '../errors.js';
import {
  ARTIFACT_SOURCE_BYTES,
  parseArtifactSource,
  recoveredArtifactState,
} from '../archive/artifact-source.js';
import type { ArchiveFrontMatter } from '../archive/front-matter.js';
import type { ArchiveTableRow } from '../archive/header.js';
import {
  listArtifactFolder,
  nodeTextReaderFs,
  openArchiveText,
  type ArchiveTextFile,
  type TextReaderOptions,
} from '../archive/text-reader.js';
import type { HistoryPaths } from '../paths.js';
import { CONTINUE_ARTIFACT_FILES } from './limits.js';

export type ContinueArtifactState = 'to_pull' | 'recovered' | 'held' | 'too_large' | 'missing';

export interface ContinueArtifactCounts {
  to_pull: { app_artifact: number; claude_code_artifact: number; other: number };
  recovered: number;
  held: number;
  too_large: number;
  missing: number;
}

/** One parsed table row with its state. `source` and `copy` are set only for `recovered`. */
export interface ContinueRow {
  number: number;
  kind: ArchiveTableRow['kind'];
  type: string;
  title: string;
  link: string;
  message: number | null;
  state: ContinueArtifactState;
  /** The archive's artifact file name. */
  source: string | null;
  /** The copy's name in `artifacts/`. */
  copy: string | null;
}

export function emptyArtifactCounts(): ContinueArtifactCounts {
  return {
    to_pull: { app_artifact: 0, claude_code_artifact: 0, other: 0 },
    recovered: 0,
    held: 0,
    too_large: 0,
    missing: 0,
  };
}

export function countRow(counts: ContinueArtifactCounts, row: ContinueRow): void {
  if (row.state !== 'to_pull') {
    counts[row.state]++;
  } else if (row.kind === 'app artifact') {
    counts.to_pull.app_artifact++;
  } else if (row.kind === 'Claude Code artifact') {
    counts.to_pull.claude_code_artifact++;
  } else {
    counts.to_pull.other++;
  }
}

/** The archive artifact folder as read before the stream. */
export interface ArtifactFolder {
  /** The `.puddle-source` mark, or null when there is none. */
  mark: string | null;
  /** Row number to the first file named `<n>-` in sort order. */
  files: Map<number, { name: string; size: number; regular: boolean }>;
}

const NAMED = /^([1-9][0-9]{0,8})-/;

/** The folder's mark, read through the guarded reader. */
export async function readArtifactMark(
  paths: HistoryPaths,
  uuid: string,
  text: TextReaderOptions,
): Promise<string | null> {
  let file: ArchiveTextFile;
  try {
    file = await openArchiveText(paths, { kind: 'artifact-source', uuid }, text);
  } catch (error) {
    if (error instanceof HistoryError && error.code === 'history_archive_missing') return null;
    throw error;
  }
  try {
    return parseArtifactSource(await file.read(0, Math.min(file.size, ARTIFACT_SOURCE_BYTES)));
  } finally {
    await file.close();
  }
}

/** The mark, the listing and one `lstat` per named file. */
export async function readArtifactFolder(
  paths: HistoryPaths,
  uuid: string,
  text: TextReaderOptions,
  checkpoint: () => Promise<void>,
): Promise<ArtifactFolder> {
  const mark = await readArtifactMark(paths, uuid, text);
  const names = await listArtifactFolder(paths, uuid, text);
  if (names.length > CONTINUE_ARTIFACT_FILES) {
    throw new HistoryError('history_archive_changed', { reason: 'artifact_folder' });
  }
  names.sort();
  const fs = text.fs ?? nodeTextReaderFs;
  const files: ArtifactFolder['files'] = new Map();
  let seen = 0;
  for (const name of names) {
    if (++seen % 256 === 0) await checkpoint();
    const match = NAMED.exec(name);
    if (!match) continue;
    const n = Number(match[1]);
    if (files.has(n)) continue;
    let size = 0;
    let regular = false;
    try {
      const stats = await fs.lstat(join(paths.artifacts, uuid, name));
      regular = stats.isFile() && !stats.isSymbolicLink();
      size = stats.size;
    } catch {
      // Gone since the listing: no file, so the row is missing.
    }
    files.set(n, { name, size, regular });
  }
  return { mark, files };
}

/**
 * The state of a table row. M15a choice: a named entry that is not a
 * regular file is `missing`, never followed.
 */
export function rowState(
  row: ArchiveTableRow,
  front: Pick<ArchiveFrontMatter, 'source_digest' | 'puddle_archive' | 'artifact_files'>,
  folder: ArtifactFolder,
  artifactBytes: number,
): { state: ContinueArtifactState; source: string | null } {
  if (row.url !== null) return { state: 'to_pull', source: null };
  if (row.copy === '') return { state: 'too_large', source: null };
  if (row.copy !== 'recovered from the chat' || row.message === null) {
    throw new HistoryError('history_archive_changed');
  }
  const named = folder.files.get(row.number);
  const held = recoveredArtifactState(front, folder.mark, named !== undefined);
  if (held === 'held') return { state: 'held', source: null };
  if (held === 'missing' || named === undefined || !named.regular) {
    return { state: 'missing', source: null };
  }
  if (named.size > artifactBytes) return { state: 'too_large', source: null };
  return { state: 'recovered', source: named.name };
}

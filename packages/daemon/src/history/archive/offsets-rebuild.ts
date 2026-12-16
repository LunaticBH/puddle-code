/**
 * Rebuilding a chat's offsets file (memory and history M6), run in the
 * history worker, never on the daemon's thread. One marker scan of the chat
 * file through the guarded text reader, then the offsets file is written the
 * way the archive store writes it: a temp file renamed into place.
 *
 * A link or anything but a regular file where the offsets file goes is
 * refused, never replaced. Records are positional: record `n` is the `n`th
 * marker, so a file whose markers are not numbered 1, 2, 3... stays stale for
 * the reader, which then answers `history_archive_changed`.
 */
import { join } from 'node:path';
import { HistoryError } from '../errors.js';
import {
  errorCode,
  nodeArchiveFs,
  realRenameRetry,
  type ArchiveFs,
  type RenameRetry,
} from '../files.js';
import { historyPaths } from '../paths.js';
import { MarkerScanner } from './fences.js';
import type { MessageOffset } from './format.js';
import { offsetsName, writeOffsets } from './offsets.js';
import { TEXT_CALL_BYTES, withArchiveText, type TextReaderOptions } from './text-reader.js';

export interface RebuildOffsetsInput {
  profilesDir: string;
  profile: string;
  uuid: string;
}

export interface RebuildOffsetsDeps {
  fs?: ArchiveFs;
  retry?: RenameRetry;
  text?: TextReaderOptions;
  /** Called between scan calls, so a drain stops a long scan. */
  throwIfCancelled?: () => void;
}

export async function rebuildOffsets(
  input: RebuildOffsetsInput,
  deps: RebuildOffsetsDeps = {},
): Promise<{ messages: number; bytes: number }> {
  const fs = deps.fs ?? nodeArchiveFs;
  const paths = historyPaths(input.profilesDir, input.profile);
  const { messages, bytes } = await withArchiveText(
    paths,
    { kind: 'chat', uuid: input.uuid },
    deps.text ?? {},
    async (file) => {
      const scanner = new MarkerScanner();
      for (let position = 0; position < file.size; position += TEXT_CALL_BYTES) {
        deps.throwIfCancelled?.();
        for await (const chunk of file.chunks(
          position,
          Math.min(TEXT_CALL_BYTES, file.size - position),
        ))
          scanner.push(chunk);
      }
      const markers = scanner.end();
      const out: MessageOffset[] = markers.map((marker, index) => ({
        number: index + 1,
        offset: marker.offset,
        length: (markers[index + 1]?.offset ?? file.size) - marker.offset,
        ...(marker.uuid === undefined ? {} : { uuid: marker.uuid }),
      }));
      return { messages: out, bytes: file.size };
    },
  );
  const target = join(paths.conversations, offsetsName(input.uuid));
  try {
    const stats = await fs.lstat(target);
    if (stats.isSymbolicLink() || !stats.isFile()) throw new HistoryError('history_path_unsafe');
  } catch (error) {
    if (error instanceof HistoryError) throw error;
    if (errorCode(error) !== 'ENOENT') throw new HistoryError('history_path_unsafe');
  }
  let written: 'done' | 'busy';
  try {
    written = await writeOffsets(
      fs,
      paths.conversations,
      input.uuid,
      bytes,
      messages,
      deps.retry ?? realRenameRetry(),
    );
  } catch {
    // A full volume or a refused write: typed, so nothing of the system message crosses.
    throw new HistoryError('history_worker_task_failed');
  }
  if (written === 'busy') throw new HistoryError('history_busy');
  return { messages: messages.length, bytes };
}

/**
 * `history/source.json`, the completion mark of a continue build (memory and
 * history M15a, brief section 9, contract C3 and C4). The builder writes it
 * last, after every other file and folder is synced, so "whole" is said only
 * when every file it describes reached the disk. A missing, unreadable or
 * invalid record is `part-way`, never `whole`. A fault that says nothing
 * about the record (`EACCES`, `EIO`, `EBUSY`) is thrown as
 * `history_unavailable`, never taken as an answer.
 */
import { join } from 'node:path';
import { z } from 'zod';
import { HistoryError } from '../errors.js';
import { errorCode, nodeArchiveFs, openRegular, type ArchiveFs } from '../files.js';
import { TITLE_CHARS } from '../archive/title.js';
import { CONTINUE_HISTORY_DIR } from './layout.js';
import { CONTINUE_SOURCE_BYTES } from './limits.js';

export const CONTINUE_SOURCE_FILE = 'history/source.json';

const archiveUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const continueArtifactCountsSchema = z
  .object({
    to_pull: z.object({ app_artifact: count, claude_code_artifact: count, other: count }).strict(),
    recovered: count,
    held: count,
    too_large: count,
    missing: count,
  })
  .strict();

export const continueSourceSchema = z
  .object({
    version: z.literal(1),
    complete: z.literal(true),
    uuid: archiveUuid,
    source_digest: z.string().startsWith('sha256:').max(80),
    archive_format: z.number().int().min(1),
    title: z
      .string()
      .max(4_000)
      .refine((title) => [...title].length <= TITLE_CHARS),
    title_cut: z.boolean(),
    messages: count,
    parts: count,
    outline_files: count,
    tokens: count,
    artifacts: continueArtifactCountsSchema,
    transcript_bytes: count,
    transcript_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    built_at: z.string().datetime(),
  })
  .strict();

export type ContinueSource = z.infer<typeof continueSourceSchema>;

export type ContinueSourceAnswer =
  { state: 'whole'; source: ContinueSource } | { state: 'part-way' } | { state: 'none' };

/** The record's bytes: two-space JSON with a final newline. */
export function continueSourceText(source: ContinueSource): string {
  return `${JSON.stringify(continueSourceSchema.parse(source), null, 2)}\n`;
}

function io(): HistoryError {
  return new HistoryError('history_unavailable', { reason: 'io' });
}

/** Reads the completion mark of the build in `folder`. */
export async function readContinueSource(
  folder: string,
  deps: { fs?: Pick<ArchiveFs, 'lstat' | 'open'> } = {},
): Promise<ContinueSourceAnswer> {
  const fs = deps.fs ?? nodeArchiveFs;
  const history = join(folder, CONTINUE_HISTORY_DIR);
  let stats;
  try {
    stats = await fs.lstat(history);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'none' };
    throw io();
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new HistoryError('history_path_unsafe');
  }
  let opened;
  try {
    opened = await openRegular(fs, join(folder, CONTINUE_SOURCE_FILE));
  } catch {
    throw io();
  }
  if (opened.state !== 'ok') return { state: 'part-way' };
  const { handle } = opened;
  let text: string;
  try {
    const buffer = Buffer.alloc(CONTINUE_SOURCE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > CONTINUE_SOURCE_BYTES) return { state: 'part-way' };
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
    } catch {
      return { state: 'part-way' };
    }
  } catch {
    throw io();
  } finally {
    await handle.close().catch(() => {});
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: 'part-way' };
  }
  const parsed = continueSourceSchema.safeParse(value);
  return parsed.success ? { state: 'whole', source: parsed.data } : { state: 'part-way' };
}

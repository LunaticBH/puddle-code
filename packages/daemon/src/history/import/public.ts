/**
 * What the owner may see of an import (memory and history M5): the service's
 * state and the worker's report projected into the public shapes of
 * application 28.77. Counts, fixed words, Puddle's ids and uuid-shaped
 * conversation ids only. A report file is read bounded and validated, and a
 * code the owner has no word for becomes `history_import_failed`.
 */
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import {
  HISTORY_IMPORT_ERRORS,
  HISTORY_IMPORT_MEMBERS,
  HISTORY_REPORT_LIST_LIMIT,
  historyImportReportSchema,
  type HistoryImportError,
  type HistoryImportReport,
} from '@puddle/shared';
import { importReportSchema, type ImportReport } from '../archive/report.js';
import type { MemberKind } from './report.js';
import type { HistoryErrorCode } from '../errors.js';
import { openRegular } from '../files.js';
import { historyDirExists, historyPaths, IMPORT_ID } from '../paths.js';

/** A report holds at most two lists of 1,000 entries and the reader's per-part counts. */
export const REPORT_FILE_BYTES = 4 * 1024 * 1024;

export function publicError(code: HistoryErrorCode | null): HistoryImportError | null {
  if (code === null) return null;
  return (HISTORY_IMPORT_ERRORS as readonly string[]).includes(code)
    ? (code as HistoryImportError)
    : 'history_import_failed';
}

/** The reader's member kinds and the public member names are one list (X2). */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const MEMBERS_MATCH: Same<MemberKind, (typeof HISTORY_IMPORT_MEMBERS)[number]> = true;
void MEMBERS_MATCH;

/** The internal report as the owner may see it. */
export function publicReport(report: ImportReport): HistoryImportReport {
  const reader = report.reader;
  return historyImportReportSchema.parse({
    id: report.import_id,
    state: report.status,
    error: publicError(report.error),
    started: report.started,
    finished: report.finished,
    counts: report.counts,
    skipped: report.skipped,
    skipped_omitted: report.skipped_omitted,
    unread: (reader?.skipped ?? []).slice(0, HISTORY_REPORT_LIST_LIMIT),
    unread_omitted:
      (reader?.skippedOmitted ?? 0) +
      Math.max(0, (reader?.skipped.length ?? 0) - HISTORY_REPORT_LIST_LIMIT),
    artifacts: report.artifacts,
    chats: report.manifest.chats,
    bytes_written: report.bytes_written,
    members: publicMembers(reader),
  });
}

/** What the reader met, as the owner may see it: fixed member names and counts (X2). */
function publicMembers(reader: ImportReport['reader']): HistoryImportReport['members'] {
  if (!reader) {
    return { conversations_read: 0, ended_early: [], wrong_shape: [], unopened: 0, omitted: 0 };
  }
  const ended = reader.endedEarly.slice(0, HISTORY_REPORT_LIST_LIMIT);
  const shape = reader.badMembers.slice(0, HISTORY_REPORT_LIST_LIMIT - ended.length);
  return {
    conversations_read: reader.conversations.read,
    ended_early: ended,
    wrong_shape: shape,
    unopened: reader.parts.reduce((sum, part) => sum + part.unreadable, 0),
    omitted:
      reader.problemsOmitted +
      (reader.endedEarly.length - ended.length) +
      (reader.badMembers.length - shape.length),
  };
}

/**
 * Reads `reports/<id>.json` of `profile`, or null when it does not exist.
 * Every level is checked for links first, the file must be a regular file of
 * at most `REPORT_FILE_BYTES`, and it must pass the report's schema. Any other
 * fault reads as no report, never as text.
 */
export async function readPublicReport(
  profilesDir: string,
  profile: string,
  id: string,
): Promise<HistoryImportReport | null> {
  if (!IMPORT_ID.test(id)) return null;
  const paths = historyPaths(profilesDir, profile);
  try {
    if (!(await historyDirExists(paths, paths.reports))) return null;
    const file = join(paths.reports, `${id}.json`);
    // The type is checked before the open and on the handle, so a FIFO never blocks (X1).
    const opened = await openRegular(fsp, file);
    if (opened.state !== 'ok') return null;
    let text: string;
    try {
      if (opened.size > REPORT_FILE_BYTES) return null;
      const buffer = Buffer.alloc(opened.size);
      let got = 0;
      while (got < buffer.length) {
        const { bytesRead } = await opened.handle.read(buffer, got, buffer.length - got, got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      text = buffer.toString('utf8', 0, got);
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
    const parsed = importReportSchema.safeParse(JSON.parse(text));
    if (!parsed.success || parsed.data.import_id !== id) return null;
    return publicReport(parsed.data);
  } catch {
    return null;
  }
}

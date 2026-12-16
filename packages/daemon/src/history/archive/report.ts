/**
 * The report of one import, `claude-app/reports/<import-id>.json` (memory and
 * history M4). Counts by outcome, the reader's own report, and the skipped
 * conversations by part, index, uuid and a fixed reason. Never a title, a name
 * or any text from the export, and every list is bounded.
 */
import { z } from 'zod';
import { HISTORY_ERROR_CODES } from '../errors.js';
import { importReadReportSchema, REPORT_LIST_LIMIT } from '../import/report.js';

/** What happened to an offered conversation that was archived (D10). */
export const ARCHIVE_OUTCOMES = [
  'new',
  'unchanged',
  'rerendered',
  'replaced',
  'superseded',
] as const;
export type ArchiveOutcome = (typeof ARCHIVE_OUTCOMES)[number];

export const ARCHIVE_SKIP_REASONS = [
  /** Its rendering would pass the size cap (`ARCHIVE_RENDER_BYTES`). */
  'too_large',
  /** A rename was still refused as busy after the retries: left for the next import. */
  'busy',
  /** A path would pass the win32 length limit. */
  'path_too_long',
  /** A link or something other than a regular file sits where its chat file goes. */
  'unsafe_file',
  /** The archive already holds `ARCHIVE_CHATS` chats. */
  'archive_full',
  /** Reading or writing it failed for another reason. */
  'write_failed',
] as const;
export type ArchiveSkipReason = (typeof ARCHIVE_SKIP_REASONS)[number];

export const IMPORT_STATUSES = ['completed', 'cancelled', 'storage_full', 'failed'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

const count = z.number().int().nonnegative();
const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  .nullable();

export const archiveCountsSchema = z
  .object({
    new: count,
    unchanged: count,
    rerendered: count,
    replaced: count,
    superseded: count,
    skipped: count,
  })
  .strict();
export type ArchiveCounts = z.infer<typeof archiveCountsSchema>;

export const archiveSkipSchema = z
  .object({
    part: z.number().int().positive(),
    index: count,
    uuid,
    reason: z.enum(ARCHIVE_SKIP_REASONS),
  })
  .strict();
export type ArchiveSkip = z.infer<typeof archiveSkipSchema>;

export const importReportSchema = z
  .object({
    version: z.literal(1),
    import_id: z.string().regex(/^[0-9a-f]{16}$/),
    status: z.enum(IMPORT_STATUSES),
    error: z.enum(HISTORY_ERROR_CODES).nullable(),
    started: z.string(),
    finished: z.string(),
    counts: archiveCountsSchema,
    skipped: z.array(archiveSkipSchema).max(REPORT_LIST_LIMIT),
    skipped_omitted: count,
    artifacts: z
      .object({
        written: count,
        /** Over 16 MiB: they stay only inside the chat file. */
        too_large: count,
        path_too_long: count,
        /** Recovered but not written because their chat's folder could not be replaced. */
        not_written: count,
        /**
         * Chats whose new artifacts folder could not be put in place (X1). The
         * route refuses their artifacts until a later import writes them.
         * Reports from before X1 read as none.
         */
        held: count.default(0),
      })
      .strict(),
    /** Manifest entries whose chat file had gone: the chat was written again. */
    missing_files: count,
    /** Chat files with no manifest entry, adopted from their front matter. */
    adopted: count,
    /** Chats in the archive that this export did not offer. They stay. */
    kept_from_earlier: count,
    offsets_not_written: count,
    manifest: z
      .object({
        chats: count,
        written: z.boolean(),
        rebuilt: z
          .object({
            reason: z.enum(['missing', 'corrupt']),
            unreadable: count,
            omitted: count,
            lost: z.array(z.enum(['account_ids', 'continued_projects'])),
            kept_as: z
              .string()
              .regex(/^manifest\.corrupt-\d{8}-\d{1,5}\.jsonl$/)
              .nullable(),
          })
          .strict()
          .nullable(),
      })
      .strict(),
    index_written: z.boolean(),
    /** Bytes written to the archive and to the spool. */
    bytes_written: count,
    /** Temp files a crash left that could not be removed at the start. */
    temporaries_left: count,
    /** The export reader's report, absent when the read did not finish. */
    reader: importReadReportSchema.nullable(),
  })
  .strict();
export type ImportReport = z.infer<typeof importReportSchema>;

export function emptyCounts(): ArchiveCounts {
  return { new: 0, unchanged: 0, rerendered: 0, replaced: 0, superseded: 0, skipped: 0 };
}

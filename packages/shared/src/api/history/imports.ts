import { z } from 'zod';

/**
 * Importing the Claude app's data export (application 28.77, memory and
 * history M5, SPEC §6 "History imports"). Local and SSH only: a remote lease
 * is refused every route here and receives no history event.
 *
 * Nothing in these shapes can hold a title, message text, a host path or a
 * name from the export: counts, fixed words, the fixed member names below,
 * Puddle's own ids and uuid-shaped conversation ids only. Every list is bounded.
 */

/** The application minor the import routes and the deletion guard arrived in. */
export const HISTORY_IMPORT_FEATURE = { major: 28, minor: 77 } as const;

const GIB = 1024 * 1024 * 1024;

/** What one import accepts (roadmap section 4.2, "Import"). */
export const HISTORY_IMPORT_LIMITS = {
  /** ZIP parts in one upload. */
  parts: 8,
  /** Bytes of one part. */
  partBytes: 2 * GIB,
  /** Bytes of every part together. */
  totalBytes: 8 * GIB,
} as const;

/** Entries kept in each skipped list of a report. */
export const HISTORY_REPORT_LIST_LIMIT = 1_000;

/**
 * The export members the reader opens, by fixed name. `projects/*.json` stands
 * for every file in the `projects` folder: its own name is never reported.
 */
export const HISTORY_IMPORT_MEMBERS = [
  'conversations.json',
  'projects.json',
  'projects/*.json',
  'memories.json',
] as const;

/** An import id, made by the daemon: 16 lower-case hex characters. */
export const historyImportIdSchema = z.string().regex(/^[0-9a-f]{16}$/);

const count = z.number().int().nonnegative();
const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  .nullable();
const part = z.number().int().positive();

export const HISTORY_IMPORT_STATES = [
  'running',
  'completed',
  'cancelled',
  'storage_full',
  'failed',
] as const;
export type HistoryImportState = (typeof HISTORY_IMPORT_STATES)[number];

/** `uploading` while the request is still streaming its parts, then the worker's phases. */
export const HISTORY_IMPORT_PHASES = ['uploading', 'reading', 'writing', 'finishing'] as const;

/**
 * Why an ended import failed or stopped, as the owner may see it. A failure
 * the daemon has no public word for is `history_import_failed`.
 */
export const HISTORY_IMPORT_ERRORS = [
  'history_import_too_large',
  'history_import_not_zip',
  'history_import_unreadable',
  'history_import_storage_full',
  'history_import_storage_unavailable',
  'history_archive_newer',
  'history_import_failed',
] as const;
export type HistoryImportError = (typeof HISTORY_IMPORT_ERRORS)[number];

/** The import's public state. */
export const historyImportSchema = z
  .object({
    id: historyImportIdSchema,
    profile_id: z.string().regex(/^[0-9a-f]{10}$/),
    /** The Puddle account the owner chose for the export, null when unknown. */
    account_id: z.number().int().positive().nullable(),
    state: z.enum(HISTORY_IMPORT_STATES),
    /** Null once it has ended. */
    phase: z.enum(HISTORY_IMPORT_PHASES).nullable(),
    /** Conversations handled so far. */
    done: count,
    /** Conversations the export offers, once every part has been read. */
    total: count.nullable(),
    /** Bytes written to the archive and the spool. */
    bytes: count,
    error: z.enum(HISTORY_IMPORT_ERRORS).nullable(),
  })
  .strict();
export type HistoryImport = z.infer<typeof historyImportSchema>;

/** What happened to an archived conversation (roadmap D10). */
export const HISTORY_ARCHIVE_OUTCOMES = [
  'new',
  'unchanged',
  'rerendered',
  'replaced',
  'superseded',
] as const;

/** Why the archive skipped a conversation it was offered. */
export const HISTORY_ARCHIVE_SKIP_REASONS = [
  'too_large',
  'busy',
  'path_too_long',
  'unsafe_file',
  'archive_full',
  'write_failed',
] as const;

/** Why the export reader skipped a conversation. */
export const HISTORY_READ_SKIP_REASONS = [
  'not_an_object',
  'messages_not_an_array',
  'duplicate_messages',
  'message_not_an_object',
  'missing_uuid',
  'too_many_conversations',
  'value_too_large',
  'too_deep',
  'key_too_long',
  'number_too_long',
] as const;

const skipped = <R extends readonly [string, ...string[]]>(reasons: R) =>
  z.object({ part, index: count, uuid, reason: z.enum(reasons) }).strict();

/** An ended import's report, from `reports/<id>.json`, as the owner may see it. */
export const historyImportReportSchema = z
  .object({
    id: historyImportIdSchema,
    state: z.enum(HISTORY_IMPORT_STATES).exclude(['running']),
    error: z.enum(HISTORY_IMPORT_ERRORS).nullable(),
    started: z.string().max(64),
    finished: z.string().max(64),
    counts: z
      .object({
        new: count,
        unchanged: count,
        rerendered: count,
        replaced: count,
        superseded: count,
        skipped: count,
      })
      .strict(),
    /** Conversations the archive skipped, by part, index, uuid and a fixed reason. */
    skipped: z.array(skipped(HISTORY_ARCHIVE_SKIP_REASONS)).max(HISTORY_REPORT_LIST_LIMIT),
    skipped_omitted: count,
    /** Conversations the export reader skipped before the archive saw them. */
    unread: z.array(skipped(HISTORY_READ_SKIP_REASONS)).max(HISTORY_REPORT_LIST_LIMIT),
    unread_omitted: count,
    /**
     * Recovered artifacts. `held` counts chats whose new artifacts folder could
     * not be put in place: their artifacts are refused until a later import.
     */
    artifacts: z
      .object({
        written: count,
        too_large: count,
        path_too_long: count,
        not_written: count,
        held: count,
      })
      .strict(),
    /** Chats in the archive afterwards. */
    chats: count,
    bytes_written: count,
    /**
     * What the export reader met (X2). `conversations_read` counts the
     * conversations read whole from every part. `ended_early` lists members cut
     * off or invalid part-way, with the items read before the fault, and
     * `wrong_shape` members of the wrong shape (a `conversations.json` that is
     * not an array). The two lists share one bound and `omitted` counts what
     * did not fit. `unopened` counts members that could not be opened
     * (encrypted, an unknown compression or a damaged entry header).
     */
    members: z
      .object({
        conversations_read: count,
        ended_early: z
          .array(z.object({ part, member: z.enum(HISTORY_IMPORT_MEMBERS), items: count }).strict())
          .max(HISTORY_REPORT_LIST_LIMIT),
        wrong_shape: z
          .array(z.object({ part, member: z.enum(HISTORY_IMPORT_MEMBERS) }).strict())
          .max(HISTORY_REPORT_LIST_LIMIT),
        unopened: count,
        omitted: count,
      })
      .strict(),
  })
  .strict();
export type HistoryImportReport = z.infer<typeof historyImportReportSchema>;

/** `GET /api/profiles/:id/history/imports`. */
export const historyImportsResponseSchema = z
  .object({
    /** The import that is uploading or running, if any. */
    running: historyImportSchema.nullable(),
    /** The last import that ended since the daemon started, if any. */
    last: historyImportSchema.nullable(),
  })
  .strict();
export type HistoryImportsResponse = z.infer<typeof historyImportsResponseSchema>;

/** `GET /api/profiles/:id/history/imports/:import`. The report once it has ended. */
export const historyImportResponseSchema = z
  .object({
    import: historyImportSchema,
    report: historyImportReportSchema.nullable(),
  })
  .strict();
export type HistoryImportResponse = z.infer<typeof historyImportResponseSchema>;

/**
 * What a host purge would delete of the profiles' conversations (28.77): the
 * private output of the selected host helper's `--count-purge-history`, which
 * a CLI asks for only from a 28.77 host. Counts only, never a name or a path.
 * Each count is bounded as the deletion guard's is, and `partial` says that
 * not every profile folder was counted, so the numbers are then a floor.
 */
export const hostPurgeHistorySchema = z
  .object({
    profiles: z.number().int().nonnegative(),
    conversations: z.number().int().nonnegative(),
    archived_chats: z.number().int().nonnegative(),
    partial: z.boolean(),
  })
  .strict();
export type HostPurgeHistory = z.infer<typeof hostPurgeHistorySchema>;

/**
 * The history worker's task contracts (memory and history M3). Callers on the
 * daemon's thread import these; the code that runs them lives in the worker's
 * entry module only. M8 adds its own here.
 */
import { z } from 'zod';
import { archiveCountsSchema, IMPORT_STATUSES } from '../../archive/report.js';
import { importReadReportSchema } from '../../import/report.js';
import { defineContract } from '../contract.js';

const none = z.object({}).strict();

/** Opens `better-sqlite3` and `yauzl` inside the worker: the roadmap's first proof (D17). */
export const selfTestContract = defineContract({
  name: 'self-test',
  input: none,
  output: z
    .object({
      /** `sqlite_version()`, read by a statement run in the worker. */
      sqlite: z.string().regex(/^\d+\.\d+\.\d+$/),
      fts5: z.boolean(),
      /** `yauzl` read an empty ZIP. */
      zip: z.boolean(),
      /** The id puddled gave the worker (`port.ts`), and the worker's own process id. */
      workerId: z.number().int().positive(),
      pid: z.number().int().positive(),
    })
    .strict(),
  progress: z.never(),
});

/** At most this many conversations are listed in a reply; the rest are counted. */
export const IMPORT_READ_LISTED = 10_000;

/**
 * Reads an export and reads every conversation it offers back once, for its
 * source digest. M4 replaces the reading back with the archive writer.
 */
export const importReadContract = defineContract({
  name: 'import-read',
  long: true,
  input: z
    .object({
      parts: z.array(z.string().min(1).max(4096)).min(1).max(8),
      spool: z.string().min(1).max(4096),
    })
    .strict(),
  output: z
    .object({
      report: importReadReportSchema,
      conversations: z
        .array(
          z
            .object({
              uuid: z.string().regex(/^[0-9a-f-]{36}$/),
              messages: z.number().int().nonnegative(),
              digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
            })
            .strict(),
        )
        .max(IMPORT_READ_LISTED),
      conversationsOmitted: z.number().int().nonnegative(),
    })
    .strict(),
  progress: z.object({ conversations: z.number().int().nonnegative() }).strict(),
});

const path = z.string().min(1).max(4096);
const count = z.number().int().nonnegative();

/** What the import task takes (M4): staged parts, folders, the import's id, account and time. */
export const importInputSchema = z
  .object({
    profilesDir: path,
    profile: z.string().regex(/^[0-9a-f]{10}$/),
    importId: z.string().regex(/^[0-9a-f]{16}$/),
    parts: z.array(path).min(1).max(8),
    staging: path,
    account: z
      .object({ id: z.number().int().positive().nullable(), label: z.string().min(1).max(200) })
      .strict()
      .nullable(),
    now: z.number().int().nonnegative(),
  })
  .strict();

/**
 * Reads the staged export and writes the archive (M4). The reply is a bounded
 * summary; the full report is the file `claude-app/reports/<import-id>.json`.
 * Neither holds a title or any text from the export.
 */
export const importContract = defineContract({
  name: 'import',
  long: true,
  input: importInputSchema,
  output: z
    .object({
      status: z.enum(IMPORT_STATUSES).exclude(['failed']),
      counts: archiveCountsSchema,
      chats: count,
      bytes: count,
      manifestRebuilt: z.boolean(),
      reportWritten: z.boolean(),
    })
    .strict(),
  progress: z
    .object({
      phase: z.enum(['reading', 'writing', 'finishing']),
      done: count,
      total: count.nullable(),
      bytes: count,
    })
    .strict(),
});

const profileInput = {
  profilesDir: path,
  profile: z.string().regex(/^[0-9a-f]{10}$/),
};
const archiveUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/**
 * Rebuilds one chat's offsets file with a marker scan (M6). The reader on the
 * daemon's thread asks for it when the file is missing or stale.
 */
export const archiveOffsetsContract = defineContract({
  name: 'archive-offsets',
  input: z.object({ ...profileInput, uuid: archiveUuid }).strict(),
  output: z.object({ messages: count, bytes: count }).strict(),
  progress: z.never(),
});

/**
 * One page of the archive's chat list (M6). The reply is checked here only for
 * its outline, so the worker never loads the protocol package's schemas at
 * start. The daemon's thread checks it whole with the public schema before
 * anything is sent.
 */
export const archiveListContract = defineContract({
  name: 'archive-list',
  input: z
    .object({
      ...profileInput,
      now: z.number().int().nonnegative(),
      cursor: z.string().max(512).nullable(),
      q: z.string().min(1).max(200).nullable(),
      limit: z.number().int().min(1).max(200),
    })
    .strict(),
  output: z.object({ chats: z.array(z.unknown()).max(200) }).passthrough(),
  progress: z.never(),
});

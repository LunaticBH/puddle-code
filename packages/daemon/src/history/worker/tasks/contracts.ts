/**
 * The history worker's task contracts (memory and history M3). Callers on the
 * daemon's thread import these; the code that runs them lives in the worker's
 * entry module only. M4 and M8 add theirs here.
 */
import { z } from 'zod';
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
      threadId: z.number().int(),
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

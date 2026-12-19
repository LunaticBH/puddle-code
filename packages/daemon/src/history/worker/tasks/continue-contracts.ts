/**
 * The continue builder's worker task contracts (memory and history M15a,
 * brief section 11). Callers on the daemon's thread import these, and the
 * code that runs them is loaded in the worker only when a task first runs.
 * Neither reply holds a path, a title or any text from the chat: counts only.
 */
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { continueArtifactCountsSchema } from '../../continue/source.js';
import { CONTINUE_SEED_FILES } from '../../continue/limits.js';
import { defineContract } from '../contract.js';

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const absolute = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => isAbsolute(path));
const source = z
  .object({
    profilesDir: absolute,
    profile: z.string().regex(/^[0-9a-f]{10}$/),
    uuid: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  })
  .strict();

/**
 * Builds a continued chat's record in a folder the caller made. Seeds are at
 * most 8 of 64 KiB each, well under the 4 MiB message bound; the seed rules
 * themselves are checked by the builder, so a bad seed answers its own typed
 * error rather than a refused message.
 */
export const continueBuildInputSchema = z
  .object({
    source,
    folder: absolute,
    seedFiles: z
      .array(z.object({ path: z.string().max(4096), text: z.string() }).strict())
      .max(CONTINUE_SEED_FILES),
    artifactIndexHeader: z.string(),
    now: z.string().datetime(),
  })
  .strict();

export const continueBuildContract = defineContract({
  name: 'continue-build',
  long: true,
  input: continueBuildInputSchema,
  output: z
    .object({
      messages: count,
      parts: count,
      outline_files: count,
      tokens: count,
      artifacts: continueArtifactCountsSchema,
      transcript_bytes: count,
    })
    .strict(),
  progress: z.object({ bytes: count, total: count, parts: count }).strict(),
});

/** Counts what a build would make, within its 2 s deadline (C8). */
export const continueEstimateContract = defineContract({
  name: 'continue-estimate',
  input: source,
  output: z
    .object({
      parts: count,
      tokens: count,
      complete: z.boolean(),
      artifacts: continueArtifactCountsSchema,
    })
    .strict(),
  progress: z.never(),
});

/**
 * Adds one `continued` record to the chat's manifest entry after the
 * continue's commit point (M16c, contract V19). Not long: it reads and
 * writes the manifest once, about 2 s at 100,000 entries on Windows.
 */
export const continueRecordContract = defineContract({
  name: 'continue-record',
  input: z
    .object({
      profilesDir: absolute,
      profile: z.string().regex(/^[0-9a-f]{10}$/),
      uuid: source.shape.uuid,
      source_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      project_id: z.string().regex(/^[0-9a-f]{10}$/),
      created: z.string().datetime(),
    })
    .strict(),
  output: z.object({ outcome: z.literal('added') }).strict(),
  progress: z.never(),
});

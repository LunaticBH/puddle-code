/**
 * What the export reader reports (memory and history M3). Counts, member
 * kinds, indexes, uuids and fixed reasons only: never a title, a name, a path
 * or any text from the export. A uuid appears only when it has a uuid's shape.
 * Every list is bounded, and what did not fit is counted.
 */
import { z } from 'zod';

/**
 * The members the reader opens, by the fixed names the public report uses
 * (`HISTORY_IMPORT_MEMBERS`, which `public.ts` checks is the same list). Kept
 * here, not imported: this module runs in the history worker, and a value
 * import of `@puddle/shared` would load every schema into its small heap.
 */
export const MEMBER_KINDS = [
  'conversations.json',
  'projects.json',
  'projects/*.json',
  'memories.json',
] as const;

export type MemberKind = (typeof MEMBER_KINDS)[number];

export const SKIP_REASONS = [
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

/** Entries kept in each list of the report. */
export const REPORT_LIST_LIMIT = 1_000;

const count = z.number().int().nonnegative();
const part = z.number().int().positive();
const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  .nullable();

export const importReadReportSchema = z
  .object({
    parts: z.array(
      z
        .object({
          part,
          entries: count,
          /** Members read, by kind. */
          read: z.object({
            conversations: count,
            projects: count,
            projectFiles: count,
            memories: count,
          }),
          /** `users.json` in any letter case: listed, never opened (D16). */
          users: count,
          /** Every other entry, counted and never opened. */
          other: count,
          /** Entries whose name passes the name cap. */
          longNames: count,
          /** Members that could not be opened (encrypted, unknown compression). */
          unreadable: count,
        })
        .strict(),
    ),
    conversations: z
      .object({
        /** Conversations read whole, before merging. */
        read: count,
        /** Copies dropped because another part held a preferred copy (later `updated_at`, then more messages). */
        duplicates: count,
        /** Conversations handed to the caller. */
        offered: count,
        skipped: count,
      })
      .strict(),
    skipped: z.array(z.object({ part, index: count, uuid, reason: z.enum(SKIP_REASONS) }).strict()),
    skippedOmitted: count,
    /** Members whose JSON was cut off or invalid part-way, with the items read before the fault. */
    endedEarly: z.array(z.object({ part, member: z.enum(MEMBER_KINDS), items: count }).strict()),
    /** Members of the wrong shape (for example `conversations.json` that is not an array). */
    badMembers: z.array(z.object({ part, member: z.enum(MEMBER_KINDS) }).strict()),
    problemsOmitted: count,
    projects: z.object({ offered: count, skipped: count }).strict(),
    memories: z.object({ offered: count, skipped: count }).strict(),
    /** Bytes inflated from every member read. */
    inflatedBytes: count,
    /** Spool files this read made and could not remove. The spool folder's owner removes them. */
    spoolNotRemoved: count,
  })
  .strict();

export type ImportReadReport = z.infer<typeof importReadReportSchema>;
export type PartReport = ImportReadReport['parts'][number];
export type SkipReason = (typeof SKIP_REASONS)[number];

export function emptyReport(): ImportReadReport {
  return {
    parts: [],
    conversations: { read: 0, duplicates: 0, offered: 0, skipped: 0 },
    skipped: [],
    skippedOmitted: 0,
    endedEarly: [],
    badMembers: [],
    problemsOmitted: 0,
    projects: { offered: 0, skipped: 0 },
    memories: { offered: 0, skipped: 0 },
    inflatedBytes: 0,
    spoolNotRemoved: 0,
  };
}

export function emptyPart(part: number): PartReport {
  return {
    part,
    entries: 0,
    read: { conversations: 0, projects: 0, projectFiles: 0, memories: 0 },
    users: 0,
    other: 0,
    longNames: 0,
    unreadable: 0,
  };
}

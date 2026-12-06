import { z } from 'zod';

/**
 * Chat transcript entries (SPEC §5, "Chat transcript projection"). An agent
 * adapter that can read its own transcript projects each bounded record into
 * zero or more of these entries. Every string has a bound, and no entry ever
 * carries raw tool input, raw tool output, image data, thinking signatures,
 * request ids, account ids, working directories or Git branches.
 *
 * Schemas only for now: no route serves them yet, so they are not part of a
 * protocol version until the transcript route lands (roadmap C5b).
 *
 * Entries are not strict, so a newer daemon may add fields to a known kind.
 * An entry whose `kind` this build does not know parses as `unknown`, so a
 * newer daemon's new kind degrades to a "shown in the terminal" row in an
 * older browser instead of failing the page.
 */

/** Bounds of entry fields, in UTF-16 code units (the daemon cuts by UTF-8 bytes, never more). */
export const TRANSCRIPT_LIMITS = Object.freeze({
  idChars: 200,
  uuidChars: 128,
  cursorChars: 1024,
  versionChars: 32,
  timestampChars: 64,
  textBytes: 64 * 1024,
  thinkingBytes: 16 * 1024,
  inputPreviewBytes: 2 * 1024,
  summaryChars: 240,
  nameChars: 128,
  modelChars: 64,
  stopReasonChars: 32,
  mediaTypeChars: 64,
  resultHeadBytes: 4 * 1024,
  resultTailBytes: 1024,
  references: 16,
  referenceChars: 128,
  documentTypes: 8,
  commandNameChars: 64,
  commandArgsBytes: 512,
  commandOutputBytes: 4 * 1024,
  markerDetailBytes: 16 * 1024,
  errorMessageBytes: 512,
  limitTypeChars: 64,
  noticeTextBytes: 1024,
  typeChars: 64,
  parts: 64,
});

const L = TRANSCRIPT_LIMITS;

/** An opaque base64url page cursor of at most 1 KiB. */
export const transcriptCursorSchema = z
  .string()
  .min(1)
  .max(L.cursorChars)
  .regex(/^[A-Za-z0-9_-]+$/);
export type TranscriptCursor = z.infer<typeof transcriptCursorSchema>;

const count = z.number().int().nonnegative();
const nullableText = (max: number) => z.string().max(max).nullable();

/**
 * Fields every entry carries. `id` is the record's uuid, with `:<n>` when one
 * record yields several entries, or `o<offset>` for a record without a uuid.
 * `cursor` points at the start of the entry's line. `branch` is true off the
 * active chain, false on it and null while unknown.
 */
const commonFields = {
  id: z.string().min(1).max(L.idChars),
  cursor: transcriptCursorSchema,
  uuid: nullableText(L.uuidChars),
  parent: nullableText(L.uuidChars),
  at: nullableText(L.timestampChars),
  version: nullableText(L.versionChars),
  branch: z.boolean().nullable(),
};

/** A cut text: `bytes` is the exact UTF-8 size of the whole text, `cut` whether `text` is only its head. */
const textPartSchema = z.object({
  type: z.literal('text'),
  text: z.string().max(L.textBytes),
  bytes: count,
  cut: z.boolean(),
});

/** Thinking text, or null when the block holds only a signature. */
const thinkingPartSchema = z.object({
  type: z.literal('thinking'),
  text: z.string().max(L.thinkingBytes).nullable(),
  bytes: count,
  cut: z.boolean(),
});

/** Image metadata only, never the data. `bytes` is the decoded size when known. */
const imagePartSchema = z.object({
  type: z.literal('image'),
  media_type: nullableText(L.mediaTypeChars),
  bytes: count.nullable(),
});

export const transcriptMessagePartSchema = z.discriminatedUnion('type', [
  textPartSchema,
  thinkingPartSchema,
  imagePartSchema,
]);
export type TranscriptMessagePart = z.infer<typeof transcriptMessagePartSchema>;

const messageEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('message'),
  role: z.enum(['user', 'assistant']),
  parts: z.array(transcriptMessagePartSchema).max(L.parts),
  /** Joins the several records one assistant response is written as. */
  message_id: nullableText(L.uuidChars),
  model: nullableText(L.modelChars),
  stop_reason: nullableText(L.stopReasonChars),
  thinking_ms: z.number().nonnegative().nullable(),
});

/** Agent ids are lowercase hex, which also keeps them safe in a file name. */
export const transcriptAgentIdSchema = z.string().regex(/^[0-9a-f]{1,64}$/);

const toolCallEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('tool_call'),
  tool_id: z.string().max(L.uuidChars),
  name: z.string().max(L.nameChars),
  /** One line from a per-tool field: the command, path, pattern, URL or query. */
  summary: nullableText(L.summaryChars),
  /** The input as JSON text, cut to 2 KiB. */
  input_preview: z.string().max(L.inputPreviewBytes),
  /** UTF-8 size of the whole input as JSON, null when the reader cut it. */
  input_bytes: count.nullable(),
  /** SHA-256 over the input serialised with sorted keys, null when the reader cut it. */
  input_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  /** Present for subagent launches. `agent_id` comes from the call's result once known. */
  subagent: z.object({ agent_id: transcriptAgentIdSchema.nullable() }).optional(),
  message_id: nullableText(L.uuidChars),
});

const toolResultEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('tool_result'),
  tool_id: z.string().max(L.uuidChars),
  is_error: z.boolean(),
  /** First 4 KiB of the result's text, and the last 1 KiB when there is more. */
  head: z.string().max(L.resultHeadBytes),
  tail: z.string().max(L.resultTailBytes),
  /**
   * True when the reader cut or left out part of the result. Then `tail` is
   * empty, because the real end is unknown, and `total_bytes` is a lower bound.
   */
  cut: z.boolean(),
  total_bytes: count,
  images: count,
  /** Names from `tool_reference` items. */
  references: z.array(z.string().max(L.referenceChars)).max(L.references),
  /** How many `document` items, and their media types. Never their content. */
  documents: z.object({
    count,
    media_types: z.array(z.string().max(L.mediaTypeChars)).max(L.documentTypes),
  }),
  /** Content items of a type this build does not know. */
  unknown_items: count,
  interrupted: z.boolean(),
  /** The subagent this result belongs to, when the result names one. */
  agent_id: transcriptAgentIdSchema.nullable(),
});

const commandEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('command'),
  /** Null for a record that holds only a command's output. */
  name: nullableText(L.commandNameChars),
  args: nullableText(L.commandArgsBytes),
  output_head: nullableText(L.commandOutputBytes),
});

export const transcriptMarkerSchema = z.enum([
  'compaction',
  'compact_summary',
  'interrupted',
  'switched_from',
  'switched_to',
  'account_switch',
  'resumed',
  'conflict_copy',
]);
export type TranscriptMarker = z.infer<typeof transcriptMarkerSchema>;

const markerEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('marker'),
  marker: transcriptMarkerSchema,
  detail: nullableText(L.markerDetailBytes),
});

const errorEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('error'),
  error: z.enum(['rate_limit', 'server_error', 'authentication_failed', 'other']),
  status: z.number().int().nullable(),
  message_head: nullableText(L.errorMessageBytes),
  /** When a usage limit resets, as an ISO time. */
  resets_at: nullableText(L.timestampChars),
  limit_type: nullableText(L.limitTypeChars),
  retry: z
    .object({
      attempt: count.nullable(),
      max: count.nullable(),
      in_ms: z.number().nonnegative().nullable(),
    })
    .nullable(),
});

const noticeEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('notice'),
  notice: z.enum(['task', 'queued']),
  text_head: z.string().max(L.noticeTextBytes),
});

/** A record type, block type or entry kind this build does not project. */
const unknownEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('unknown'),
  type: z.string().max(L.typeChars),
  bytes: count,
});

/** A line too large to read (over 8 MiB). */
const oversizedEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('oversized'),
  bytes: count,
});

const knownEntrySchema = z.discriminatedUnion('kind', [
  messageEntrySchema,
  toolCallEntrySchema,
  toolResultEntrySchema,
  commandEntrySchema,
  markerEntrySchema,
  errorEntrySchema,
  noticeEntrySchema,
  unknownEntrySchema,
  oversizedEntrySchema,
]);

export const TRANSCRIPT_ENTRY_KINDS = [
  'message',
  'tool_call',
  'tool_result',
  'command',
  'marker',
  'error',
  'notice',
  'unknown',
  'oversized',
] as const;
const knownKinds: ReadonlySet<string> = new Set(TRANSCRIPT_ENTRY_KINDS);

/**
 * An entry of a kind this build does not know keeps its common fields and
 * becomes `unknown`, with the kind (cut to 64 characters) as its type.
 */
function degradeUnknownKind(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  if (typeof record.kind !== 'string' || knownKinds.has(record.kind)) return input;
  const common: Record<string, unknown> = {};
  for (const key of Object.keys(commonFields)) common[key] = record[key];
  return {
    ...common,
    kind: 'unknown',
    type: record.kind.slice(0, L.typeChars),
    bytes: Number.isSafeInteger(record.bytes) && (record.bytes as number) >= 0 ? record.bytes : 0,
  };
}

export const transcriptEntrySchema = z.preprocess(degradeUnknownKind, knownEntrySchema);
export type TranscriptEntry = z.infer<typeof knownEntrySchema>;
export type TranscriptEntryKind = TranscriptEntry['kind'];

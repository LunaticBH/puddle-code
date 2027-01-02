import { z } from 'zod';
import { peerMoveKindSchema, peerMoveStatusSchema } from '../peers/move-status.js';

/**
 * Chat transcript entries (SPEC §5, "Chat transcript projection"). An agent
 * adapter that can read its own transcript projects each bounded record into
 * zero or more of these entries. Every string has a bound, and no entry ever
 * carries raw tool input, raw tool output, image data, thinking signatures,
 * request ids, account ids, working directories or Git branches.
 *
 * `GET /api/sessions/:id/transcript` serves them in pages since application
 * fork protocol 55 (roadmap C5b).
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
  limitModelChars: 32,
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
 * The model a usage limit was for, named for people by the agent's adapter
 * ("Fable", fork protocol 81, K19): a plain name of letters, digits, spaces,
 * dots, hyphens and underscores that starts with a letter or digit.
 */
export const limitModelSchema = z
  .string()
  .max(L.limitModelChars)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/);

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
  /**
   * True when text between `head` and `tail` was left out (fork 58). False when
   * the two meet, so they join with nothing between them. Absent from older
   * hosts, whose `total_bytes` counts `\r\n` while `head` and `tail` show `\n`.
   */
  gap: z.boolean().optional(),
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
  /** True when `output_head` is only the head of the output (fork 58). Absent from older hosts. */
  output_cut: z.boolean().optional(),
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
  /**
   * True when `detail` is only the head of a compaction summary (fork 58). Sent
   * on `compact_summary` markers only, and absent from older hosts.
   */
  detail_cut: z.boolean().optional(),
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
  /**
   * The model a usage limit was for, when the agent's text named one (fork 81).
   * Absent for an account-wide limit, one the adapter cannot place, any other
   * error and from older hosts.
   */
  limit_model: limitModelSchema.optional(),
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

/**
 * A short recap the agent wrote of where things stood, when a conversation was
 * taken up again after a pause (fork 119, finding R4). `text` is cut to the
 * notice bound and `cut` says so. It is no message: never a reply, never the
 * owner's. An older browser reads the kind as `unknown`.
 */
const recapEntrySchema = z.object({
  ...commonFields,
  kind: z.literal('recap'),
  text: z.string().min(1).max(L.noticeTextBytes),
  cut: z.boolean(),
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
  recapEntrySchema,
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
  'recap',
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

/** Bounds of a page's `tail`. */
export const TRANSCRIPT_TAIL_LIMITS = Object.freeze({
  /** Records the tail looks at, newest first. */
  records: 32,
  openTools: 8,
});

/**
 * What the newest entry is, for the chat's working line: a user message, an
 * assistant reply whose last part is text, one whose last part is thinking,
 * or another entry kind. `other` covers recaps, unknown and oversized lines.
 */
export const transcriptTailKindSchema = z.enum([
  'user_message',
  'assistant_text',
  'thinking',
  'tool_call',
  'tool_result',
  'command',
  'marker',
  'error',
  'notice',
  'other',
]);
export type TranscriptTailKind = z.infer<typeof transcriptTailKindSchema>;

/**
 * The state of the conversation's newest records (roadmap chat-mode 3.3),
 * read from the newest 32 records that yield entries. `open_tools` are calls
 * with no result among them, newest last. `last_error` is the newest error
 * when no assistant message came after it.
 */
export const transcriptTailSchema = z.object({
  last_kind: transcriptTailKindSchema.nullable(),
  last_at: nullableText(L.timestampChars),
  open_tools: z
    .array(
      z.object({
        tool_id: z.string().max(L.uuidChars),
        name: z.string().max(L.nameChars),
        at: nullableText(L.timestampChars),
      }),
    )
    .max(TRANSCRIPT_TAIL_LIMITS.openTools),
  last_error: z
    .object({
      error: z.enum(['rate_limit', 'server_error', 'authentication_failed', 'other']),
      resets_at: nullableText(L.timestampChars),
      at: nullableText(L.timestampChars),
      /** The error entry's `limit_model` (fork 81), absent when it has none. */
      limit_model: limitModelSchema.optional(),
    })
    .nullable(),
});
export type TranscriptTail = z.infer<typeof transcriptTailSchema>;

/** Bounds of a transcript page (fork protocol 55). */
export const TRANSCRIPT_PAGE_LIMITS = Object.freeze({
  /** Largest `limit` a query may ask for, and the most entries a page holds. */
  entries: 200,
  defaultLimit: 50,
  chain: 256,
  newerVersions: 8,
  /** Hidden labels, plus one `other` for the rest. */
  hiddenTypes: 32,
  hiddenLabelChars: 64,
  events: 50,
  eventLabelChars: 64,
  conflictCopies: 8,
  /** A conflict copy label, in any adapter's own form. */
  conflictLabelChars: 71,
  refChars: 128,
  /** The whole reply, measured as UTF-8 JSON. */
  replyBytes: 256 * 1024,
});

const P = TRANSCRIPT_PAGE_LIMITS;

/**
 * A conflict copy label. The form belongs to the agent adapter, so the shared
 * schema bounds it only: 1 to 71 characters and no control characters.
 */
export const transcriptConflictLabelSchema = z
  .string()
  .min(1)
  .max(P.conflictLabelChars)
  // eslint-disable-next-line no-control-regex -- Labels are shown as text, never control codes.
  .regex(/^[^\u0000-\u001f\u007f-\u009f]+$/);

/**
 * A placement event the chat shows as a marker: where a native switch came
 * from or went to, an account switch named by both accounts' labels at read
 * time (null for an account since deleted), and a resume. `id` is the audit
 * row number, only for dropping the duplicate where two pages overlap. No
 * account, session or conversation id is ever carried.
 */
export const transcriptEventSchema = z.discriminatedUnion('marker', [
  z.object({
    id: count,
    at: z.string().max(L.timestampChars),
    marker: z.enum(['switched_from', 'switched_to']),
    cause: z.enum(['clear', 'resume', 'fork']).nullable(),
  }),
  z.object({
    id: count,
    at: z.string().max(L.timestampChars),
    marker: z.literal('account_switch'),
    from: nullableText(P.eventLabelChars),
    to: nullableText(P.eventLabelChars),
    /**
     * The SHA-256 of the trimmed continue message the switch sent (fork 77), never
     * its text. The chat folds the user record right after the marker, when its
     * trimmed text has this digest, into the marker. Absent when the switch sent
     * nothing, and from older daemons.
     */
    continue_sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
  z.object({
    id: count,
    at: z.string().max(L.timestampChars),
    marker: z.literal('resumed'),
    /**
     * The SHA-256 of the trimmed continue message this Resume sent (fork 78),
     * never its text: the message a failed switch kept. The chat folds the
     * user record right after the marker into it, as for an account switch.
     * Absent on an ordinary Resume, and from older daemons.
     */
    continue_sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
  /**
   * In a caller, a child it started (fork 108, peer agents X12): the child's title,
   * provider and account label, read when the page is built. Sent only to a
   * page query with `peers=1`, so an older client never meets it.
   */
  z.object({
    id: count,
    at: z.string().max(L.timestampChars),
    marker: z.literal('peer_started'),
    title: nullableText(P.eventLabelChars),
    provider: nullableText(P.eventLabelChars),
    account: nullableText(P.eventLabelChars),
  }),
  /** In a child, the caller that started it (fork 108), by title only. Behind `peers=1`. */
  z.object({
    id: count,
    at: z.string().max(L.timestampChars),
    marker: z.literal('peer_started_by'),
    caller_title: nullableText(P.eventLabelChars),
  }),
  /**
   * In a chat, a move it scheduled for itself (fork 117, peer agents X16): one
   * marker with `status: pending` when scheduled, and one with the final
   * status when it ends. `stops_source` is true for every continue. `move_id`
   * is what the owner's cancel takes. The target account's label and the new
   * chat's title are read when the page is built, never a chat id. Sent only
   * to a page query with `peers=2`, so a client asking with `peers=1` never
   * meets the kind.
   */
  z.object({
    id: count,
    at: z.string().max(L.timestampChars),
    marker: z.literal('peer_move'),
    move_id: z.uuid(),
    move_kind: peerMoveKindSchema,
    status: peerMoveStatusSchema,
    stops_source: z.boolean(),
    account: nullableText(P.eventLabelChars),
    /** A refusal code, or the reason the move was dropped or cancelled. */
    error: z.string().max(64).nullable(),
    new_chat_title: nullableText(P.eventLabelChars),
  }),
]);
export type TranscriptEvent = z.infer<typeof transcriptEventSchema>;

/**
 * One page of a session's transcript, `GET /api/sessions/:id/transcript`
 * (SPEC §5 "Chat transcript projection" and §6). Entries are oldest first.
 * `older` and `newer` are the cursors for the next pages, `pending` says the
 * newest page could not be built yet and should be asked for again, `chain`
 * is the page's known chain uuids, `tail` is present when the page reaches
 * the end, `rebranch` asks the browser to reload the newest page. Labels of
 * conflict copies are on the newest page only. The reply is at most 256 KiB.
 */
export const transcriptPageSchema = z.object({
  agent_session_ref: z.string().min(1).max(P.refChars),
  checked_version: nullableText(L.versionChars),
  newer_versions: z.array(z.string().max(L.versionChars)).max(P.newerVersions),
  entries: z.array(transcriptEntrySchema).max(P.entries),
  older: transcriptCursorSchema.nullable(),
  newer: transcriptCursorSchema.nullable(),
  pending: z.boolean(),
  leaf: nullableText(L.uuidChars),
  chain: z.array(z.string().max(L.uuidChars)).max(P.chain),
  hidden: count,
  hidden_types: z
    .record(z.string().min(1).max(P.hiddenLabelChars), count)
    .refine((types) => Object.keys(types).length <= P.hiddenTypes + 1, {
      message: 'Too many hidden labels',
    }),
  events: z.array(transcriptEventSchema).max(P.events),
  tail: transcriptTailSchema.nullable(),
  conflict_copies: z.array(transcriptConflictLabelSchema).max(P.conflictCopies),
  conflict_copies_truncated: z.boolean(),
  rebranch: z.boolean(),
});
export type TranscriptPageResponse = z.infer<typeof transcriptPageSchema>;

/**
 * The page query: at most one of `before` and `after`, and a decimal `limit`
 * from 1 to 200. `agent` (fork 59) pages a subagent's own conversation instead
 * of the session's, named by the id its launching call's result carries. Any
 * other key is refused, so a client never believes a parameter a daemon
 * ignored took effect. A daemon before fork 59 refuses `agent` the same way.
 */
export const transcriptPageQueryBaseSchema = z.strictObject({
  agent: transcriptAgentIdSchema.optional(),
  before: transcriptCursorSchema.optional(),
  after: transcriptCursorSchema.optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.number().max(P.entries))
    .optional(),
  /**
   * `1` adds the peer markers (fork 108, peer agents X12). `2` adds the move
   * marker `peer_move` too (fork 117, X16). A daemon before fork 108 refuses the
   * key and one before fork 117 refuses `2`, as any value it does not know, so
   * a client asks for each only from that version.
   */
  peers: z.enum(['1', '2']).optional(),
});

/** The page query's one rule across keys. Shared with the conversation page (fork 90). */
const oneCursor = [
  (query: { before?: string; after?: string }) =>
    query.before === undefined || query.after === undefined,
  { message: 'Use one of before and after' },
] as const;

export const transcriptPageQuerySchema = transcriptPageQueryBaseSchema.refine(...oneCursor);
export type TranscriptPageQuery = z.infer<typeof transcriptPageQuerySchema>;

/**
 * The conversation page's query (fork 90): the page query without `agent` and
 * `peers`, so a request carrying either is refused, as any unknown key is.
 * `.omit()` is taken before the refinement: zod refuses it on a refined object.
 */
export const historyConversationPageQuerySchema = transcriptPageQueryBaseSchema
  .omit({ agent: true, peers: true })
  .refine(...oneCursor);
export type HistoryConversationPageQuery = z.infer<typeof historyConversationPageQuerySchema>;

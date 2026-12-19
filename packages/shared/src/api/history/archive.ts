import { z } from 'zod';

/**
 * Reading the Claude app archive (application 28.78, memory and history M6,
 * SPEC §6 "History archive"). Local and SSH only: a remote lease is refused
 * every route here and the connector has no row.
 *
 * - `GET /api/profiles/:id/history/archive`: a page of the archive's chats,
 *   newest first, optionally filtered by title on the server.
 * - `GET .../archive/:uuid`: a chat's header and one page of its messages,
 *   from a message number.
 * - `GET .../archive/:uuid/block`: raw bytes of one part a page reported.
 *   Ranges are byte ranges: a client joins them before decoding, so a cut
 *   inside a UTF-8 character is harmless.
 * - `GET .../archive/:uuid/artifacts/:n`: a recovered artifact as plain text.
 *
 * Text inside a JSON reply is always cut at a character boundary, and every
 * part says how many of its file bytes it shows, so nothing is cut without
 * the reply saying where the rest is.
 */

/** The application minor the archive routes arrived in. */
export const HISTORY_ARCHIVE_FEATURE = { major: 28, minor: 78 } as const;

const KIB = 1024;

export const HISTORY_ARCHIVE_LIMITS = {
  /** Chats in one list page. */
  listChats: 200,
  /** Characters of the title filter. */
  queryChars: 200,
  /** Characters of a title in a reply. A longer one is cut and says so. */
  titleChars: 1_000,
  /** Continued projects listed for one chat. */
  continued: 50,
  /** Messages in one page. */
  pageMessages: 100,
  /** Text bytes in one page, part overheads included. */
  pageBytes: 256 * KIB,
  /** Bytes of a fenced block shown in a page. The rest comes from `block`. */
  blockPreviewBytes: 64 * KIB,
  /** Bytes of one `block` request. */
  rangeBytes: 256 * KIB,
  /** Bytes of a recovered artifact. */
  artifactBytes: 16 * KIB * KIB,
  /** Table rows read for a chat's header. */
  entries: 1_000,
  /** Parts listed for one message. The rest of a longer message is a byte range. */
  parts: 1_000,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** An archived chat's id: its lower-case Claude app uuid. */
export const historyArchiveUuidSchema = z.string().regex(UUID);

const count = z.number().int().nonnegative();
const position = z.number().int().nonnegative();

/** A decimal query value, never an exponent, sign or space. */
const decimal = (min: number, max: number) =>
  z
    .string()
    .regex(/^(0|[1-9][0-9]{0,15})$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));

/** The list's opaque cursor: base64url, made by the daemon. */
export const historyArchiveCursorSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/);

export const historyArchiveListQuerySchema = z
  .object({
    cursor: historyArchiveCursorSchema.optional(),
    /** Matched as a case-insensitive substring of the title, as plain text. */
    q: z.string().min(1).max(HISTORY_ARCHIVE_LIMITS.queryChars).optional(),
    limit: decimal(1, HISTORY_ARCHIVE_LIMITS.listChats).optional(),
  })
  .strict();

export const historyArchiveChatSchema = z
  .object({
    uuid: historyArchiveUuidSchema,
    title: z.string(),
    /** True when the title was cut to `titleChars`. */
    title_cut: z.boolean(),
    created: z.string().nullable(),
    updated: z.string().nullable(),
    messages: count,
    artifacts: count,
    /** The Puddle account picked at import: its id (null after a manifest rebuild) and label. */
    account: z
      .object({ id: z.number().int().positive().nullable(), label: z.string() })
      .strict()
      .nullable(),
    /** Chat projects the chat was continued into, at most `continued`. */
    continued: z
      .array(
        z.object({ project_id: z.string().regex(/^[0-9a-f]{10}$/), created: z.string() }).strict(),
      )
      .max(HISTORY_ARCHIVE_LIMITS.continued),
    /** True when the chat was continued into more projects than `continued` lists. */
    continued_cut: z.boolean(),
    /** Older differing copies kept beside the chat (D10). No route reads them yet. */
    superseded: count,
  })
  .strict();
export type HistoryArchiveChat = z.infer<typeof historyArchiveChatSchema>;

/** What a rebuilt manifest could not bring back: it lived only in the manifest. */
export const HISTORY_ARCHIVE_LOST = ['account_ids', 'continued_projects'] as const;

export const historyArchiveListResponseSchema = z
  .object({
    chats: z.array(historyArchiveChatSchema).max(HISTORY_ARCHIVE_LIMITS.listChats),
    /** Chats in the archive, superseded copies not counted. */
    total: count,
    /** Chats the title filter matched, equal to `total` without one. */
    matched: count,
    /** The cursor of the next page, null on the last. */
    next: historyArchiveCursorSchema.nullable(),
    /**
     * Set on the reply that rebuilt a missing or corrupt manifest, or that
     * reconciled a readable one with the chat files on disk (`reconciled`):
     * adopted files it lacked, dropped entries whose file was gone, or read
     * again the chats an ended import changed.
     */
    rebuilt: z
      .object({
        reason: z.enum(['missing', 'corrupt', 'reconciled']),
        lost: z.array(z.enum(HISTORY_ARCHIVE_LOST)),
        /** Chat files whose front matter could not be read. */
        unreadable: count,
        /** Chat files past the archive's cap. */
        omitted: count,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type HistoryArchiveListResponse = z.infer<typeof historyArchiveListResponseSchema>;

/**
 * Which messages a page holds. `from` reads forward from a message number
 * (past the end gives an empty page). `before` reads backward: the messages
 * just before number `before`, ending at `before - 1`, so paging back from a
 * page's `first` covers every message once. A number past the end is the end.
 * `part`, with `from` only, continues message `from`'s parts from that part
 * index (a `rest.part` a page gave): the page then holds that message alone.
 * Without either, a page reads forward from 1.
 */
export const historyArchivePageQuerySchema = z
  .object({
    from: decimal(1, 999_999_999).optional(),
    before: decimal(1, 999_999_999).optional(),
    part: decimal(0, 999_999_999).optional(),
    limit: decimal(1, HISTORY_ARCHIVE_LIMITS.pageMessages).optional(),
  })
  .strict()
  .refine((query) => query.from === undefined || query.before === undefined, {
    message: 'from and before are exclusive',
  })
  .refine((query) => query.part === undefined || query.from !== undefined, {
    message: 'part needs from',
  });

export const HISTORY_ARCHIVE_PART_TYPES = [
  'prose',
  'thinking',
  'tool-call',
  'tool-result',
  'attachment',
  'unknown',
] as const;
export type HistoryArchivePartType = (typeof HISTORY_ARCHIVE_PART_TYPES)[number];

/**
 * One part of a message: prose, or one of Puddle's fenced blocks. `offset`
 * and `length` are the part's bytes in the chat file, and `shown` how many of
 * them `text` holds: `shown < length` means the rest is at `offset + shown`,
 * served by `block`. Prose bytes in the file carry the archive's one escape
 * (a line starting with backslashes before `<!-- puddle:` or a fence opener
 * has one more), which `text` has removed.
 */
export const historyArchivePartSchema = z
  .object({
    type: z.enum(HISTORY_ARCHIVE_PART_TYPES),
    /** The tool, file or block type name of a fence, null for prose and plain thinking. */
    name: z.string().nullable(),
    text: z.string(),
    offset: position,
    length: count,
    shown: count,
  })
  .strict();
export type HistoryArchivePart = z.infer<typeof historyArchivePartSchema>;

/**
 * The parts a page left unlisted: the index of the first of them, to ask for
 * with `?from=<number>&part=<part>`, and the bytes from its start to the
 * message's end.
 */
export const historyArchiveRestSchema = z
  .object({ offset: position, length: count, part: count })
  .strict();

export const historyArchiveMessageSchema = z
  .object({
    number: z.number().int().positive(),
    sender: z.string().nullable(),
    time: z.string().nullable(),
    uuid: historyArchiveUuidSchema.nullable(),
    /** The index of the first listed part: 0, or the `part` the page was asked from. */
    first_part: count,
    parts: z.array(historyArchivePartSchema).max(HISTORY_ARCHIVE_LIMITS.parts),
    /**
     * Set when the message has more parts than the page lists: past the
     * `parts` cap, or past what a page sent alone can hold. Null when every
     * part from `first_part` on is listed.
     */
    rest: historyArchiveRestSchema.nullable(),
  })
  .strict();
export type HistoryArchiveMessage = z.infer<typeof historyArchiveMessageSchema>;

export const HISTORY_ARCHIVE_ENTRY_KINDS = [
  'app artifact',
  'Claude Code artifact',
  'other',
] as const;

/** One row of the chat's table: a claude.ai link, or an artifact recovered from the chat. */
export const historyArchiveEntrySchema = z
  .object({
    /** The row number. A recovered artifact is served at `artifacts/<number>`. */
    number: z.number().int().positive(),
    kind: z.enum(HISTORY_ARCHIVE_ENTRY_KINDS),
    type: z.string(),
    title: z.string(),
    url: z.string().nullable(),
    /** The message that first mentions it, when the row says. */
    message: z.number().int().positive().nullable(),
    recovered: z.boolean(),
  })
  .strict();

export const historyArchiveHeaderSchema = z
  .object({
    uuid: historyArchiveUuidSchema,
    title: z.string(),
    title_cut: z.boolean(),
    created: z.string().nullable(),
    updated: z.string().nullable(),
    messages: count,
    artifacts: count,
    /** The label of the Puddle account picked at import. */
    account: z.string().nullable(),
    /**
     * The id of the Puddle account picked at import, when the archive page
     * route could read it from the manifest for this version of the chat, else
     * null (continue preflight minor, 28.85). Ids can be reused, so a client
     * names it only while its account of that id carries `account`'s label.
     */
    account_id: z.number().int().positive().nullable().optional(),
    archive_format: z.number().int().positive(),
    entries: z.array(historyArchiveEntrySchema).max(HISTORY_ARCHIVE_LIMITS.entries),
    /** True when the table had rows beyond what was read. */
    entries_cut: z.boolean(),
  })
  .strict();
export type HistoryArchiveHeader = z.infer<typeof historyArchiveHeaderSchema>;

export const historyArchivePageSchema = z
  .object({
    chat: historyArchiveHeaderSchema,
    /** Messages in the chat. */
    total: count,
    /** The first and last message number in this page, null when it is empty. */
    first: z.number().int().positive().nullable(),
    last: z.number().int().positive().nullable(),
    messages: z.array(historyArchiveMessageSchema).max(HISTORY_ARCHIVE_LIMITS.pageMessages),
  })
  .strict();
export type HistoryArchivePage = z.infer<typeof historyArchivePageSchema>;

/**
 * The `block` reply's header naming the type of the part its range lies in.
 * A fence's range is its bytes as they are. A prose range comes with the
 * archive's escape removed from each line that starts inside it, so it can be
 * shorter than the `length` asked for: the next range still starts at
 * `offset + length`, and the joined ranges read as the owner wrote them.
 */
export const HISTORY_ARCHIVE_PART_HEADER = 'x-puddle-part';

export const historyArchiveBlockQuerySchema = z
  .object({
    offset: decimal(0, Number.MAX_SAFE_INTEGER),
    length: decimal(1, HISTORY_ARCHIVE_LIMITS.rangeBytes),
  })
  .strict();

/** An artifact's row number in a path. */
export const historyArchiveArtifactNumberSchema = decimal(1, 999_999_999);

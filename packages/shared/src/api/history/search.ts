import { z } from 'zod';
import { projectId, sessionId } from '../common.js';
import { transcriptCursorSchema } from '../agents/transcript.js';
import { HISTORY_ARCHIVE_LIMITS, historyArchiveUuidSchema } from './archive.js';
import { HISTORY_LINK_AGENT_PATTERN, HISTORY_LINK_REF_CHARS } from './links.js';

/**
 * Searching past chats (application 28.79, memory and history M9a, SPEC §6
 * "History search"). Local and SSH only: a remote lease is refused the route
 * and the event, and the connector has no row for either.
 *
 * - `GET /api/profiles/:id/history/search`: the conversations whose indexed
 *   messages match every word typed, best first, with up to three hits each.
 *   Every hit was read back from its transcript or archive file and still
 *   matched before it was returned.
 * - The `history-index` event: the profile's index coverage, at most once a
 *   second while the index builds and once when a window ends.
 */

/** The application minor search and the coverage event arrived in. */
export const HISTORY_SEARCH_FEATURE = { major: 28, minor: 79 } as const;

export const HISTORY_SEARCH_LIMITS = {
  /** Characters of `q` as sent, before control characters and edges are removed. */
  rawQueryChars: 1_000,
  /** Characters of `q` after control characters became spaces and it was trimmed. */
  queryChars: 200,
  /** Fewer characters than this after trimming are refused. */
  queryMinChars: 2,
  /** Conversations in one reply, and the most `limit` may ask for. */
  conversations: 20,
  /** Hits listed for one conversation. */
  hits: 3,
  /** Characters of a snippet. */
  snippetChars: 300,
  /** Marks listed in one snippet. */
  marks: 64,
  /** Characters of a title. A longer one is cut and says so, as the archive list does. */
  titleChars: HISTORY_ARCHIVE_LIMITS.titleChars,
  /** Characters of the `client` key. */
  clientChars: 32,
} as const;

const L = HISTORY_SEARCH_LIMITS;

// Every C0 and C1 control character, NUL included. FTS5 reads a bound
// expression only up to a NUL, so none of them may reach it.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * `q` as a search reads it: every control character a space, then trimmed.
 * The route refuses a result shorter than `queryMinChars`.
 */
export function normaliseHistorySearchQuery(q: string): string {
  return q.replace(CONTROL, ' ').trim();
}

export const HISTORY_SEARCH_SCOPES = ['all', 'chats', 'archive'] as const;
export type HistorySearchScope = (typeof HISTORY_SEARCH_SCOPES)[number];

/** A decimal query value, never an exponent, sign or space. */
const decimal = (min: number, max: number) =>
  z
    .string()
    .regex(/^(0|[1-9][0-9]{0,15})$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));

export const historySearchQuerySchema = z
  .object({
    /** What the owner typed. Never logged. */
    q: z
      .string()
      .max(L.rawQueryChars)
      .transform(normaliseHistorySearchQuery)
      .pipe(z.string().min(L.queryMinChars).max(L.queryChars)),
    scope: z.enum(HISTORY_SEARCH_SCOPES).default('all'),
    project: projectId.optional(),
    limit: decimal(1, L.conversations).default(L.conversations),
    /** A newer search with the same key supersedes an older one still running. */
    client: z
      .string()
      .regex(new RegExp(`^[A-Za-z0-9_-]{1,${L.clientChars}}$`))
      .optional(),
  })
  .strict();
export type HistorySearchQuery = z.infer<typeof historySearchQuerySchema>;

export const HISTORY_SEARCH_ROLES = ['user', 'assistant', 'command', 'artifact'] as const;
export type HistorySearchRole = (typeof HISTORY_SEARCH_ROLES)[number];

/** Why the index's last window stopped, or null while it builds or before the first. */
export const HISTORY_INDEX_STOP_REASONS = [
  'caught_up',
  'window_closed',
  'index_full',
  'storage_low',
  'paused',
  'unavailable',
] as const;
export type HistoryIndexStopReason = (typeof HISTORY_INDEX_STOP_REASONS)[number];

const count = z.number().int().nonnegative();

/**
 * How much of the profile the index covers. `known` counts its sources,
 * `caught_up` those indexed to their end, and `parked` those set aside after
 * failing too often. `stopped` is never `caught_up` while a source waits.
 */
export const historyIndexCoverageSchema = z
  .object({
    known: count,
    caught_up: count,
    parked: count,
    building: z.boolean(),
    stopped: z.enum(HISTORY_INDEX_STOP_REASONS).nullable(),
  })
  .strict();
export type HistoryIndexCoverage = z.infer<typeof historyIndexCoverageSchema>;

/** Where a hit opens. */
export const historySearchTargetSchema = z.discriminatedUnion('kind', [
  /** A chat a placement holds: the placement's transcript at the hit's entry. */
  z
    .object({
      kind: z.literal('session'),
      project: projectId,
      session: sessionId,
      cursor: transcriptCursorSchema,
    })
    .strict(),
  /** A chat no placement holds. `agent` is the agent provider. */
  z
    .object({
      kind: z.literal('conversation'),
      agent: z.string().regex(HISTORY_LINK_AGENT_PATTERN),
      ref: z.string().min(1).max(HISTORY_LINK_REF_CHARS),
      cursor: transcriptCursorSchema,
    })
    .strict(),
  /** An archived chat. `message` is null for an artifact no message mentions. */
  z
    .object({
      kind: z.literal('archive'),
      uuid: historyArchiveUuidSchema,
      message: z.number().int().positive().nullable(),
    })
    .strict(),
]);
export type HistorySearchTarget = z.infer<typeof historySearchTargetSchema>;

/** A mark in a snippet: its start and length in UTF-16 units. */
const markSchema = z.tuple([count, z.number().int().positive()]);

export const historySearchHitSchema = z
  .object({
    role: z.enum(HISTORY_SEARCH_ROLES),
    at: z.string().nullable(),
    snippet: z.string().max(L.snippetChars),
    marks: z.array(markSchema).max(L.marks),
    target: historySearchTargetSchema,
  })
  .strict()
  .refine((hit) => hit.marks.every(([start, length]) => start + length <= hit.snippet.length), {
    message: 'a mark lies outside its snippet',
  });
export type HistorySearchHit = z.infer<typeof historySearchHitSchema>;

export const historySearchConversationSchema = z
  .object({
    kind: z.enum(['chat', 'archive']),
    /** Null for a chat whose agent recorded no title. */
    title: z.string().max(L.titleChars).nullable(),
    title_cut: z.boolean(),
    updated: z.string().nullable(),
    hits: z.array(historySearchHitSchema).min(1).max(L.hits),
  })
  .strict();
export type HistorySearchConversation = z.infer<typeof historySearchConversationSchema>;

export const historySearchResponseSchema = z
  .object({
    conversations: z.array(historySearchConversationSchema).max(L.conversations),
    coverage: historyIndexCoverageSchema,
    /** Not every match was looked at: too many matched, time ran out, or a word stood for more words than were searched. */
    cut: z.boolean(),
    /** A match could not be checked this time and was left out, or the read-back bounds ran out. */
    partial: z.boolean(),
    /** The project holds more conversations than a search narrows to. */
    project_cut: z.boolean(),
  })
  .strict();
export type HistorySearchResponse = z.infer<typeof historySearchResponseSchema>;

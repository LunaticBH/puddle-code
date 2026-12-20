import { z } from 'zod';
import { HISTORY_LINK_LIMITS, parseHistoryLink, type HistoryLink } from './links.js';
import { HISTORY_SEARCH_ROLES, historySearchQuerySchema } from './search.js';

/**
 * Past-chat search for agents (application 28.83, memory and history M12b,
 * SPEC §6 "Agent history routes"). Two local routes outside `/api`, read with
 * a history grant's token (M12a) and nothing else:
 *
 * - `GET /agent-history/search?q=&limit=`: the profile's conversations that
 *   match, best first, with up to three excerpts each and a `puddle://` link
 *   for each excerpt. The caller's own current conversation is left out.
 * - `GET /agent-history/context?link=&before=&after=`: the user and assistant
 *   text around the message a link names.
 *
 * Every object is strict. The skill script (M13) copies these bounds by hand
 * and ignores fields it does not know, so `v: 1` fixes every bound and enum
 * value here: a later minor may add fields, never widen a bound, add a value or
 * change a code's status under `v: 1`.
 */

/** The application minor the agent routes arrived in. */
export const HISTORY_AGENT_FEATURE = { major: 28, minor: 83 } as const;

/** The reply version every agent route body carries as `v`. */
export const AGENT_HISTORY_VERSION = 1;

/**
 * Set to the grant's reply key on every reply sent after the token was
 * accepted, success or error, and on no other reply (contract S5).
 */
export const AGENT_HISTORY_REPLY_HEADER = 'Puddle-History-Reply';

export const AGENT_HISTORY_LIMITS = {
  /** Conversations in a search reply, and the most `limit` asks for. */
  conversations: 10,
  /** Hits per conversation. */
  hits: 3,
  /** Characters of an excerpt: the owner search's snippet. */
  excerptChars: 300,
  /** Characters of a title. A longer one is cut, with `title_cut` true. */
  titleChars: 200,
  /** Characters of a link: the link grammar's own bound. */
  linkChars: 512,
  /** UTF-8 bytes of any JSON body. */
  replyBytes: 65_536,
  /** Messages in a context reply. */
  contextMessages: 20,
  /** All `text` values of a context reply, as JSON-escaped UTF-8 bytes. */
  contextTextBytes: 20_480,
  beforeMax: 10,
  afterMax: 10,
  beforeDefault: 4,
  afterDefault: 5,
  /** Characters of the `link` value as received, before it is parsed. */
  rawLinkChars: 2_048,
  /** Characters of a time. */
  timeChars: 64,
} as const;

const L = AGENT_HISTORY_LIMITS;

/** A decimal query value, never an exponent, sign or space. */
const decimal = (min: number, max: number) =>
  z
    .string()
    .regex(/^(0|[1-9][0-9]{0,15})$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));

const count = z.number().int().nonnegative();
const version = z.literal(AGENT_HISTORY_VERSION);
const time = z.string().max(L.timeChars).nullable();
const title = z.string().max(L.titleChars).nullable();

/** What the script checks by hand: the scheme and the grammar's characters only. */
export const AGENT_HISTORY_LINK_PATTERN = /^puddle:\/\/[A-Za-z0-9._\-/?=:]+$/;

/** The search query. Scope is always every chat and archive of the profile. */
export const agentHistorySearchQuerySchema = z
  .object({
    /** The words, read as the owner's search reads them. Never logged. */
    q: historySearchQuerySchema.shape.q,
    limit: decimal(1, L.conversations).default(L.conversations),
  })
  .strict();
export type AgentHistorySearchQuery = z.infer<typeof agentHistorySearchQuerySchema>;

export const agentHistoryHitSchema = z
  .object({
    role: z.enum(HISTORY_SEARCH_ROLES),
    at: time,
    /** The snippet, with no marks. */
    excerpt: z.string().max(L.excerptChars),
    /** Null when the hit's record has no uuid a link can name. */
    link: z.string().max(L.linkChars).regex(AGENT_HISTORY_LINK_PATTERN).nullable(),
  })
  .strict();
export type AgentHistoryHit = z.infer<typeof agentHistoryHitSchema>;

export const agentHistoryConversationSchema = z
  .object({
    source: z.enum(['chat', 'archive']),
    title,
    title_cut: z.boolean(),
    /** The time the index holds for the conversation. */
    updated: time,
    hits: z.array(agentHistoryHitSchema).min(1).max(L.hits),
  })
  .strict();
export type AgentHistoryConversation = z.infer<typeof agentHistoryConversationSchema>;

export const agentHistorySearchResponseSchema = z
  .object({
    v: version,
    conversations: z.array(agentHistoryConversationSchema).max(L.conversations),
    /**
     * Sources the index knows, other than the asking chat's own conversation,
     * those it has read to their end, and whether it is building.
     */
    coverage: z.object({ known: count, searched: count, building: z.boolean() }).strict(),
    /** The search could not look at everything. */
    incomplete: z.boolean(),
    /** Whole hits were left out to keep the reply within its bound. */
    trimmed: z.boolean(),
  })
  .strict();
export type AgentHistorySearchResponse = z.infer<typeof agentHistorySearchResponseSchema>;

/** The context query: a link the grammar names, and how many messages either side. */
export const agentHistoryContextQuerySchema = z
  .object({
    link: z
      .string()
      .max(L.rawLinkChars)
      .transform((text, context): HistoryLink => {
        const link = text.length > HISTORY_LINK_LIMITS.chars ? null : parseHistoryLink(text);
        if (link === null) {
          context.addIssue({ code: 'custom', message: 'Not a history link' });
          return z.NEVER;
        }
        return link;
      }),
    before: decimal(0, L.beforeMax).default(L.beforeDefault),
    after: decimal(0, L.afterMax).default(L.afterDefault),
  })
  .strict()
  .refine((query) => query.before + query.after <= L.contextMessages - 1, {
    message: 'Too many messages asked for',
  });
export type AgentHistoryContextQuery = z.infer<typeof agentHistoryContextQuerySchema>;

export const agentHistoryMessageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    at: time,
    text: z.string(),
    /** This text is only its head. */
    cut: z.boolean(),
    /** The message the link names. */
    hit: z.boolean(),
  })
  .strict();
export type AgentHistoryMessage = z.infer<typeof agentHistoryMessageSchema>;

export const agentHistoryContextResponseSchema = z
  .object({
    v: version,
    source: z.enum(['chat', 'archive']),
    title,
    title_cut: z.boolean(),
    messages: z
      .array(agentHistoryMessageSchema)
      .max(L.contextMessages)
      .refine((messages) => messages.filter((message) => message.hit).length <= 1, {
        message: 'More than one message is the hit',
      }),
    /** Earlier messages may exist. */
    more_before: z.boolean(),
    /** Later messages may exist. */
    more_after: z.boolean(),
    /** Messages with no text between the first and the last shown. */
    left_out: count,
    trimmed: z.boolean(),
  })
  .strict();
export type AgentHistoryContextResponse = z.infer<typeof agentHistoryContextResponseSchema>;

export const AGENT_HISTORY_ERROR_CODES = [
  'history_grant_refused',
  'forbidden_host',
  'forbidden_origin',
  'not_found',
  'invalid_query',
  'history_query_empty',
  'history_link_gone',
  'history_agent_limited',
  'history_busy',
  'history_slow',
  'history_unavailable',
  'host_maintenance',
  'internal',
] as const;
export type AgentHistoryErrorCode = (typeof AGENT_HISTORY_ERROR_CODES)[number];

type AgentHistoryErrorEntry = Readonly<{
  status: 400 | 401 | 403 | 404 | 429 | 500 | 503;
  message: string;
}>;

const entry = (status: AgentHistoryErrorEntry['status'], message: string) =>
  Object.freeze({ status, message });

/** Each code's status and copy. The route answers from this record alone. */
export const AGENT_HISTORY_ERRORS: Readonly<Record<AgentHistoryErrorCode, AgentHistoryErrorEntry>> =
  Object.freeze({
    history_grant_refused: entry(401, 'Past-chat search is not available to this session.'),
    forbidden_host: entry(403, 'requests must address localhost'),
    forbidden_origin: entry(403, 'Browser requests are not accepted here.'),
    not_found: entry(404, 'No such route.'),
    invalid_query: entry(400, 'The request is not valid.'),
    history_query_empty: entry(400, 'The search has no word to look for'),
    history_link_gone: entry(404, 'That past chat or message cannot be found now.'),
    history_agent_limited: entry(429, 'Too many past-chat requests. Try again shortly.'),
    history_busy: entry(503, 'Past-chat search is busy. Try again shortly.'),
    history_slow: entry(503, 'The search took too long. Try more words.'),
    history_unavailable: entry(503, 'Past-chat search is not available right now.'),
    host_maintenance: entry(503, 'Puddle is pausing requests for maintenance. Try again shortly.'),
    internal: entry(500, 'Something went wrong. Try again.'),
  });

export const agentHistoryErrorSchema = z
  .object({
    v: version,
    error: z
      .object({
        code: z.enum(AGENT_HISTORY_ERROR_CODES),
        message: z.string().max(200),
      })
      .strict(),
  })
  .strict();
export type AgentHistoryError = z.infer<typeof agentHistoryErrorSchema>;

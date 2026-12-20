/**
 * The history index's task contracts (memory and history M8a). The daemon's
 * thread hands the worker its chat sources in bounded pages, and the worker
 * keeps the index: open or rebuild it, record a page of sources, catch one
 * source up by one slice, close it. Every reply holds counts, ids and fixed
 * words only: never a title, a message or a path. None is `long`: each does
 * one bounded piece of work.
 */
import { z } from 'zod';
import { defineContract } from '../contract.js';

const path = z.string().min(1).max(4096);
const count = z.number().int().nonnegative();
const profileInput = {
  profilesDir: path,
  profile: z.string().regex(/^[0-9a-f]{10}$/),
};

/** Chat sources in one page from the daemon's thread. */
export const INDEX_SOURCE_PAGE = 256;
/** Accounts a page names, the ones a transcript is looked for in. */
export const INDEX_ACCOUNTS = 64;
/** Archive sources recorded in one call, by uuid. */
export const INDEX_ARCHIVE_PAGE = 2_000;
/** The longest title kept for a source: the archive list's cut, and a chat's title. */
export const INDEX_TITLE_CHARS = 1_000;

/** What a reply says of the index as a whole. Anything but `ready` is coverage, not failure. */
export const INDEX_STATES = [
  'ready',
  'profile_missing',
  'unavailable',
  'storage_low',
  'index_full',
] as const;
const state = z.enum(INDEX_STATES);

export const indexOpenContract = defineContract({
  name: 'history-index-open',
  input: z
    .object({
      ...profileInput,
      /** Injected for tests. The index never passes 2 GiB. */
      maxBytes: z
        .number()
        .int()
        .min(64 * 1024)
        .max(2 * 1024 * 1024 * 1024)
        .optional(),
    })
    .strict(),
  output: z
    .object({
      state,
      rebuilt: z.enum(['missing', 'version', 'corrupt']).nullable(),
    })
    .strict(),
  progress: z.never(),
});

export const indexChatSourceSchema = z
  .object({
    /** The conversation's id in the catalogue. */
    id: z.number().int().positive(),
    agent: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    ref: z.string().min(1).max(128),
    /** `preferred_account_id`, looked in first. */
    account: z.number().int().positive().nullable(),
    title: z.string().max(INDEX_TITLE_CHARS).nullable(),
    updated: z.string().max(64).nullable(),
  })
  .strict();
export type IndexChatSource = z.infer<typeof indexChatSourceSchema>;

export const indexAccountSchema = z
  .object({
    id: z.number().int().positive(),
    agent: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    configDir: path,
  })
  .strict();
export type IndexAccount = z.infer<typeof indexAccountSchema>;

/**
 * One page of the profile's chat sources, already filtered on the daemon's
 * thread. `sweep` numbers one pass over the catalogue: on its `last` page
 * every chat source the pass did not name is gone.
 */
export const indexChatSourcesContract = defineContract({
  name: 'history-index-chat-sources',
  input: z
    .object({
      ...profileInput,
      sweep: z.number().int().positive(),
      accounts: z.array(indexAccountSchema).max(INDEX_ACCOUNTS),
      sources: z.array(indexChatSourceSchema).max(INDEX_SOURCE_PAGE),
      last: z.boolean(),
      /**
       * The daemon run's token (M8b, D5). Until a pass with this token reaches
       * its last page, every source a page names is checked once more, so the
       * first window after a daemon start looks at every transcript once.
       */
      recheck: z
        .string()
        .regex(/^[0-9a-f]{16}$/)
        .optional(),
    })
    .strict(),
  output: z.object({ state, added: count, changed: count, removed: count }).strict(),
  progress: z.never(),
});

/**
 * One page of archive chats, from the list's reconciled view of the manifest,
 * by uuid after `after`. On the last page every archive source the view no
 * longer holds is gone.
 */
export const indexArchiveSourcesContract = defineContract({
  name: 'history-index-archive-sources',
  input: z
    .object({
      ...profileInput,
      now: z.number().int().nonnegative(),
      after: z
        .string()
        .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
        .nullable(),
    })
    .strict(),
  output: z
    .object({
      state,
      added: count,
      /** Title or updated time changed, text kept. */
      changed: count,
      /** Source digest changed: the text is indexed again. */
      reindex: count,
      removed: count,
      next: z.string().nullable(),
    })
    .strict(),
  progress: z.never(),
});

/**
 * What one catch-up call did to its source:
 * - `indexed`: a slice was read and written (perhaps empty, when nothing was new).
 * - `reset`: the file was replaced, cut short or changed: its rows were
 *   deleted (all, or a bounded batch) and it starts again.
 * - `missing`: the file is not there; skipped and counted.
 * - `refused`: it is no source (a link, a special file, a name that does not
 *   match, a folder outside the profile, an agent without a transcript hook).
 * - `deferred`: a passing fault; left for a later call, nothing deleted. Set
 *   aside after `INDEX_DEFER_TRIES` in a row (see `parked`).
 * - `removed`: a gone source's rows were deleted.
 * - `none`: nothing needed work.
 */
export const INDEX_OUTCOMES = [
  'indexed',
  'reset',
  'missing',
  'refused',
  'deferred',
  'removed',
  'none',
] as const;

export const indexCatchUpInputSchema = z
  .object({
    ...profileInput,
    /** The source's id in the index, or null for the next one with work, newest first. */
    source: z.number().int().positive().nullable(),
    /**
     * Instead of `source`: the chat source of this catalogue conversation,
     * checked whether or not it waits for work (M8b's recent placements).
     */
    chat: z.number().int().positive().optional(),
  })
  .strict();

export const indexCatchUpOutputSchema = z
  .object({
    state,
    source: z.number().int().positive().nullable(),
    outcome: z.enum(INDEX_OUTCOMES),
    rows: count,
    /** True when this source has more to read: call again. */
    more: z.boolean(),
    /** Sources still waiting for work after this call. Always reaches 0: see `parked`. */
    waiting: count,
    /**
     * Sources set aside after `INDEX_DEFER_TRIES` deferrals in a row. They are
     * not in `waiting`, and the next source page that names one makes it wait
     * again for one more try. A caller stops when `waiting` is 0.
     */
    parked: count,
    /** Sources the index holds that are not gone: what coverage counts against (M8b). */
    known: count,
  })
  .strict();

export const indexCatchUpContract = defineContract({
  name: 'history-index-catch-up',
  input: indexCatchUpInputSchema,
  output: indexCatchUpOutputSchema,
  progress: z.never(),
});

/** Conversations a project narrows a search to, at most (M9a). More sets `project_cut`. */
export const INDEX_SEARCH_PROJECT_CONVERSATIONS = 2_000;

/**
 * The protocol package's search limits, roles and scopes, written out so a
 * thread that never searches never loads that package. A test holds them equal.
 */
export const INDEX_SEARCH_WIRE = {
  limits: {
    queryMinChars: 2,
    queryChars: 200,
    conversations: 20,
    hits: 3,
    snippetChars: 300,
    marks: 64,
  },
  roles: ['user', 'assistant', 'command', 'artifact'],
  scopes: ['all', 'chats', 'archive'],
} as const;
const HISTORY_SEARCH_LIMITS = INDEX_SEARCH_WIRE.limits;
const HISTORY_SEARCH_SCOPES = INDEX_SEARCH_WIRE.scopes;
const role = z.enum(INDEX_SEARCH_WIRE.roles);
/** A record uuid as a chat link's `m` takes it (`api/history/links.ts`). */
export const RECORD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * One search (M9a). `q` is already free of control characters and trimmed on
 * the daemon's thread. `conversations` are catalogue ids as decimal strings,
 * because `sources.key` is TEXT. The reply holds what a target needs, the
 * coverage counts `catchUp` reports, and the snippets: it is read only by the
 * search service, which never logs it.
 */
export const indexSearchContract = defineContract({
  name: 'history-index-search',
  input: z
    .object({
      ...profileInput,
      q: z.string().min(HISTORY_SEARCH_LIMITS.queryMinChars).max(HISTORY_SEARCH_LIMITS.queryChars),
      scope: z.enum(HISTORY_SEARCH_SCOPES),
      conversations: z
        .array(z.string().regex(/^[1-9][0-9]{0,15}$/))
        .max(INDEX_SEARCH_PROJECT_CONVERSATIONS)
        .nullable(),
      limit: z.number().int().min(1).max(HISTORY_SEARCH_LIMITS.conversations),
      hits: z.number().int().min(1).max(HISTORY_SEARCH_LIMITS.hits),
      /**
       * Catalogue ids, as decimal strings, whose chat rows are left out (M12b):
       * an agent's search leaves out its runtime's own conversation. Absent for
       * the owner's search. The counts leave it out too (F1).
       */
      exclude: z
        .array(z.string().regex(/^[1-9][0-9]{0,15}$/))
        .max(1)
        .optional(),
    })
    .strict(),
  output: z
    .object({
      conversations: z
        .array(
          z
            .object({
              source: z
                .object({
                  kind: z.enum(['chat', 'archive']),
                  key: z.string().max(64),
                  agent: z.string().max(64).nullable(),
                  ref: z.string().max(128).nullable(),
                  title: z.string().max(INDEX_TITLE_CHARS).nullable(),
                  updated: z.string().max(64).nullable(),
                })
                .strict(),
              hits: z
                .array(
                  z
                    .object({
                      role,
                      at: z.string().max(64).nullable(),
                      snippet: z.string().max(HISTORY_SEARCH_LIMITS.snippetChars),
                      marks: z
                        .array(z.tuple([count, z.number().int().positive()]))
                        .max(HISTORY_SEARCH_LIMITS.marks),
                      target: z.discriminatedUnion('kind', [
                        z
                          .object({
                            kind: z.literal('chat'),
                            cursor: z.string().max(1024),
                            /**
                             * The line's record uuid when it is a lower-case uuid,
                             * else null (M12b). Only the agent lane reads it, for a
                             * link: the owner's reply never carries it.
                             */
                            record: z.string().regex(RECORD_UUID).nullable(),
                          })
                          .strict(),
                        z
                          .object({
                            kind: z.literal('archive'),
                            message: z.number().int().positive().nullable(),
                          })
                          .strict(),
                      ]),
                    })
                    .strict(),
                )
                .min(1)
                .max(HISTORY_SEARCH_LIMITS.hits),
            })
            .strict(),
        )
        .max(HISTORY_SEARCH_LIMITS.conversations),
      counts: z.object({ waiting: count, parked: count, known: count }).strict(),
      cut: z.boolean(),
      partial: z.boolean(),
      reset: z.boolean(),
    })
    .strict(),
  progress: z.never(),
});

/** Lines of one record read back by a link lookup, at most (M9b). */
export const INDEX_LOOKUP_LINES = 8;

/**
 * One link lookup (M9b): the line of one conversation's chat source that holds
 * a record uuid. The reply is a cursor or a fixed word: it is read only by the
 * resolver, which never logs it. `unavailable` is "could not look", never
 * "not there".
 */
export const indexLookupContract = defineContract({
  name: 'history-index-lookup',
  input: z
    .object({
      ...profileInput,
      /** The catalogue conversation id, as a decimal string: `sources.key` is TEXT. */
      conversation: z.string().regex(/^[1-9][0-9]{0,15}$/),
      agent: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
      ref: z.string().min(1).max(128),
      record: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
    })
    .strict(),
  output: z.discriminatedUnion('result', [
    z.object({ result: z.literal('hit'), cursor: z.string().max(1024) }).strict(),
    z.object({ result: z.literal('absent') }).strict(),
    z.object({ result: z.literal('unavailable') }).strict(),
  ]),
  progress: z.never(),
});

export const indexCloseContract = defineContract({
  name: 'history-index-close',
  input: z.object({}).strict(),
  output: z.object({ closed: z.boolean() }).strict(),
  progress: z.never(),
});

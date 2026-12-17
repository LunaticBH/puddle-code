import { z } from 'zod';
import { HISTORY_LINK_LIMITS, parseHistoryLink, type HistoryLink } from './links.js';
import { historySearchTargetSchema } from './search.js';

/**
 * Opening a link to a past chat (application 28.80, memory and history M9b,
 * SPEC §6 "History links"). Local and SSH only: a remote lease is refused both
 * routes, and the connector has no row for either.
 *
 * - `GET /api/profiles/:id/history/resolve?link=<link>`: where a link opens
 *   now. A chat link opens the line that holds its record, a placement of the
 *   conversation when there is one, else the conversation itself. An archive
 *   link opens the chat at its message. `moved` is said only when Puddle
 *   positively knows the record or message is not there. A transcript that
 *   cannot be read now is 503, never `moved`.
 * - `GET /api/profiles/:id/history/conversations/:agent/:ref/transcript`: a
 *   page of a conversation no placement holds, in the session transcript
 *   route's page shape, with its query less the subagent `agent` field
 *   (`historyConversationPageQuerySchema`).
 *
 * A link's query holds a ref and a record uuid: neither is ever logged.
 */

/** The application minor links arrived in. */
export const HISTORY_LINKS_FEATURE = { major: 28, minor: 80 } as const;

/** The resolve query: one `link`, which the grammar must name, and nothing else. */
export const historyResolveQuerySchema = z.strictObject({
  link: z
    .string()
    .max(HISTORY_LINK_LIMITS.chars)
    .transform((text, context): HistoryLink => {
      const link = parseHistoryLink(text);
      if (link === null) {
        context.addIssue({ code: 'custom', message: 'Not a history link' });
        return z.NEVER;
      }
      return link;
    }),
});
export type HistoryResolveQuery = z.infer<typeof historyResolveQuerySchema>;

export const historyResolveResponseSchema = z.discriminatedUnion('result', [
  z.strictObject({ result: z.literal('target'), target: historySearchTargetSchema }),
  /** No indexed message with that record in the conversation, or no such archived message. */
  z.strictObject({ result: z.literal('moved') }),
]);
export type HistoryResolveResponse = z.infer<typeof historyResolveResponseSchema>;

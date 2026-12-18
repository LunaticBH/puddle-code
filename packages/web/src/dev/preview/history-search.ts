import {
  historySearchQuerySchema,
  type HistoryIndexCoverage,
  type HistorySearchConversation,
  type HistorySearchHit,
  type HistorySearchResponse,
  type HistorySearchScope,
} from '@puddle/shared';
import { chatProject, chatProjectSessions } from './chat-projects';
import { PREVIEW_ARCHIVED_SESSION, PREVIEW_REVEAL_CURSOR } from './chat-reveal';
import { PREVIEW_CONVERSATION, PREVIEW_CONVERSATION_CURSOR } from './conversation';
import { chatSession } from './data';

/**
 * Past-chat search in the UI preview (memory and history M11a). Every reply
 * is synthetic. `SEARCH_FIXTURES` maps a query word to what the host answers
 * for it, shared by the browser checks and the fixture test. A fixture with a
 * scope or project answers only for that scope or project. Every other query
 * gets a complete reply with no match.
 */

/** An archived chat's uuid, numbered as the archive fixture numbers its chats. */
const archiveUuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
/** The archive fixture's 5,000-message chat. */
export const SEARCH_LONG_CHAT = archiveUuid(1);

const coverage = (change: Partial<HistoryIndexCoverage> = {}): HistoryIndexCoverage => ({
  known: 1240,
  caught_up: 1240,
  parked: 0,
  building: false,
  stopped: 'caught_up',
  ...change,
});

/** A snippet with every place `word` occurs in it marked. */
function hit(
  snippet: string,
  word: string,
  target: HistorySearchHit['target'],
  role: HistorySearchHit['role'] = 'assistant',
  at: string | null = '2026-12-14T09:30:00.000Z',
): HistorySearchHit {
  const marks: Array<[number, number]> = [];
  const lower = snippet.toLowerCase();
  for (let from = lower.indexOf(word); from >= 0; from = lower.indexOf(word, from + word.length))
    marks.push([from, word.length]);
  return { role, at, snippet, marks, target };
}

const conversation = (
  title: string | null,
  hits: HistorySearchHit[],
  kind: HistorySearchConversation['kind'] = 'archive',
  updated: string | null = '2026-12-14T09:30:00.000Z',
): HistorySearchConversation => ({ kind, title, title_cut: false, updated, hits });

const found = (
  conversations: HistorySearchConversation[],
  change: Partial<HistorySearchResponse> = {},
): HistorySearchResponse => ({
  conversations,
  coverage: coverage(),
  cut: false,
  partial: false,
  project_cut: false,
  ...change,
});

const none = (change: Partial<HistorySearchResponse> = {}) => found([], change);

const archived = (n: number, message: number | null) =>
  ({ kind: 'archive', uuid: archiveUuid(n), message }) as const;

const error = (status: number, code: string, message: string) => ({
  status,
  body: { error: { code, message } },
});

interface Where {
  scope?: HistorySearchScope;
  project?: string;
}

export type SearchFixture = Where &
  ({ reply: HistorySearchResponse } | { status: number; body: unknown } | { throws: 'TypeError' });

const HOSTILE_TARGET = archived(4, 2);
const projectSessions = chatProjectSessions();

export const SEARCH_FIXTURES: Readonly<Record<string, SearchFixture>> = Object.freeze({
  // Every kind of target, for the palette (M11b).
  sample: {
    scope: 'all',
    reply: found([
      conversation(
        chatSession.title,
        [
          hit('A sample question about the layout.', 'sample', {
            kind: 'session',
            project: chatSession.project_id,
            session: chatSession.id,
            cursor: PREVIEW_REVEAL_CURSOR,
          }),
          hit(
            'The sample layout, in an archived chat.',
            'sample',
            {
              kind: 'session',
              project: PREVIEW_ARCHIVED_SESSION.project_id,
              session: PREVIEW_ARCHIVED_SESSION.id,
              cursor: PREVIEW_REVEAL_CURSOR,
            },
            'user',
          ),
        ],
        'chat',
      ),
      conversation(
        null,
        [
          hit('Sample question 20, in a conversation no chat holds.', 'sample', {
            kind: 'conversation',
            agent: PREVIEW_CONVERSATION.agent,
            ref: PREVIEW_CONVERSATION.ref,
            cursor: PREVIEW_CONVERSATION_CURSOR,
          }),
          hit('A sample this window cannot open.', 'sample', {
            kind: 'conversation',
            agent: 'claude-code',
            ref: '..',
            cursor: 'l1',
          }),
        ],
        'chat',
        null,
      ),
      conversation('A very long conversation about everything', [
        hit('Answer 4200. A sample with some text.', 'sample', archived(1, 4200)),
        hit(
          'A sample artifact no message mentions.',
          'sample',
          archived(1, null),
          'artifact',
          null,
        ),
      ]),
    ]),
  },
  // Archive hits, the first at message 4,200 of the long chat.
  answer: {
    scope: 'archive',
    reply: found([
      conversation('A very long conversation about everything', [
        hit('Answer 4200. Here is some text with a link.', 'answer', archived(1, 4200)),
        hit('Answer 4198. Here is some text with a link.', 'answer', archived(1, 4198)),
        hit(
          'Question 4199: what should I try next? An answer, please.',
          'answer',
          archived(1, 4199),
          'user',
        ),
      ]),
      conversation('Chat 10 about trip planning', [
        hit('Answer 2. Here is some text about the trip.', 'answer', archived(10, 2)),
      ]),
    ]),
  },
  // One reply as large as a reply can be: 20 conversations of 3 hits.
  many: {
    scope: 'archive',
    reply: found(
      Array.from({ length: 20 }, (_, c) =>
        conversation(
          `Chat ${c + 11} with many matches`,
          Array.from({ length: 3 }, (_, h) =>
            hit(
              `Many matches, number ${h + 1} of chat ${c + 11}.`,
              'many',
              archived(c + 11, h + 2),
            ),
          ),
        ),
      ),
    ),
  },
  // Snippets that must stay text.
  hostile: {
    scope: 'archive',
    reply: found([
      conversation('‮عنوان Arabic title', [
        {
          role: 'assistant',
          at: null,
          snippet:
            'hostile <img src=x onerror="window.__hostile=1"> and <script>window.__hostile=2</script>',
          marks: [
            [0, 7],
            [8, 4],
            [53, 8],
          ],
          target: HOSTILE_TARGET,
        },
        {
          role: 'user',
          at: null,
          snippet:
            'hostile [a link](https://evil.example/x) and puddle://chat/0000000001/claude-code/r?m=1',
          marks: [
            [0, 7],
            [8, 8],
            [12, 6],
            [18, 4],
            [45, 9],
          ],
          target: HOSTILE_TARGET,
        },
        {
          role: 'command',
          at: null,
          snippet: 'hostile ‮عربي text turned around',
          marks: [
            [0, 7],
            [9, 4],
          ],
          target: HOSTILE_TARGET,
        },
      ]),
    ]),
  },
  // The chat project fixture's own chats (M11b).
  novels: {
    scope: 'chats',
    project: chatProject.id,
    reply: found([
      conversation(
        projectSessions[0]!.title,
        [
          hit('Summer novels to read on the train.', 'novels', {
            kind: 'session',
            project: chatProject.id,
            session: projectSessions[0]!.id,
            cursor: 'l1',
          }),
        ],
        'chat',
      ),
      conversation(
        projectSessions[4]!.title,
        [
          hit('Novels about old maps.', 'novels', {
            kind: 'session',
            project: chatProject.id,
            session: projectSessions[4]!.id,
            cursor: 'l1',
          }),
        ],
        'chat',
      ),
    ]),
  },
  // No matches, each for its own reason.
  complete: { reply: none() },
  waiting: {
    reply: none({ coverage: coverage({ caught_up: 800, building: true, stopped: null }) }),
  },
  stopped: { reply: none({ coverage: coverage({ stopped: 'index_full' }) }) },
  cutoff: { reply: none({ cut: true }) },
  unchecked: { reply: none({ partial: true }) },
  reading: {
    reply: none({ coverage: coverage({ known: 0, caught_up: 0, building: true, stopped: null }) }),
  },
  nothing: { reply: none({ coverage: coverage({ known: 0, caught_up: 0 }) }) },
  notyet: { reply: none({ coverage: coverage({ known: 0, caught_up: 0, stopped: null }) }) },
  projectcut: { scope: 'chats', project: chatProject.id, reply: none({ project_cut: true }) },
  // Failures.
  emptyquery: error(400, 'history_query_empty', 'The search has no word to look for'),
  refused: error(400, 'invalid_query', 'The query is not valid'),
  superseded: error(409, 'history_superseded', 'A newer search replaced this one'),
  busy: error(503, 'history_busy', 'History is busy'),
  slow: error(503, 'history_slow', 'The search took too long'),
  unavailable: error(503, 'history_unavailable', 'History could not be read'),
  maintenance: error(503, 'host_maintenance', 'The host is pausing for maintenance'),
  upstream: error(503, 'upstream_unavailable', 'The daemon is unreachable'),
  gateway: error(502, 'upstream_unavailable', 'The daemon is unreachable'),
  missing: error(404, 'not_found', 'No such profile'),
  extra: { status: 200, body: { ...none(), later: true } },
  offline: { throws: 'TypeError' },
} satisfies Record<string, SearchFixture>);

/**
 * The preview host's answer to `GET …/history/search`. `coverage` replaces
 * every reply's coverage after a check sent `history-index`.
 */
export function answerHistorySearch(url: URL, coverageNow: HistoryIndexCoverage | null): Response {
  const parsed = historySearchQuerySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success)
    return Response.json(
      { error: { code: 'invalid_query', message: 'The query is not valid' } },
      { status: 400 },
    );
  const { q, scope, project } = parsed.data;
  const entry: SearchFixture | undefined = SEARCH_FIXTURES[q.toLowerCase()];
  const applies =
    entry !== undefined &&
    (entry.scope === undefined || entry.scope === scope) &&
    (entry.project === undefined || entry.project === project);
  const chosen: SearchFixture = applies ? entry : { reply: none() };
  if ('throws' in chosen) throw new TypeError('Failed to fetch');
  if ('status' in chosen) return Response.json(chosen.body, { status: chosen.status });
  const reply = coverageNow ? { ...chosen.reply, coverage: coverageNow } : chosen.reply;
  return Response.json(reply);
}

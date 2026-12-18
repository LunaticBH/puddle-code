import type { TranscriptEntry } from '@puddle/shared';
import { chatEntry as e, previewConversation, previewTranscriptReply } from './chat';
import { PREVIEW_ARCHIVED_SESSION, PREVIEW_REVEAL_CURSOR } from './chat-reveal';
import { PREVIEW_CONVERSATION, PREVIEW_CONVERSATION_CURSOR } from './conversation';
import { chatSession, profile } from './data';
import { LONG_CHAT, TABLE_CHAT } from './past-chats';

/**
 * Links to past chats in the UI preview (memory and history M10c). Synthetic
 * data only. A browser check opts in before the page loads with
 * `sessionStorage['puddle-preview-chat-links']` set to any value, together
 * with M10a's `puddle-preview-chat-reveal`. Then the sample chat session and
 * M10a's archived session serve `previewLinkConversation`, the conversation
 * route serves it for ref `preview-links`, and the resolver answers each link
 * by its ref:
 *
 * - `preview-ref`: the sample chat session at `PREVIEW_REVEAL_CURSOR`.
 * - `preview-archived`: M10a's archived session at the same cursor.
 * - `preview-conversation`: M10b's conversation at its cursor.
 * - `preview-links`: this conversation at the entry whose uuid is `m`, else moved.
 * - `preview-busy` and `preview-unavailable`: 503 `history_busy` and
 *   `history_unavailable`. `preview-maintenance`: 503 `host_maintenance`.
 *   `preview-refused`: 400. `preview-unknown`: 404 `not_found`.
 *   `preview-broken`: 500. `preview-malformed`: a reply the schema refuses.
 *   `preview-network`: a network failure.
 * - `preview-moved` and any other link: moved.
 *
 * Unset, nothing changes for any other check.
 */
const KEY = 'puddle-preview-chat-links';
const enabled = () =>
  typeof sessionStorage !== 'undefined' && (sessionStorage.getItem(KEY) ?? '') !== '';

const AGENT = PREVIEW_CONVERSATION.agent;
const P = profile.id;

/** A lowercase uuid the link grammar accepts. */
const uuidOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

/** A chat link to `ref` naming message `m`. */
export const chatLinkTo = (ref: string, m: string, profileId: string = P) =>
  `puddle://chat/${profileId}/${AGENT}/${ref}?m=${m}`;

/** The message every case link names, unless the case says otherwise. */
export const PREVIEW_LINK_MESSAGE = uuidOf(0xc0ffee);

/** The uuid of the link turn's session-target message, which `preview-links` names. */
export const PREVIEW_LINKS_SESSION_ENTRY = uuidOf(0xc102);

/** One assistant message per resolver case: its label, its link and its data name. */
export const PREVIEW_LINK_CASES = Object.freeze([
  { name: 'session', link: chatLinkTo('preview-ref', PREVIEW_LINK_MESSAGE) },
  { name: 'archived', link: chatLinkTo('preview-archived', PREVIEW_LINK_MESSAGE) },
  { name: 'conversation', link: chatLinkTo('preview-conversation', PREVIEW_LINK_MESSAGE) },
  { name: 'links', link: chatLinkTo('preview-links', PREVIEW_LINKS_SESSION_ENTRY) },
  { name: 'moved', link: chatLinkTo('preview-moved', PREVIEW_LINK_MESSAGE) },
  { name: 'busy', link: chatLinkTo('preview-busy', PREVIEW_LINK_MESSAGE) },
  { name: 'unavailable', link: chatLinkTo('preview-unavailable', PREVIEW_LINK_MESSAGE) },
  { name: 'maintenance', link: chatLinkTo('preview-maintenance', PREVIEW_LINK_MESSAGE) },
  { name: 'refused', link: chatLinkTo('preview-refused', PREVIEW_LINK_MESSAGE) },
  { name: 'unknown', link: chatLinkTo('preview-unknown', PREVIEW_LINK_MESSAGE) },
  { name: 'broken', link: chatLinkTo('preview-broken', PREVIEW_LINK_MESSAGE) },
  { name: 'malformed', link: chatLinkTo('preview-malformed', PREVIEW_LINK_MESSAGE) },
  { name: 'network', link: chatLinkTo('preview-network', PREVIEW_LINK_MESSAGE) },
  { name: 'archive-message', link: `puddle://archive/${P}/${LONG_CHAT}?m=4200` },
  { name: 'archive', link: `puddle://archive/${P}/${TABLE_CHAT}` },
  { name: 'other-profile', link: chatLinkTo('preview-ref', PREVIEW_LINK_MESSAGE, '0000000009') },
] as const);

/** Links in the thinking block and the compaction summary. */
export const PREVIEW_THINKING_LINK = chatLinkTo('preview-ref', uuidOf(0xc0ffef));
export const PREVIEW_SUMMARY_LINK = chatLinkTo('preview-ref', uuidOf(0xc0fff0));

/** Forms the grammar refuses: each stays text, and none is shortened into a link. */
const U = PREVIEW_LINK_MESSAGE;
export const PREVIEW_REFUSED_FORMS = Object.freeze([
  `puddle://archive/${P}/${LONG_CHAT}%41?m=3`,
  `puddle://archive/${P}/${LONG_CHAT}#x`,
  `puddle://archive/${P}/${LONG_CHAT}?m=3&n=1`,
  `PUDDLE://chat/${P}/${AGENT}/preview-ref?m=${U}`,
  `puddle://${PREVIEW_ARCHIVED_SESSION.id}/src/a.ts`,
  `puddle://chat/${P}/${AGENT}/x%notes.com?m=${U}`,
]);
const REFUSED_PROSE = [
  'These stay text:',
  '',
  ...PREVIEW_REFUSED_FORMS.map((form) => `- ${form}`),
  `- in a code span: \`${chatLinkTo('preview-ref', U)}\``,
  `- [a parent ref](puddle://chat/${P}/${AGENT}/../x?m=${U})`,
].join('\n');

/** The sample conversation, then a turn of links to past chats with uuids the grammar accepts. */
export const previewLinkConversation: readonly TranscriptEntry[] = (() => {
  const entries = [...previewConversation];
  let line = Math.max(...entries.map((entry) => Number(entry.cursor.slice(1)))) + 1;
  const next = () => line++;
  entries.push(e.user(uuidOf(0xc100), next(), 'Link me to the earlier messages.'));
  entries.push(
    e.thinking(uuidOf(0xc101), next(), `The first is ${PREVIEW_THINKING_LINK}.`, 'msg-links-think'),
  );
  PREVIEW_LINK_CASES.forEach(({ name, link }, index) => {
    const id = index === 0 ? PREVIEW_LINKS_SESSION_ENTRY : uuidOf(0xc110 + index);
    entries.push(e.assistant(id, next(), `The ${name} case: ${link}.`, `msg-links-${name}`));
    // A tool call after the third case, so Copy link meets one at the reading line.
    if (index === 2)
      entries.push(
        e.toolCall(uuidOf(0xc103), next(), 'tool-links', 'Read', 'notes.md', 'msg-links-tool'),
      );
  });
  entries.push(e.marker(uuidOf(0xc104), next(), 'compaction'));
  entries.push(
    e.marker(
      uuidOf(0xc105),
      next(),
      'compact_summary',
      `Earlier turns linked ${PREVIEW_SUMMARY_LINK}.`,
    ),
  );
  entries.push(e.assistant(uuidOf(0xc106), next(), REFUSED_PROSE, 'msg-links-refused'));
  return entries;
})();

const errorReply = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });

const RESOLVE = `/api/profiles/${P}/history/resolve`;
const CONVERSATION = `/api/profiles/${P}/history/conversations/${AGENT}/preview-links/transcript`;
const TRANSCRIPT = /^\/api\/sessions\/([^/]+)\/transcript$/;
const CHAT = /^puddle:\/\/chat\/[^/]+\/[^/]+\/([^?]+)\?m=(.+)$/;

const target = (value: unknown) => Response.json({ result: 'target', target: value });
const moved = () => Response.json({ result: 'moved' });

function resolveAnswer(link: string): Response {
  const match = CHAT.exec(link);
  if (!match) return moved();
  const [, ref, m] = match;
  switch (ref) {
    case 'preview-ref':
      return target({
        kind: 'session',
        project: chatSession.project_id,
        session: chatSession.id,
        cursor: PREVIEW_REVEAL_CURSOR,
      });
    case 'preview-archived':
      return target({
        kind: 'session',
        project: PREVIEW_ARCHIVED_SESSION.project_id,
        session: PREVIEW_ARCHIVED_SESSION.id,
        cursor: PREVIEW_REVEAL_CURSOR,
      });
    case 'preview-conversation':
      return target({
        kind: 'conversation',
        agent: AGENT,
        ref: PREVIEW_CONVERSATION.ref,
        cursor: PREVIEW_CONVERSATION_CURSOR,
      });
    case 'preview-links': {
      const entry = previewLinkConversation.find((candidate) => candidate.uuid === m);
      return entry
        ? target({ kind: 'conversation', agent: AGENT, ref: 'preview-links', cursor: entry.cursor })
        : moved();
    }
    case 'preview-busy':
      return errorReply(503, 'history_busy', 'History is busy');
    case 'preview-unavailable':
      return errorReply(503, 'history_unavailable', 'History cannot be read now');
    case 'preview-maintenance':
      return errorReply(503, 'host_maintenance', 'The host is being maintained');
    case 'preview-refused':
      return errorReply(400, 'invalid_request', 'The link was refused');
    case 'preview-unknown':
      return errorReply(404, 'not_found', 'No such profile');
    case 'preview-broken':
      return errorReply(500, 'internal', 'Something failed');
    case 'preview-malformed':
      return Response.json({ result: 'target' });
    case 'preview-network':
      throw new TypeError('Failed to fetch');
    default:
      return moved();
  }
}

/** The scenario's answer, else null for the preview's own routes. */
export async function chatLinksAnswer(method: string, url: URL): Promise<Response | null> {
  if (!enabled() || method !== 'GET') return null;
  if (url.pathname === RESOLVE) return resolveAnswer(url.searchParams.get('link') ?? '');
  if (url.pathname === CONVERSATION) {
    const reply = previewTranscriptReply(previewLinkConversation, url.searchParams);
    if (!reply.ok) return reply;
    const page = (await reply.json()) as Record<string, unknown>;
    return Response.json({ ...page, agent_session_ref: 'preview-links' });
  }
  const transcript = TRANSCRIPT.exec(url.pathname);
  if (!transcript) return null;
  const archived = transcript[1] === PREVIEW_ARCHIVED_SESSION.id;
  if (!archived && transcript[1] !== chatSession.id) return null;
  const reply = previewTranscriptReply(previewLinkConversation, url.searchParams);
  if (!archived || !reply.ok) return reply;
  const page = (await reply.json()) as Record<string, unknown>;
  return Response.json({ ...page, agent_session_ref: 'preview-archived' });
}

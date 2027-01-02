import { HISTORY_LINKS_FEATURE, SELF_PROTOCOL, type TranscriptEntry } from '@puddle/shared';
import { chatEntry as e, lineCursor, previewConversation, previewTranscriptReply } from './chat';
import { profile, version } from './data';

/**
 * The read-only conversation view in the UI preview (memory and history
 * M10b). Synthetic data only. It answers the history route for the preview
 * profile and agent `claude-code`:
 *
 * - `preview-conversation` and `preview-ref` (the sample chat session's ref)
 *   serve this module's own entries: the sample conversation with a subagent
 *   call, an unknown record, an oversized record, a cut message and a tool
 *   result with cut output added at its end. Every added id is of the sample's
 *   `u<n>` and `a<n>` kind, which the link grammar refuses.
 * - `preview-busy` answers 503 `history_busy`, `preview-unavailable` 503
 *   `history_unavailable`, `preview-broken` 500, and any other ref (or agent)
 *   404 `not_found`, as `preview-gone` does.
 * - An `after` cursor `stale` answers 409 `transcript_cursor_stale`, and
 *   `busy` answers 503 `history_busy`.
 *
 * `sessionStorage['puddle-preview-conversation']` set to `old-host` makes
 * `/api/version` answer the fork counter below the links feature, and set to
 * `version-fails` makes every version read fail with 500 while it stays set:
 * more than one part of the page reads the version, so a count of failures
 * would not say which read failed. A check clears it before Try again.
 * Unset, nothing changes for any other check.
 */
export const PREVIEW_CONVERSATION = Object.freeze({
  agent: 'claude-code',
  ref: 'preview-conversation',
});

/** An entry cursor near the middle of the conversation: "Sample question 20". */
export const PREVIEW_CONVERSATION_CURSOR = lineCursor(50);

const SCENARIO = 'puddle-preview-conversation';
const scenario = () =>
  typeof sessionStorage === 'undefined' ? '' : (sessionStorage.getItem(SCENARIO) ?? '');

/** The version this module's pages were checked against, and one invented newer version. */
const CHECKED_VERSION = '2.1.303';
const NEWER_VERSION = '2.1.304';

const SERVED = new Set(['preview-conversation', 'preview-ref']);

export const previewConversationEntries: readonly TranscriptEntry[] = (() => {
  const entries = [...previewConversation];
  let line = Math.max(...entries.map((entry) => Number(entry.cursor.slice(1)))) + 1;
  const next = () => line++;
  entries.push(e.user('u100', next(), 'Ask a subagent to list the sample packages.'));
  entries.push(
    e.toolCall('a100', next(), 'tool-agent', 'Agent', 'List the sample packages', 'msg-a100'),
  );
  entries.push(
    e.toolResult('a101', next(), 'tool-agent', 'The sample has one web package.', {
      agent_id: 'a1b2c3d4e5f60718',
    }),
  );
  entries.push(e.unknown('u101', next(), 'novel'));
  entries.push(e.oversized('u102', next()));
  const cut = e.assistant(
    'a102',
    next(),
    'A long reply the transcript kept only in part.',
    'msg-a102',
  );
  entries.push({
    ...cut,
    parts: cut.parts.map((part) => ({ ...part, cut: true })),
  } as TranscriptEntry);
  entries.push(e.toolCall('a103', next(), 'tool-log', 'Bash', 'cat build.log', 'msg-a103'));
  entries.push(
    e.toolResult('a104', next(), 'tool-log', 'Build started', {
      tail: 'Build finished',
      cut: true,
      total_bytes: 512 * 1024,
    }),
  );
  entries.push(e.assistant('a105', next(), 'That is the whole sample conversation.', 'msg-a105'));
  return entries;
})();

const errorReply = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });

const ROUTE = new RegExp(
  `^/api/profiles/${profile.id}/history/conversations/([^/]+)/([^/]+)/transcript$`,
);

/** The version answer under the scenario, else null for the preview's own. */
export function previewConversationVersion(): Response | null {
  switch (scenario()) {
    case 'old-host':
      return Response.json({
        ...version,
        protocol: { ...SELF_PROTOCOL, fork: HISTORY_LINKS_FEATURE.fork - 1 },
      });
    case 'version-fails':
      return errorReply(500, 'internal', 'The version read failed');
    default:
      return null;
  }
}

/** The synthetic agent list while a conversation shows, so its header names Claude Code. */
export function previewConversationAgents(): Response | null {
  if (typeof location === 'undefined' || !location.pathname.startsWith('/conversation'))
    return null;
  return Response.json([
    {
      id: 'claude-code',
      display_name: 'Claude Code',
      capabilities: { resume: true, skip_permissions: false },
    },
  ]);
}

/** The history route's answer, else null for any other request. */
export async function previewConversationAnswer(
  method: string,
  url: URL,
): Promise<Response | null> {
  const match = method === 'GET' ? ROUTE.exec(url.pathname) : null;
  if (!match) return null;
  const [, agent, ref] = match;
  if (agent !== PREVIEW_CONVERSATION.agent)
    return errorReply(404, 'not_found', 'No such conversation');
  switch (ref) {
    case 'preview-busy':
      return errorReply(503, 'history_busy', 'History is busy');
    case 'preview-unavailable':
      return errorReply(503, 'history_unavailable', 'History cannot be read now');
    case 'preview-broken':
      return errorReply(500, 'internal', 'Something failed');
  }
  if (!SERVED.has(ref!)) return errorReply(404, 'not_found', 'No such conversation');
  switch (url.searchParams.get('after')) {
    case 'stale':
      return errorReply(409, 'transcript_cursor_stale', 'The transcript changed');
    case 'busy':
      return errorReply(503, 'history_busy', 'History is busy');
  }
  const reply = previewTranscriptReply(previewConversationEntries, url.searchParams);
  if (!reply.ok) return reply;
  const page = (await reply.json()) as Record<string, unknown>;
  return Response.json({
    ...page,
    agent_session_ref: ref,
    checked_version: CHECKED_VERSION,
    newer_versions: [NEWER_VERSION],
  });
}

import { sessionSchema, type Session } from '@puddle/shared';
import { chatSession } from './data';
import { lineCursor, previewConversation, previewTranscriptReply, transcriptPage } from './chat';

/**
 * The chat reveal in the UI preview (memory and history M10a). Synthetic data
 * only. A browser check opts in before the page loads with
 * `sessionStorage['puddle-preview-chat-reveal']` set to any value. Then the
 * preview lists the sample chat session and an archived Claude Code session in
 * its project and in `/api/sessions`, and serves the sample conversation for
 * both. These `after` cursors answer as a host would: `stale` with 409
 * `transcript_cursor_stale`, `busy` with 503, `pending` with a pending page and
 * `rebranch` with a rebranch page. Unset, nothing changes for any other check.
 */
const KEY = 'puddle-preview-chat-reveal';
/** Unit tests read these fixtures without a browser: no storage means the plain preview. */
const enabled = () =>
  typeof sessionStorage !== 'undefined' && (sessionStorage.getItem(KEY) ?? '') !== '';

/** An archived Claude Code session with the sample conversation. */
export const PREVIEW_ARCHIVED_SESSION: Session = sessionSchema.parse({
  ...chatSession,
  id: '00000000-0000-4000-8000-0000000000c2',
  agent_session_ref: 'preview-archived',
  title: 'Archived chat about the layout',
  status: 'archived',
});

/** An entry cursor near the start of the sample conversation: "Sample question 5". */
export const PREVIEW_REVEAL_CURSOR = lineCursor(20);

/**
 * The profile's saved UI state, kept in the tab's session storage under the
 * scenario, so a reload reopens the same panes and tabs as a host would: the
 * chat's saved place is keyed by its pane.
 */
const STATE_KEY = `${KEY}-state`;
let stateRestored = false;
export function restoreChatRevealState(state: object): void {
  if (!enabled() || stateRestored) return;
  stateRestored = true;
  const raw = sessionStorage.getItem(STATE_KEY);
  if (raw !== null) Object.assign(state, JSON.parse(raw) as object);
}
export function keepChatRevealState(state: object): void {
  if (enabled()) sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
}

/** The sessions the scenario adds to the preview's lists. */
export function chatRevealSessions(): Session[] {
  return enabled() ? [chatSession, PREVIEW_ARCHIVED_SESSION] : [];
}

const errorReply = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });

/** A transcript answer under the scenario, else null for the preview's own routes. */
export async function chatRevealTranscript(
  session: string,
  search: URLSearchParams,
): Promise<Response | null> {
  if (!enabled()) return null;
  const archived = session === PREVIEW_ARCHIVED_SESSION.id;
  if (!archived && session !== chatSession.id) return null;
  const ref = archived ? 'preview-archived' : 'preview-ref';
  switch (search.get('after')) {
    case 'stale':
      return errorReply(409, 'transcript_cursor_stale', 'The transcript changed');
    case 'busy':
      return errorReply(503, 'transcript_busy', 'The transcript cannot be read now');
    case 'pending':
      return Response.json(transcriptPage([], { agent_session_ref: ref, pending: true }));
    case 'rebranch':
      return Response.json(
        transcriptPage(previewConversation.slice(0, 4), { agent_session_ref: ref, rebranch: true }),
      );
  }
  const reply = previewTranscriptReply(previewConversation, search);
  if (!archived || !reply.ok) return reply;
  const page = (await reply.json()) as Record<string, unknown>;
  return Response.json({ ...page, agent_session_ref: ref });
}

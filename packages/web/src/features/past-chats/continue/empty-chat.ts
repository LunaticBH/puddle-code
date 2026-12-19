import type { Session } from '@puddle/shared';
import { CHAT_AGENT } from '../../chat/availability';
import { CHAT_STORE_MESSAGES, type ChatStoreSnapshot } from '../../chat/state/chat-store';

/**
 * The line in an empty continued chat (memory and history M17b, contract C12).
 * Everything here is derived from the session row and the chat store's
 * snapshot as they are now: no timer and no stored mark, so every window shows
 * the same thing, also after a reload. Whether the project continues a chat
 * comes from one read, `GET /api/projects/:id/continued`, asked only when the
 * rest already holds.
 */

export type EmptyContinuedVariant =
  'waiting' | 'stopped' | 'waiting-unread' | 'stopped-unread' | 'home';

const START = 'send any message, which asks Claude to start.';
const IN_TERMINAL =
  'If the terminal asks a question, answer it there. If text waits in Claude’s prompt, press Enter there.';
const UNREAD = 'Puddle cannot tell yet whether Claude has started in this chat.';

/** Every line, exact. Apostrophes are U+2019. None says a message was lost. */
export const EMPTY_CONTINUED_LINES: Readonly<Record<EmptyContinuedVariant, string>> = Object.freeze(
  {
    waiting: `Claude has not started in this chat. ${IN_TERMINAL} Or ${START}`,
    stopped: `Claude has not started in this chat, and it is not running. Choose Resume, then ${START}`,
    'waiting-unread': `${UNREAD} ${IN_TERMINAL} Or ${START}`,
    'stopped-unread': `${UNREAD} Claude is not running. Choose Resume, then ${START}`,
    home: 'This project continues a chat from the Claude app. Any message you send in a new chat here asks Claude to start.',
  },
);

/**
 * A whole read that found nothing: no entry, no older page and no hidden
 * record. A transcript of hidden records only has had Claude write something.
 */
export function transcriptKnownEmpty(snapshot: ChatStoreSnapshot): boolean {
  return (
    snapshot.status === 'ready' &&
    snapshot.entries.length === 0 &&
    snapshot.older === null &&
    snapshot.atEnd &&
    snapshot.hidden === 0
  );
}

/**
 * The store's `unavailable` wording: a 404 that is not `transcript_unsupported`.
 * The web cannot tell a missing transcript file from the other causes (W1),
 * so this claims only that the transcript cannot be read now.
 */
export function transcriptUnreadable(snapshot: ChatStoreSnapshot): boolean {
  return snapshot.status === 'unavailable' && snapshot.error === CHAT_STORE_MESSAGES.unavailable;
}

/** Which chat pane line fits, or null for none (decisions 1 to 3). */
export function emptyChatVariant(
  session: Session,
  snapshot: ChatStoreSnapshot,
  readOnly: boolean,
): Exclude<EmptyContinuedVariant, 'home'> | null {
  if (readOnly || session.kind !== 'agent' || session.agent_type !== CHAT_AGENT) return null;
  if (session.account_switching !== undefined) return null;
  const waiting = session.status === 'waiting_input';
  const stopped = session.status === 'exited' || session.status === 'interrupted';
  if (!waiting && !stopped) return null;
  if (transcriptKnownEmpty(snapshot)) return waiting ? 'waiting' : 'stopped';
  if (transcriptUnreadable(snapshot)) return waiting ? 'waiting-unread' : 'stopped-unread';
  return null;
}

/**
 * Whether the home asks the continued read (decision 13): only once the
 * project's sessions are known, and only when it has none at all, of any kind
 * or status.
 */
export function homeNeedsContinuedRead(
  sessions: readonly Session[],
  projectId: string,
  sessionsKnown: boolean,
): boolean {
  return sessionsKnown && !sessions.some((session) => session.project_id === projectId);
}

/** The shape every project id has. Anything else is never put in a path (decision 9). */
export function continuedProjectId(id: string): boolean {
  return /^[0-9a-f]{10}$/.test(id);
}

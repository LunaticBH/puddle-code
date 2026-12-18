import { HISTORY_LINK_AGENT_PATTERN, HISTORY_LINK_REF_CHARS } from '@puddle/shared';

/**
 * The read-only conversation view's path (memory and history M10b), built in
 * this one place. The agent follows the shared link grammar, and the ref is
 * 1 to 128 characters of `[A-Za-z0-9._-]`, never `.` or `..`, so it is always
 * one path segment.
 */
const REF = /^[A-Za-z0-9._-]+$/;

export function validConversation(agent: string, ref: string): boolean {
  return (
    HISTORY_LINK_AGENT_PATTERN.test(agent) &&
    ref.length >= 1 &&
    ref.length <= HISTORY_LINK_REF_CHARS &&
    REF.test(ref) &&
    ref !== '.' &&
    ref !== '..'
  );
}

export function conversationPath(agent: string, ref: string): string {
  if (!validConversation(agent, ref)) throw new TypeError('Not a conversation Puddle can open');
  return `/conversation/${agent}/${ref}`;
}

/** Router state asking the view to open at one entry. The cursor never enters the URL. */
export interface ConversationReveal {
  conversationReveal: string;
}

/** The longest reveal cursor the view accepts, as a transcript cursor's bound. */
const REVEAL_CHARS = 1024;

export function readConversationReveal(state: unknown): string | null {
  if (typeof state !== 'object' || state === null) return null;
  const cursor = (state as { conversationReveal?: unknown }).conversationReveal;
  return typeof cursor === 'string' && cursor.length >= 1 && cursor.length <= REVEAL_CHARS
    ? cursor
    : null;
}

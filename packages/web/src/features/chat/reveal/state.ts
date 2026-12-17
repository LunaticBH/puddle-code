import type { ChatAvailability } from '../availability';

/**
 * The one-shot router state that opens a session's chat at one transcript
 * entry (memory and history M10a). The cursor never goes in the URL: it lives
 * in the history entry's state, and is cleared once a workspace has taken it.
 */
export interface ChatReveal {
  chatReveal: { session: string; cursor: string };
}

export type ChatRevealTarget = ChatReveal['chatReveal'];

const SESSION_CHARS = 64;
/** The saved cursor's own bound (`view-state.ts`). */
const CURSOR_CHARS = 1024;

const bounded = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= max;

/** The reveal a router state names, else null. */
export function readChatReveal(state: unknown): ChatRevealTarget | null {
  if (typeof state !== 'object' || state === null) return null;
  const reveal = (state as { chatReveal?: unknown }).chatReveal;
  if (typeof reveal !== 'object' || reveal === null) return null;
  const { session, cursor } = reveal as { session?: unknown; cursor?: unknown };
  if (!bounded(session, SESSION_CHARS) || !bounded(cursor, CURSOR_CHARS)) return null;
  return { session, cursor };
}

/**
 * Drops the reveal from the current history entry with one raw
 * `replaceState`, keeping every other field of the entry and of its router
 * state, and the URL. Never `navigate`: the router's push intercept and the
 * desktop bridge are not asked. The router's own location keeps the old state
 * under the same key, so readers check `window.history.state` as well.
 */
export function clearChatRevealState(
  history: History = window.history,
  url: string = window.location.href,
): void {
  const state: unknown = history.state;
  if (typeof state !== 'object' || state === null) return;
  const usr: unknown = (state as { usr?: unknown }).usr;
  if (typeof usr !== 'object' || usr === null || !('chatReveal' in usr)) return;
  const { chatReveal: _dropped, ...rest } = usr as Record<string, unknown>;
  history.replaceState({ ...(state as Record<string, unknown>), usr: rest }, '', url);
}

export interface ChatRevealActionInput {
  /** The reveal the router's location names. */
  reveal: ChatRevealTarget | null;
  /** The router location's key. */
  key: string;
  /** The reveal the live history entry still holds (`window.history.state.usr`). */
  live: ChatRevealTarget | null;
  /** Location keys whose reveal a run already took. */
  consumed: ReadonlySet<string>;
  activeSession: string | null;
  /** Whether the active session is in its project's list yet. */
  listed: boolean;
  /** Whether the host's version is known. */
  versionKnown: boolean;
  /** Whether the version read failed with no data. */
  versionFailed: boolean;
  availability: ChatAvailability;
  narrow: boolean;
}

export type ChatRevealAction = 'none' | 'wait' | 'reveal' | 'terminal' | 'failed';

/**
 * What the workspace's navigation run does with a reveal. `wait` until the
 * session is listed and the version read has settled, so the session's tab
 * opens once, in the view the reveal needs. A chat is called terminal-only
 * only once the version is known.
 */
export function chatRevealAction(input: ChatRevealActionInput): ChatRevealAction {
  const { reveal, live } = input;
  if (reveal === null || input.consumed.has(input.key)) return 'none';
  if (live === null || live.session !== reveal.session || live.cursor !== reveal.cursor)
    return 'none';
  if (reveal.session !== input.activeSession) return 'none';
  if (!input.listed) return 'wait';
  if (!input.versionKnown) return input.versionFailed ? 'failed' : 'wait';
  if (input.availability === 'unavailable') return 'terminal';
  return 'reveal';
}

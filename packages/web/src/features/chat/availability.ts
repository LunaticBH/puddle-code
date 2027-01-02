import {
  type Session,
  type TabRef,
  type TerminalTabView,
  supportsForkFeature,
  type PeerProtocol,
} from '@puddle/shared';

type TerminalRef = Extract<TabRef, { type: 'terminal' }>;

/**
 * The fork number that keeps a terminal tab's `view` (fork 56, chat-mode C6), not the
 * transcript route's fork 55: a fork 55 daemon strips `view` from the tab on every
 * write, so a chat chosen there would silently turn back into a terminal.
 */
export const CHAT_VIEW_FEATURE = { fork: 56 } as const;

/**
 * The fork number that sends live transcript hints over the WebSocket (fork 57,
 * chat-mode C11). An older daemon refuses the subscription as a malformed
 * message, so its chats pull on status changes instead.
 */
export const LIVE_TRANSCRIPT_FEATURE = { fork: 57 } as const;

export function liveTranscripts(protocol: PeerProtocol | null | undefined): boolean {
  return supportsForkFeature(protocol, LIVE_TRANSCRIPT_FEATURE);
}

/** The only agent whose transcript the daemon can project (`chatTranscript`). */
export const CHAT_AGENT = 'claude-code';

/**
 * Whether a session is an agent whose chat can exist, whatever its mode or
 * the daemon's version. The chat's availability and the phone composer's
 * whole-message rule (C20) both start from this one check.
 */
export function chatAgentSession(
  session: Pick<Session, 'kind' | 'agent_type'> | null | undefined,
): boolean {
  return session?.kind === 'agent' && session.agent_type === CHAT_AGENT;
}

/**
 * Whether a session's tab may show the chat. `interactive` sessions get the
 * full chat, `read-only` (headless) sessions get the history without a
 * composer, and everything else stays a terminal.
 */
export type ChatAvailability = 'interactive' | 'read-only' | 'unavailable';

export function chatAvailability(
  session: Pick<Session, 'kind' | 'agent_type' | 'agent_mode'> | null | undefined,
  protocol: PeerProtocol | null | undefined,
): ChatAvailability {
  if (!session || !chatAgentSession(session)) return 'unavailable';
  // Unknown while the version query is in flight: the terminal until it settles.
  if (!supportsForkFeature(protocol, CHAT_VIEW_FEATURE)) return 'unavailable';
  return session.agent_mode === 'headless' ? 'read-only' : 'interactive';
}

/**
 * What a terminal tab shows: its stored view, else the client default, but
 * only where the chat is offered. A stored `chat` on a session that cannot
 * have one (another host, an older daemon) shows the terminal and keeps the
 * stored value for when it can.
 */
export function resolveTerminalView(
  ref: TerminalRef,
  availability: ChatAvailability,
  defaultView: TerminalTabView,
): TerminalTabView {
  if (availability === 'unavailable') return 'terminal';
  return ref.view ?? defaultView;
}

export function toggledTerminalView(view: TerminalTabView): TerminalTabView {
  return view === 'chat' ? 'terminal' : 'chat';
}

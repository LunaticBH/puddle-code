import { useMemo } from 'react';
import type { Session, TabRef, TerminalTabView } from '@puddle/shared';
import { useDaemonVersion } from '../../lib/queries/queries';
import { agentSessionViewOf, useClientSettings } from '../../lib/settings/client-settings';
import {
  chatAvailability,
  liveTranscripts,
  resolveTerminalView,
  type ChatAvailability,
} from './availability';
import { subagentTranscripts } from './subagent';
import { promptAnswers } from './prompts/prompt-card';

type TerminalRef = Extract<TabRef, { type: 'terminal' }>;

/**
 * The one decision about what each agent session tab shows (chat-mode C7):
 * the tab strip's toggle, the pane body, the warm terminal set and the
 * hotkey all read it, so they can never disagree about a tab.
 */
export interface TerminalViews {
  /** The client setting an absent `view` follows. */
  defaultView: TerminalTabView;
  /** The host sends live transcript hints (28.47), so chats follow them. */
  liveTranscripts: boolean;
  /** The host pages a subagent's own conversation (28.49), so calls open it. */
  subagentTranscripts: boolean;
  /** The host answers a known permission prompt from the chat (28.51, C25). */
  promptAnswers: boolean;
  availability(session: string): ChatAvailability;
  viewOf(ref: TerminalRef): TerminalTabView;
}

export function useTerminalViews(sessions: readonly Session[]): TerminalViews {
  const protocol = useDaemonVersion().data?.protocol;
  const defaultView = agentSessionViewOf(useClientSettings());
  return useMemo(() => {
    const byId = new Map(sessions.map((session) => [session.id, session]));
    const availability = (session: string) => chatAvailability(byId.get(session), protocol);
    return {
      defaultView,
      liveTranscripts: liveTranscripts(protocol),
      subagentTranscripts: subagentTranscripts(protocol),
      promptAnswers: promptAnswers(protocol),
      availability,
      viewOf: (ref) => resolveTerminalView(ref, availability(ref.session), defaultView),
    };
  }, [sessions, protocol, defaultView]);
}

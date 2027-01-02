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
import { chatAttachments } from './attachments/attachments';
import { chatAgentSettings } from './header/agent-settings';
import { browserTransport } from '../../lib/transport/browser-transport';
import { chatPeerFlags, peerRemote, type ChatPeerFlags } from '../peers/peer-view';

type TerminalRef = Extract<TabRef, { type: 'terminal' }>;

/**
 * The one decision about what each agent session tab shows (chat-mode C7):
 * the tab strip's toggle, the pane body, the warm terminal set and the
 * hotkey all read it, so they can never disagree about a tab.
 */
export interface TerminalViews {
  /** The client setting an absent `view` follows. */
  defaultView: TerminalTabView;
  /** The host sends live transcript hints (fork 57), so chats follow them. */
  liveTranscripts: boolean;
  /** The host pages a subagent's own conversation (fork 59), so calls open it. */
  subagentTranscripts: boolean;
  /** The host answers a known permission prompt from the chat (fork 61, C25). */
  promptAnswers: boolean;
  /** The composer attaches files into `uploads/` (fork 62, local transport only, C27). */
  attachments: boolean;
  /** The chat header reads and changes the model and effort (fork 64, local transport only, C29). */
  agentSettings: boolean;
  /** What the chat shows of peer agents (fork 108 to fork 118, local and SSH only, X22). */
  peers: ChatPeerFlags;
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
      // A remote transport may not name a destination before C33. The daemon-free
      // UI preview installs a transport of its own and answers the upload itself.
      attachments: chatAttachments(
        protocol,
        browserTransport() !== null && import.meta.env.MODE !== 'ui-preview',
      ),
      // Remote leases may not read or change the choice before C33 either.
      agentSettings: chatAgentSettings(
        protocol,
        browserTransport() !== null && import.meta.env.MODE !== 'ui-preview',
      ),
      peers: chatPeerFlags(protocol, peerRemote()),
      availability,
      viewOf: (ref) => resolveTerminalView(ref, availability(ref.session), defaultView),
    };
  }, [sessions, protocol, defaultView]);
}

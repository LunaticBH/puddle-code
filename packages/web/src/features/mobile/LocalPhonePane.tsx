import { LazyHuddlePane } from '../huddle/lazy-huddle';
import { Button } from '../../components/ui/button';
import { fieldSurface } from '../../components/ui/recipes';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Session, TerminalTabView } from '@puddle/shared';
import { wsManager } from '../../lib/transport/ws';
import { useKeepAliveSlot } from '../workspace/keep-alive';
import { TabViewStateContext } from '../editor/tabs/view-state-context';
import { ChatPane } from '../chat/ChatPane';
import type { TerminalViews } from '../chat/use-terminal-views';
import { TerminalViewToggle } from '../workspace/panes/TerminalViewToggle';
import { PaneSessionOverlay } from '../workspace/panes/PaneSessionOverlay';
import { paneResumeControl } from '../workspace/panes/resume-control';
import { Composer } from './Composer';
import { PhoneReview } from './PhoneReview';
import { phoneComposerSendsMessages, phoneShowsReconnecting } from './phone-chat';
import { phoneSessionOption } from './session-labels';
import '../remote/remote.css';

/** The phone chat's reading position is its own, apart from any desktop pane's (C15). */
const PHONE_VIEW_STATE = JSON.stringify(['phone']);

/**
 * The narrow (phone) layout of the local workspace. It adopts the existing
 * terminal DOM, so resizing back to desktop never recreates xterm. An agent
 * session that offers the chat (chat-mode C20) shows its chat or its terminal,
 * switched by the same Chat and Terminal toggle as a desktop tab. While the
 * chat shows, the terminal stays warm in the parking area, attached with its
 * input registered (the workspace's `alsoWarm`), and only the chat's composer
 * is offered. The phone composer and its keys belong to the terminal view.
 */
export function LocalPhonePane({
  sessions,
  selected,
  select,
  terminalViews,
  view = 'terminal',
  onSetView,
}: {
  sessions: Session[];
  selected: string | null;
  select(id: string): void;
  /** The workspace's chat decision (C7). Without it the phone shows terminals only. */
  terminalViews?: TerminalViews;
  /** What the selected session shows (`phone-chat.ts`). */
  view?: TerminalTabView;
  onSetView?: (view: TerminalTabView) => void;
}) {
  const session = sessions.find((entry) => entry.id === selected);
  const huddle = session?.kind === 'huddle' ? session : undefined;
  const [review, setReview] = useState(false);
  const [connected, setConnected] = useState(wsManager.isConnected());
  const navigate = useNavigate();
  const availability =
    selected && terminalViews ? terminalViews.availability(selected) : 'unavailable';
  const chat = !!session && !review && !huddle && availability !== 'unavailable' && view === 'chat';
  const slot = useKeepAliveSlot(
    selected && !review && !huddle && !chat ? `term:${selected}` : null,
  );
  useEffect(() => wsManager.onConnectionChange(setConnected), []);
  return (
    <div className="phone-workspace">
      <nav className="phone-selectors">
        <select
          className={fieldSurface}
          aria-label="Session"
          value={selected ?? ''}
          onChange={(event) => select(event.target.value)}
        >
          <option value="">Choose session</option>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {phoneSessionOption(session)}
            </option>
          ))}
        </select>
        {selected && !review && !huddle && availability !== 'unavailable' && onSetView ? (
          <TerminalViewToggle motionId="phone-view" view={view} onSetView={onSetView} />
        ) : null}
        <Button
          disabled={!!huddle}
          variant="secondary"
          aria-pressed={review}
          onClick={() => setReview(!review)}
        >
          {review ? 'Terminal' : 'Review'}
        </Button>
      </nav>
      {phoneShowsReconnecting({ connected, chat, availability }) && (
        <p role="status">Reconnecting… Your draft will stay here.</p>
      )}
      <div className="phone-view workspace-pane workspace-surface workspace-panel">
        {huddle ? (
          <LazyHuddlePane key={huddle.id} session={huddle} />
        ) : review && selected ? (
          <PhoneReview key={selected} session={selected} />
        ) : chat && session && terminalViews ? (
          <TabViewStateContext.Provider value={PHONE_VIEW_STATE}>
            <ChatPane
              key={session.id}
              session={session}
              readOnly={availability === 'read-only'}
              hints={terminalViews.liveTranscripts ? wsManager : null}
              subagents={terminalViews.subagentTranscripts}
              promptAnswers={terminalViews.promptAnswers}
              attachments={terminalViews.attachments}
              agentSettings={terminalViews.agentSettings}
              peers={terminalViews.peers}
              onShowTerminal={onSetView ? () => onSetView('terminal') : undefined}
              onOpenSession={(target) =>
                void navigate(`/project/${target.projectId}/session/${target.sessionId}`)
              }
            />
          </TabViewStateContext.Provider>
        ) : (
          <div ref={slot} className="size-full" />
        )}
        {/* The terminal's Resume, as in a desktop pane. The chat keeps its composer's. */}
        {session &&
          !review &&
          !huddle &&
          paneResumeControl(session, { chat, readOnly: availability === 'read-only' }) ===
            'overlay' && <PaneSessionOverlay session={session} />}
      </div>
      {selected && !review && !huddle && !chat && (
        <Composer
          key={selected}
          session={selected}
          term="agent"
          connected={connected}
          messages={phoneComposerSendsMessages(session)}
        />
      )}
    </div>
  );
}

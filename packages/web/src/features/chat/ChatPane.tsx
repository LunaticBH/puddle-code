import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@puddle/shared';
import { useViewStateKey } from '../editor/tabs/view-state-context';
import { useChatTranscript } from './queries';
import type { TranscriptHintSource } from './state/live';
import { buildTurns } from './state/turns';
import { liveTail } from './stopped-tools';
import type { ChatSubagentScope } from './SubagentGroup';
import { readChatView } from './view-state';
import { drawnEvents } from './marker-view';
import { CHAT_TERM, useChatComposer } from './composer/use-chat-composer';
import { useOwnEntries } from './composer/use-pending';
import { ChatComposer } from './composer/ChatComposer';
import { useAttachmentDrop } from './attachments/use-attachment-drop';
import { PendingMessages } from './composer/PendingMessages';
import {
  chatActivity,
  launchWaits,
  nextActivityChange,
  reasonExplained,
  type ChatActivityInput,
} from './activity';
import { useActivityClock, useChatLaunch, usePromptWaited } from './use-chat-activity';
import { StatusLine } from './StatusLine';
import { AttentionBanner } from './AttentionBanner';
import { LimitBanner } from './LimitBanner';
import { limitRefusal } from './limit-refusal';
import { useLimitRefusal } from './use-limit-refusal';
import { shownStatus } from '../workspace/sessions/shown-status';
import { PromptCard } from './prompts/PromptCard';
import { ChatHeader } from './header/ChatHeader';
import { promptCalls } from './prompts/prompt-card';
import { useSentPromptId } from './prompts/use-prompt-answer';
import { ChatReader, type ChatReaderHandle } from './ChatReader';
import { PastChatLinksProvider } from '../past-chats/links/provider';
import { EmptyContinuedChat } from '../past-chats/continue/EmptyContinuedChat';
import {
  NO_CHAT_PEERS,
  moveSourceFloor,
  moveSwitchPairs,
  type ChatPeerFlags,
} from '../peers/peer-view';
import { PeerChats } from './PeerChats';
import { latestMoveMarkers, PeerMarkerContext, type PeerMarkerScope } from './PeerMoveMarker';
import { TakeoverLine } from './TakeoverLine';
import './chat.css';

/**
 * The chat view of an agent session tab (chat-mode, SPEC §8). The real
 * terminal keeps running behind it, warm in the keep-alive parking area, and
 * the tab's Chat and Terminal toggle switches between the two.
 *
 * It reads the session's transcript through the chat store (C8) and renders
 * its turns read-only (C9). With `hints` (a fork 57 host) it follows the
 * transcript live over the WebSocket (C11). It sits in the pane's own island
 * on the default background, a centred column with no box of its own
 * (HUMANS.md).
 *
 * The reading surface, with the reader's place (C15), is `ChatReader`. This
 * pane keeps the session's parts around it: the header and footer bands, the
 * composer, the activity rows and the attachment drop.
 */
export function ChatPane({
  session,
  readOnly,
  hints = null,
  subagents = false,
  promptAnswers = false,
  attachments = false,
  agentSettings = false,
  peers = NO_CHAT_PEERS,
  onShowTerminal,
  onOpenSession,
}: {
  session: Session;
  readOnly: boolean;
  hints?: TranscriptHintSource | null;
  /** The host pages a subagent's own conversation (fork 59, C18). */
  subagents?: boolean;
  /** The host answers a known permission prompt from the chat (fork 61, C25). */
  promptAnswers?: boolean;
  /** The composer attaches files into `uploads/` (fork 62, local transport, C27). */
  attachments?: boolean;
  /** The header reads and changes the model and effort (fork 64, local transport, C29). */
  agentSettings?: boolean;
  /** What the chat shows of peer agents (fork 108 to fork 118, local and SSH only, X22). */
  peers?: ChatPeerFlags;
  /** Switches the tab to its terminal, where the pane can (Show in terminal). */
  onShowTerminal?: () => void;
  /** Opens another chat, where a Resume finds the conversation live in it. */
  onOpenSession?: (target: { projectId: string; sessionId: string }) => void;
}) {
  const viewKey = useViewStateKey('chat', session.id);
  // Where this tab last showed the chat, read once when the pane mounts.
  const [saved] = useState(() => readChatView(viewKey));
  const restoring = saved !== null && !saved.atBottom ? saved : null;
  const { snapshot, store, revealId, revealFloor } = useChatTranscript(
    session,
    hints,
    restoring?.cursor ?? null,
    peers.transcript,
  );
  // Messages sent from this window never fold into a continue marker (K5, K6).
  const own = useOwnEntries(session.id, CHAT_TERM, snapshot.entries, snapshot.events);
  // A finished continue draws its own account switch as its line (X54).
  const movePairs = useMemo(() => moveSwitchPairs(snapshot.events), [snapshot.events]);
  const turns = useMemo(
    () => buildTurns(snapshot.entries, drawnEvents(snapshot.events, movePairs), own),
    [snapshot.entries, snapshot.events, movePairs, own],
  );
  // The working line and the permission banner name only calls live now (K15).
  const shownTail = useMemo(
    () => liveTail(snapshot.tail, turns, snapshot.events),
    [snapshot.tail, turns, snapshot.events],
  );
  // Subagent conversations inside their calls pull when this one moves on (C18).
  const subagentScope = useMemo<ChatSubagentScope>(
    () => ({
      sessionId: session.id,
      supported: subagents,
      version: snapshot.newer,
      nested: false,
      onShowTerminal,
    }),
    [session.id, subagents, snapshot.newer, onShowTerminal],
  );
  // What a move marker needs from this chat (X22).
  const latestMoves = useMemo(() => latestMoveMarkers(snapshot.events), [snapshot.events]);
  const sourceFloor = useMemo(
    () => moveSourceFloor(snapshot.events, snapshot.atEnd),
    [snapshot.events, snapshot.atEnd],
  );
  const peerMarkers = useMemo<PeerMarkerScope>(
    () => ({
      sessionId: session.id,
      accountId: session.account_id,
      sourceFloor,
      pairs: movePairs,
      latest: latestMoves,
      cancel: peers.cancel && !readOnly,
      note: peers.note,
      pullNewer: () => void store?.pullNewer(),
    }),
    [
      session.id,
      session.account_id,
      sourceFloor,
      movePairs,
      latestMoves,
      peers.cancel,
      peers.note,
      readOnly,
      store,
    ],
  );
  const readerHandle = useRef<ChatReaderHandle | null>(null);
  // Back to the newest message after a message was sent. Stable, because
  // `onSent` is in the composer's `send` dependencies.
  const goLatest = useCallback(() => readerHandle.current?.goLatest(), []);
  // What Claude is doing (C17, roadmap 3.9). A launch that has not settled
  // in time blocks Send until the guard reads Claude's composer.
  const launch = useChatLaunch(
    session.status,
    snapshot.tail === null ? undefined : snapshot.tail.last_at,
  );
  // The card's answer record: a notice replacing a prompt this window sent an
  // answer for shows the running line (batch 8 re-check).
  const sentPrompt = useSentPromptId(session.id);
  const refusal = useLimitRefusal(session.id);
  const promptWaited = usePromptWaited(session.pending_prompt, session.status, sentPrompt);
  const now = Date.now();
  // An account switch in progress (fork 77) shows the status it was decided at.
  const switching = session.account_switching !== undefined;
  const activityInput: ChatActivityInput = {
    status: shownStatus(session),
    switching,
    readOnly,
    limitReachedAt: session.limit_reached_at ?? null,
    limitRefusal: limitRefusal(refusal, session.limit_reached_at ?? null),
    tail: shownTail,
    nativeSync: session.native_sync,
    // Absent (unknown) and null (none open) both leave the other rows to decide.
    pendingPrompt: session.pending_prompt != null,
    promptWaited,
    launch,
    guard: null,
    now,
  };

  // Sending (C16b). The composer lies over the bottom of the list on a
  // translucent band, so the list keeps room for it below its last line.
  const composer = useChatComposer({
    session,
    readOnly,
    entries: snapshot.entries,
    atEnd: snapshot.atEnd,
    tail: snapshot.tail,
    onSent: goLatest,
    waitingInTerminal: launchWaits(activityInput),
    attachments,
    defaultsOffered: agentSettings && !readOnly,
    switching,
    events: snapshot.events,
    onOpenSession,
  });
  const withGuard = { ...activityInput, guard: composer.guard?.state ?? null };
  const activity = chatActivity(withGuard);
  useActivityClock(nextActivityChange(withGuard));
  const reasonShown = composer.reason === null || !reasonExplained(composer.reason.text, activity);
  // The calls a known prompt can belong to (C25): the shown entries, then the
  // tail's open calls beyond them.
  const calls = useMemo(
    () => promptCalls(snapshot.entries, snapshot.tail?.open_tools),
    [snapshot.entries, snapshot.tail],
  );
  const prompt = activity.attention === 'prompt' ? (session.pending_prompt ?? null) : null;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const hasComposer = composer.gate.composer !== 'hidden';
  // Files dropped anywhere on the pane attach through the composer (C27).
  const drop = useAttachmentDrop(composer.attachments, hasComposer);
  // A chat another chat started has the takeover line above its input (X22).
  const takeover =
    peers.chats && session.peer?.caller_session_id != null && session.status !== 'archived';
  const hasFooter =
    hasComposer ||
    takeover ||
    activity.line !== null ||
    activity.attention !== null ||
    activity.limit !== null;
  useLayoutEffect(() => {
    const root = rootRef.current;
    const band = composerRef.current;
    if (!root) return;
    const set = (height: number) =>
      root.style.setProperty('--chat-composer-height', `${Math.ceil(height)}px`);
    if (!band) {
      set(0);
      return;
    }
    set(band.getBoundingClientRect().height);
    const observer = new ResizeObserver(() => set(band.getBoundingClientRect().height));
    observer.observe(band);
    return () => observer.disconnect();
  }, [hasFooter]);
  // The model and effort band over the top of the list (C29). It renders
  // nothing until the host says the agent has a catalogue, so its height is
  // measured, never assumed.
  const showsSettings = agentSettings && !readOnly;
  // The chats this chat started sit in the same band, read only when opened (X22).
  const showsPeerChats = peers.chats && session.kind === 'agent';
  const showsHeader = showsSettings || showsPeerChats;
  const headerRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const band = headerRef.current;
    if (!root) return;
    const set = (height: number) =>
      root.style.setProperty('--chat-header-height', `${Math.ceil(height)}px`);
    if (!band) {
      set(0);
      return;
    }
    set(band.getBoundingClientRect().height);
    const observer = new ResizeObserver(() => set(band.getBoundingClientRect().height));
    observer.observe(band);
    return () => observer.disconnect();
  }, [showsHeader]);

  return (
    <div
      ref={rootRef}
      // Human input here, in the list or the composer, counts as watching this
      // session (notification focus).
      data-notification-session={session.id}
      className="absolute inset-0"
      {...drop.props}
    >
      <PastChatLinksProvider home={`/project/${session.project_id}/session/${session.id}`}>
        <PeerMarkerContext.Provider value={peerMarkers}>
          <ChatReader
            store={store}
            snapshot={snapshot}
            viewKey={viewKey}
            restoring={restoring}
            turns={turns}
            subagentScope={subagentScope}
            onShowTerminal={onShowTerminal}
            paneId={session.id}
            readOnly={readOnly}
            after={
              <>
                <EmptyContinuedChat session={session} snapshot={snapshot} readOnly={readOnly} />
                <PendingMessages composer={composer} />
              </>
            }
            paneRef={rootRef}
            handle={readerHandle}
            ownReveal={revealId}
            revealFloor={revealFloor}
          />
        </PeerMarkerContext.Provider>
      </PastChatLinksProvider>
      {showsHeader ? (
        <div
          ref={headerRef}
          data-chat-header-band={session.id}
          className="chat-ground-band absolute inset-x-0 top-0"
        >
          <div className="mx-auto w-full max-w-[46rem] px-6">
            {showsSettings ? (
              <ChatHeader
                session={session}
                entries={snapshot.entries}
                tailLastAt={snapshot.tail?.last_at ?? null}
                input={{
                  guard: composer.guard?.state ?? null,
                  pendingMessages: composer.pending.pending.length,
                  read: composer.readGuard,
                }}
              />
            ) : null}
            {showsPeerChats ? <PeerChats sessionId={session.id} readOnly={readOnly} /> : null}
          </div>
        </div>
      ) : null}
      {hasFooter ? (
        // The band over the bottom of the list: the limit and attention
        // banners, the working line, then the composer (C16b, C17).
        <div
          ref={composerRef}
          data-chat-footer={session.id}
          className="chat-ground-band absolute inset-x-0 bottom-0"
        >
          <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-1.5 px-6 pb-4 pt-2">
            {takeover ? (
              <TakeoverLine
                session={session}
                handBack={peers.handBack}
                readOnly={readOnly}
                typing={hasComposer && !readOnly}
              />
            ) : null}
            {activity.limit !== null ? (
              <LimitBanner session={session} limit={activity.limit} now={now} />
            ) : null}
            {prompt !== null ? (
              <PromptCard
                session={session.id}
                prompt={prompt}
                calls={calls}
                answers={promptAnswers}
                onShowTerminal={onShowTerminal}
              />
            ) : activity.attention !== null ? (
              <AttentionBanner attention={activity.attention} onShowTerminal={onShowTerminal} />
            ) : null}
            {activity.line !== null ? (
              <StatusLine line={activity.line} approximate={activity.approximate} now={now} />
            ) : null}
            {hasComposer ? (
              <ChatComposer
                composer={composer}
                onShowTerminal={onShowTerminal}
                reasonShown={reasonShown}
                dragging={drop.dragging}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

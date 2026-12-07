import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@puddle/shared';
import { useChatTranscript } from './queries';
import type { TranscriptHintSource } from './state/live';
import { chatAnnouncement, type ChatAnnounceState } from './announce';
import { buildTurns } from './state/turns';
import { MessageList } from './MessageList';
import { CHAT_PANE_TEXT, chatPaneNotice, showsNewer } from './presentation';
import { conflictCopiesNote } from './marker-view';
import { ConflictCopiesNote } from './Markers';
import { ConversationNotes } from './ConversationNotes';
import './chat.css';

/** How close to the bottom still counts as reading the newest messages. */
const BOTTOM_SLACK_PX = 4;

/**
 * The chat view of an agent session tab (chat-mode, SPEC §8). The real
 * terminal keeps running behind it, warm in the keep-alive parking area, and
 * the tab's Chat and Terminal toggle switches between the two.
 *
 * It reads the session's transcript through the chat store (C8) and renders
 * its turns read-only (C9). With `hints` (a 28.47 host) it follows the
 * transcript live over the WebSocket (C11). It sits in the pane's own island
 * on the default background, a centred column with no box of its own
 * (HUMANS.md).
 */
export function ChatPane({
  session,
  readOnly,
  hints = null,
  onShowTerminal,
}: {
  session: Session;
  readOnly: boolean;
  hints?: TranscriptHintSource | null;
  /** Switches the tab to its terminal, where the pane can (Show in terminal). */
  onShowTerminal?: () => void;
}) {
  const { snapshot, store } = useChatTranscript(session, hints);
  // One polite announcement per completed reply and per usage limit (3.7).
  const announced = useRef<ChatAnnounceState | null>(null);
  // The count gives a repeated text a new node, so it is read again.
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 });
  useEffect(() => {
    const next = chatAnnouncement(announced.current, snapshot);
    announced.current = next.state;
    const text = next.text;
    if (text !== null) setAnnouncement((current) => ({ text, count: current.count + 1 }));
  }, [snapshot]);
  const turns = useMemo(
    () => buildTurns(snapshot.entries, snapshot.events),
    [snapshot.entries, snapshot.events],
  );
  const notice = chatPaneNotice(snapshot);
  const copiesNote = conflictCopiesNote(snapshot.conflictCopies, snapshot.conflictCopiesTruncated);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const storeRef = useRef(store);
  storeRef.current = store;

  // The pane opens at the newest message and stays there while content grows
  // (Mermaid diagrams, KaTeX fonts, newer pages) until the owner scrolls away.
  // Back at the bottom it follows again. Keeping the reading position across
  // pages and reloads is C15's.
  const following = useRef(true);
  const opened = useRef(false);
  // Each change of the shown turns while following: a newer page can trim as
  // much at the top as it adds at the bottom, which no resize reports.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || turns.length === 0) return;
    if (!opened.current) opened.current = true;
    else if (!following.current) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [turns]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const atBottom = () =>
      scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - BOTTOM_SLACK_PX;
    const onScroll = () => {
      following.current = atBottom();
      // At the end of the conversation the reader is at the newest side, so
      // later replies trim the oldest entries, never the newest.
      const held = storeRef.current;
      if (following.current && held?.getSnapshot().atEnd) held.setReading('newest');
    };
    const observer = new ResizeObserver(() => {
      if (following.current && opened.current) scroller.scrollTop = scroller.scrollHeight;
    });
    scroller.addEventListener('scroll', onScroll, { passive: true });
    observer.observe(content);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, []);

  return (
    <div
      ref={scrollerRef}
      // Focus target when the toggle switches here; not in the tab order.
      tabIndex={-1}
      data-chat-pane={session.id}
      data-chat-read-only={readOnly || undefined}
      data-chat-status={snapshot.status}
      // Human input here counts as watching this session (notification focus).
      data-notification-session={session.id}
      className="absolute inset-0 overflow-y-auto outline-none"
    >
      <div role="status" aria-live="polite" data-chat-announcement className="sr-only">
        {announcement.text ? <span key={announcement.count}>{announcement.text}</span> : null}
      </div>
      <div ref={contentRef} className="mx-auto flex min-h-full w-full max-w-[46rem] flex-col px-6">
        <div
          role="log"
          aria-live="off"
          aria-label="Conversation"
          className={
            notice === null
              ? 'flex flex-1 flex-col gap-6 py-8 text-[0.9375rem]'
              : 'flex flex-1 items-center justify-center py-10'
          }
        >
          {notice !== null ? (
            <p data-chat-notice className="max-w-sm text-center text-sm text-fg-muted">
              {notice}
            </p>
          ) : (
            <>
              {copiesNote !== null ? <ConflictCopiesNote text={copiesNote} /> : null}
              {snapshot.older !== null ? (
                <button
                  type="button"
                  data-chat-earlier
                  disabled={snapshot.loadingOlder}
                  onClick={() => {
                    // Earlier pages go above: stay where the reader is.
                    following.current = false;
                    void store?.loadOlder();
                  }}
                  className="chat-secondary cursor-pointer self-center rounded-md px-2 py-1 text-xs disabled:cursor-default"
                >
                  {snapshot.loadingOlder ? CHAT_PANE_TEXT.loadingEarlier : CHAT_PANE_TEXT.earlier}
                </button>
              ) : null}
              <ConversationNotes
                newerVersions={snapshot.newerVersions}
                checkedVersion={snapshot.checkedVersion}
                hidden={snapshot.hidden}
                hiddenTypes={snapshot.hiddenTypes}
              />
              <MessageList turns={turns} onShowTerminal={onShowTerminal} />
              {showsNewer(snapshot) ? (
                <button
                  type="button"
                  data-chat-newer
                  onClick={() => {
                    // Newer pages go below: read on from here, not from the end.
                    following.current = false;
                    void store?.showNewer();
                  }}
                  className="chat-secondary cursor-pointer self-center rounded-md px-2 py-1 text-xs"
                >
                  {CHAT_PANE_TEXT.newer}
                </button>
              ) : null}
              {snapshot.error !== null ? (
                <p data-chat-error className="text-center text-xs text-fg-muted">
                  {snapshot.error}
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

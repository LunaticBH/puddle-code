import { useLayoutEffect, useMemo, useRef } from 'react';
import type { Session } from '@puddle/shared';
import { useChatTranscript } from './queries';
import { buildTurns } from './state/turns';
import { MessageList } from './MessageList';
import { CHAT_PANE_TEXT, chatPaneNotice } from './presentation';
import './chat.css';

/**
 * The chat view of an agent session tab (chat-mode, SPEC §8). The real
 * terminal keeps running behind it, warm in the keep-alive parking area, and
 * the tab's Chat and Terminal toggle switches between the two.
 *
 * It reads the session's transcript through the chat store (C8) and renders
 * its turns read-only (C9). It sits in the pane's own island on the default
 * background, a centred column with no box of its own (HUMANS.md).
 */
export function ChatPane({ session, readOnly }: { session: Session; readOnly: boolean }) {
  const { snapshot, store } = useChatTranscript(session);
  const turns = useMemo(
    () => buildTurns(snapshot.entries, snapshot.events),
    [snapshot.entries, snapshot.events],
  );
  const notice = chatPaneNotice(snapshot);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  // Open at the newest message, once, when the first messages arrive. Keeping
  // the reading position across later pages and reloads is C15's.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (opened.current || !scroller || turns.length === 0) return;
    opened.current = true;
    scroller.scrollTop = scroller.scrollHeight;
  }, [turns.length]);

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
      <div className="mx-auto flex min-h-full w-full max-w-[46rem] flex-col px-6">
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
              {snapshot.older !== null ? (
                <button
                  type="button"
                  data-chat-earlier
                  disabled={snapshot.loadingOlder}
                  onClick={() => void store?.loadOlder()}
                  className="chat-secondary cursor-pointer self-center rounded-md px-2 py-1 text-xs disabled:cursor-default"
                >
                  {snapshot.loadingOlder ? CHAT_PANE_TEXT.loadingEarlier : CHAT_PANE_TEXT.earlier}
                </button>
              ) : null}
              <MessageList turns={turns} />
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

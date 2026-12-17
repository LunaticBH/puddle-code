import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { ArrowDown } from 'lucide-react';
import { reducedMotion } from '../../lib/appearance/motion';
import type { ChatStore, ChatStoreSnapshot } from './state/chat-store';
import type { ChatTurn } from './state/turns';
import { chatAnnouncement, type ChatAnnounceState } from './announce';
import { MessageList } from './MessageList';
import { ChatSubagentContext, type ChatSubagentScope } from './SubagentGroup';
import { CHAT_PANE_TEXT, chatPaneNotice, enteringItems, showsNewer } from './presentation';
import { conflictCopiesNote } from './marker-view';
import { ConflictCopiesNote } from './Markers';
import { ConversationNotes } from './ConversationNotes';
import { isAtBottom, type ChatAnchor, type InnerAnchor } from './scroll-anchor';
import { itemCursors, type ChatViewPosition } from './view-state';
import { createReadingPlace, ownItem } from './reading-place';

/** How long scrolling must pause before the reading position is saved. */
const SAVE_DELAY_MS = 300;
/** The fade of an arriving item (roadmap 3.7). */
const FADE_MS = 120;

/** What the reading surface offers its parent. */
export interface ChatReaderHandle {
  /** Back to the newest message: "Latest", and after a message was sent. */
  goLatest: () => void;
}

/**
 * The chat's reading surface (chat-mode C15, memory and history M10a): the
 * scroller, the reader's place, Earlier and Show newer, Latest and the polite
 * announcements. It reads one store's snapshot and turns, and knows nothing of
 * the session around it, so a read-only view can show it too.
 *
 * The reader's place: the pane follows the newest message while the reader is
 * at the bottom. Away from it, it keeps the item at the reading line where it
 * is across older pages, trimmed edges and content that grows
 * (`scroll-anchor.ts`), and offers "Latest". It saves that place in the tab's
 * view state and reopens there through the pages around it (`view-state.ts`).
 */
export function ChatReader({
  store,
  snapshot,
  viewKey,
  restoring,
  turns,
  subagentScope,
  onShowTerminal,
  paneId,
  readOnly,
  after,
  handle,
}: {
  store: ChatStore | null;
  snapshot: ChatStoreSnapshot;
  /** The tab's view state key the reading position is saved under. */
  viewKey: string;
  /** The saved place to open at, read once by the parent. */
  restoring: Extract<ChatViewPosition, { atBottom: false }> | null;
  turns: readonly ChatTurn[];
  subagentScope: ChatSubagentScope | null;
  onShowTerminal?: () => void;
  /** The scroller's `data-chat-pane`. */
  paneId: string;
  /** The scroller's `data-chat-read-only`. */
  readOnly: boolean;
  /** Rendered after the log in the content column. */
  after?: ReactNode;
  /** The pane's root element. */
  paneRef: RefObject<HTMLElement | null>;
  handle?: Ref<ChatReaderHandle>;
}) {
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
  const cursors = useMemo(() => itemCursors(turns), [turns]);
  const notice = chatPaneNotice(snapshot);
  const copiesNote = conflictCopiesNote(snapshot.conflictCopies, snapshot.conflictCopiesTruncated);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const storeRef = useRef(store);
  storeRef.current = store;
  const cursorsRef = useRef(cursors);
  cursorsRef.current = cursors;

  // Following the newest message: at the bottom of a window that reaches the
  // end. Back at the bottom it follows again.
  const following = useRef(true);
  const opened = useRef(false);
  // The items at the reading line when the pane last settled.
  const anchors = useRef<ChatAnchor[]>([]);
  // The reader's place inside an open subagent at the reading line (C18 review).
  const inner = useRef<InnerAnchor | null>(null);
  const [scrolledAway, setScrolledAway] = useState(false);
  const shownItems = useRef<{ generation: number; items: string[] } | null>(null);

  const place = useMemo(
    () =>
      createReadingPlace(
        { scrollerRef, contentRef, storeRef, cursorsRef, following, opened, anchors, inner },
        viewKey,
      ),
    [viewKey],
  );

  // Each change of the shown turns. Opening goes to the saved place or the
  // newest message. Later, following stays at the bottom (a newer page can
  // trim as much at the top as it adds at the bottom, which no resize
  // reports), and otherwise the reading line keeps its item.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || turns.length === 0) return;
    if (!opened.current) {
      opened.current = true;
      const restored =
        restoring !== null && place.restore(restoring.item, restoring.cursor, restoring.offset);
      following.current = !restored;
      if (!restored) place.bottom();
      setScrolledAway(restored);
      place.measure();
    } else if (following.current) place.bottom();
    else place.keep();

    // Items that arrived after the last one shown fade in, unless motion is reduced.
    const items = turns.flatMap((turn) => turn.items.map((item) => item.id));
    const entering = enteringItems(shownItems.current, snapshot.generation, items);
    shownItems.current = { generation: snapshot.generation, items };
    if (entering.length === 0 || reducedMotion()) return;
    for (const id of entering)
      scroller
        .querySelector(ownItem(id))
        ?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' });
    // Narrowed to the turns: the generation and the saved place come from the
    // same render, and the place is read only on the first turns.
  }, [turns, place]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      if (scroller.clientHeight === 0) return;
      // A scroll the pane made itself (following, keeping anchors, or the
      // browser clamping it as content shrank under it) changes nothing: by
      // the time its event arrives the content may have grown again, and it
      // would read as the reader leaving the bottom.
      if (!place.ownScroll()) {
        following.current = isAtBottom(scroller);
        setScrolledAway(!following.current);
        // The reader moved: anchor on what is at the reading line now.
        place.measure();
      }
      // At the end of the conversation the reader is at the newest side, so
      // later replies trim the oldest entries, never the newest.
      const held = storeRef.current;
      if (following.current && held?.getSnapshot().atEnd) held.setReading('newest');
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        place.save();
      }, SAVE_DELAY_MS);
    };
    // Content that grows or shrinks without a new turn: diagrams, fonts, the
    // Markdown chunk, turns rendered for the first time, opened details.
    const observer = new ResizeObserver(() => {
      if (!opened.current) return;
      if (following.current) place.bottom();
      else place.keep();
    });
    scroller.addEventListener('scroll', onScroll, { passive: true });
    observer.observe(content);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      observer.disconnect();
      if (saveTimer !== null) clearTimeout(saveTimer);
      // The last measured place, so a switch to the terminal and back, or a
      // reload, reopens here.
      place.save();
    };
  }, [place]);

  const showsLatest = notice === null && turns.length > 0 && (scrolledAway || !snapshot.atEnd);

  // Back to the newest message: "Latest", and after a message was sent.
  const goLatest = useCallback(() => {
    following.current = true;
    setScrolledAway(false);
    if (storeRef.current?.getSnapshot().atEnd ?? true) place.bottom();
    else void storeRef.current?.loadNewest();
  }, [place]);
  useImperativeHandle(handle, () => ({ goLatest }), [goLatest]);

  return (
    <div
      ref={scrollerRef}
      // Focus target when the toggle switches here; not in the tab order.
      tabIndex={-1}
      data-chat-pane={paneId}
      data-chat-read-only={readOnly || undefined}
      data-chat-status={snapshot.status}
      className="chat-scroller absolute inset-0 overflow-y-auto scroll-pb-[var(--chat-composer-height,0px)] outline-none"
    >
      <div role="status" aria-live="polite" data-chat-announcement className="sr-only">
        {announcement.text ? <span key={announcement.count}>{announcement.text}</span> : null}
      </div>
      <div
        ref={contentRef}
        className="mx-auto flex min-h-full w-full max-w-[46rem] flex-col px-6 pb-[var(--chat-composer-height,0px)] pt-[var(--chat-header-height,0px)]"
      >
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
              <ChatSubagentContext.Provider value={subagentScope}>
                <MessageList turns={turns} onShowTerminal={onShowTerminal} />
              </ChatSubagentContext.Provider>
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
        {after}
        {/* Pinned to the bottom of the view, above the composer, while the
            reader is away from the newest message. It takes no height, so it
            never moves the list. */}
        {showsLatest ? (
          <div className="pointer-events-none sticky bottom-[calc(var(--chat-composer-height,0px)+1rem)] flex h-0 items-start justify-center">
            <button
              type="button"
              data-chat-latest
              aria-label={CHAT_PANE_TEXT.latestLabel}
              title={CHAT_PANE_TEXT.latestLabel}
              onClick={() => {
                scrollerRef.current?.focus({ preventScroll: true });
                goLatest();
              }}
              // A small island over the list: translucent backing so it stays
              // legible, a fill change on hover and no border change.
              className="island-outline pointer-events-auto inline-flex -translate-y-full cursor-pointer items-center gap-1.5 rounded-full bg-elevated/85 px-3 py-1.5 text-xs text-fg-muted backdrop-blur-sm transition-colors hover:bg-elevated hover:text-fg pointer-coarse:min-h-9 pointer-coarse:px-4"
            >
              <ArrowDown aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
              {CHAT_PANE_TEXT.latest}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

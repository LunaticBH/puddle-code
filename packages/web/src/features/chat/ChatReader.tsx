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
import { textAction } from '../../components/ui/recipes';
import { cn } from '../../lib/utils';
import type { ChatRevealState, ChatStore, ChatStoreSnapshot } from './state/chat-store';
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
import { RevealHold, revealIsOwn } from './reveal/hold';
import { revealedItem, shownPlan } from './reveal/item';
import { markRevealed } from './reveal/mark';
import { CHAT_REVEAL_LINES, type ChatRevealLineKey } from './reveal/messages';
import { whenExposed } from './reveal/when-exposed';
import { ChatTerminalContext } from './terminal-context';

/** How long scrolling must pause before the reading position is saved. */
const SAVE_DELAY_MS = 300;
/** The fade of an arriving item (roadmap 3.7). */
const FADE_MS = 120;
/** Where a revealed message's top goes, as a share of the pane's height (M10a). */
const REVEAL_TOP_FRACTION = 0.25;
/** The owner's own input, which lets the next scroll release the save hold. */
const HOLD_INPUTS = ['wheel', 'pointerdown', 'keydown', 'touchstart'] as const;

/** The words of a reading surface that is not a session's chat (memory and history M10b). */
export interface ChatReaderWording {
  /** Shown in `data-chat-notice` in place of `chatPaneNotice`, or null for the messages. */
  notice: string | null;
  /** Shown in `data-chat-error` in place of the store's own wording. */
  error: string | null;
  /** Offers "Try again" after whichever line shows. */
  retry?: () => void;
  /** The reveal's lines in place of `CHAT_REVEAL_LINES`, which say "This chat". */
  reveal?: Record<ChatRevealLineKey, string>;
}

/** The text of the Try again action a view's wording offers. */
export const CHAT_READER_RETRY = 'Try again';

/**
 * A reveal's words, the band's lines and the announcement: the one lookup, so
 * a view that words them otherwise changes one place.
 */
const revealLine = (key: ChatRevealLineKey | 'shown', words?: Record<ChatRevealLineKey, string>) =>
  key === 'shown' || words === undefined ? CHAT_REVEAL_LINES[key] : words[key];

/** What the reading surface offers its parent. */
export interface ChatReaderHandle {
  /** Back to the newest message: "Latest", and after a message was sent. */
  goLatest: () => void;
  /**
   * The id of the first own item reaching below the scroller's top, or null
   * when nothing is measured. Read on demand (Copy link, M10c).
   */
  readingItem: () => string | null;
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
 *
 * A reveal (memory and history M10a) opens the window around one entry and
 * puts its item a quarter of the way down, highlighted. The owner's saved
 * place is kept: the pane saves it before the window changes, then holds every
 * save until the owner scrolls or asks for Latest. A reveal that fails keeps
 * the window and says so in the Latest band.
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
  paneRef,
  handle,
  ownReveal,
  revealFloor,
  wording,
  terminalNotes = true,
}: {
  store: ChatStore | null;
  snapshot: ChatStoreSnapshot;
  /** The tab's view state key the reading position is saved under. Null reads and saves none. */
  viewKey: string | null;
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
  /** The reveal this pane's own transcript hook started, else null. */
  ownReveal: number | null;
  /** The id of the reveal the store held when this pane took it. None: only `ownReveal` is own. */
  revealFloor?: number;
  /**
   * A view's own words for its notice, error, Try again and reveal lines. With
   * it the reader announces no reply and no limit: what it shows is past.
   */
  wording?: ChatReaderWording;
  /** False: item notes name no terminal, for a view that has none. */
  terminalNotes?: boolean;
}) {
  // One polite announcement per completed reply and per usage limit (3.7).
  const announced = useRef<ChatAnnounceState | null>(null);
  // The count gives a repeated text a new node, so it is read again.
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 });
  const quiet = wording !== undefined;
  useEffect(() => {
    if (quiet) return;
    const next = chatAnnouncement(announced.current, snapshot);
    announced.current = next.state;
    const text = next.text;
    if (text !== null) setAnnouncement((current) => ({ text, count: current.count + 1 }));
  }, [snapshot, quiet]);
  const cursors = useMemo(() => itemCursors(turns), [turns]);
  const notice = wording === undefined ? chatPaneNotice(snapshot) : wording.notice;
  const error = wording === undefined ? snapshot.error : wording.error;
  const retry = wording?.retry;
  const revealWords = wording?.reveal;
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
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reveals (M10a). `seen` holds the ids this pane has classified, own or
  // not, `handled` those whose outcome it has acted on.
  const seen = useRef(new Set<number>());
  const handled = useRef(new Set<number>());
  const [line, setLine] = useState<ChatRevealLineKey | null>(null);
  const clearMark = useRef<(() => void) | null>(null);
  // The announcement region, and a reveal's line still waiting for it to be heard (M11c).
  const announcementRef = useRef<HTMLDivElement | null>(null);
  const cancelLine = useRef<(() => void) | null>(null);
  const hold = useMemo(() => new RevealHold(), []);
  const holdInput = useRef<AbortController | null>(null);
  const ownRevealRef = useRef(ownReveal);
  ownRevealRef.current = ownReveal;
  const revealFloorRef = useRef(revealFloor);
  revealFloorRef.current = revealFloor;

  const place = useMemo(
    () =>
      createReadingPlace(
        { scrollerRef, contentRef, storeRef, cursorsRef, following, opened, anchors, inner },
        viewKey,
      ),
    [viewKey],
  );

  // The owner's input listeners live exactly as long as the save hold.
  const syncHold = useCallback(() => {
    if (!hold.active) {
      holdInput.current?.abort();
      holdInput.current = null;
      return;
    }
    if (holdInput.current !== null) return;
    // The pane's root is attached after this reader's first layout effects.
    const target = paneRef.current ?? scrollerRef.current;
    if (!target) return;
    const controller = new AbortController();
    const input = () => hold.input();
    for (const type of HOLD_INPUTS)
      target.addEventListener(type, input, { signal: controller.signal, passive: true });
    holdInput.current = controller;
  }, [hold, paneRef]);

  // The store's reveals, heard as the store emits them, while the DOM still
  // shows the window before the change: the owner's place is saved then. A
  // reveal already in the store at install is this pane's own when it is
  // pending, its own hook started it, or it started after the pane took the
  // store. Any other counts as handled. Declared before the turns effect.
  useLayoutEffect(() => {
    if (store === null) return;
    let last = store.getSnapshot();
    let pending: number | null = null;
    const first = last.reveal;
    if (first !== null && !seen.current.has(first.id)) {
      seen.current.add(first.id);
      if (revealIsOwn(first, ownRevealRef.current, revealFloorRef.current)) {
        // The owner's place is already saved, from this pane's last unmount.
        hold.mount(first);
        syncHold();
        if (first.outcome === 'pending') pending = first.id;
      } else handled.current.add(first.id);
    }
    const settle = (reveal: ChatRevealState, before: ChatStoreSnapshot) => {
      pending = null;
      if (reveal.outcome !== 'shown') {
        hold.settled(reveal);
        syncHold();
        return;
      }
      // The window is about to change: save the place shown now, once more.
      if (saveTimer.current !== null) clearTimeout(saveTimer.current);
      saveTimer.current = null;
      if (hold.maySave()) place.save(before.atEnd);
      hold.shown();
      syncHold();
    };
    return store.subscribe(() => {
      const before = last;
      last = store.getSnapshot();
      const reveal = last.reveal;
      if (reveal === null) return;
      if (!seen.current.has(reveal.id)) {
        seen.current.add(reveal.id);
        // The next reveal takes the place of the last one's line and highlight.
        setLine(null);
        clearMark.current?.();
        clearMark.current = null;
        cancelLine.current?.();
        cancelLine.current = null;
        if (reveal.outcome === 'pending') {
          pending = reveal.id;
          if (hold.maySave()) place.save();
          hold.pending();
          return;
        }
        settle(reveal, before);
        return;
      }
      if (pending === reveal.id && reveal.outcome !== 'pending') settle(reveal, before);
    });
  }, [store, place, hold, syncHold]);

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

  // A settled reveal's outcome, once per pane, after the turns effect has
  // laid out the window it came with.
  const reveal = snapshot.reveal;
  useLayoutEffect(() => {
    if (reveal === null || reveal.outcome === 'pending') return;
    if (!seen.current.has(reveal.id) || handled.current.has(reveal.id)) return;
    handled.current.add(reveal.id);
    clearMark.current?.();
    clearMark.current = null;
    if (reveal.outcome === 'cancelled') {
      setLine(null);
      return;
    }
    if (reveal.outcome !== 'shown') {
      setLine(reveal.outcome);
      return;
    }
    const scroller = scrollerRef.current;
    const item = reveal.entry === null ? null : revealedItem(turns, reveal.entry);
    const offset = scroller === null ? 0 : Math.round(scroller.clientHeight * REVEAL_TOP_FRACTION);
    const placed =
      shownPlan(item).scroll &&
      item !== null &&
      place.restore(item.id, cursorsRef.current.get(item.id) ?? '', offset);
    // An item the pane could not put on screen is planned as no item: the
    // failed line, no highlight, no announcement and no focus move.
    const plan = shownPlan(item, placed);
    following.current = plan.following;
    setScrolledAway(plan.scrolledAway);
    place.measure();
    // The revealed item anchors first, so content that settles above it (a
    // diagram, the Markdown chunk) keeps it where it was put, not the item at
    // the top of the pane.
    if (placed && item !== null) {
      anchors.current = [
        { id: item.id, top: offset },
        ...anchors.current.filter((anchor) => anchor.id !== item.id),
      ];
      inner.current = null;
    }
    setLine(plan.line);
    if (item === null || scroller === null) return;
    const element = scroller.querySelector(ownItem(item.id));
    if (plan.highlight && element !== null)
      clearMark.current = markRevealed(element, paneRef.current ?? scroller, {
        reduced: reducedMotion(),
      });
    if (!plan.announce) return;
    // Only the live line waits until nothing hides the page, as while a palette that
    // opened the hit still closes. The scroll and the highlight above never wait.
    const region = announcementRef.current;
    const say = () => {
      cancelLine.current = null;
      setAnnouncement((current) => ({ text: revealLine('shown'), count: current.count + 1 }));
    };
    cancelLine.current?.();
    if (region === null) say();
    else cancelLine.current = whenExposed(region, say);
    // Focus follows only from inside the scroller, or from a link that went.
    const focused = document.activeElement;
    if (focused === null || focused === document.body || scroller.contains(focused))
      scroller.focus({ preventScroll: true });
  }, [reveal, turns, place, paneRef]);

  // A line goes on the owner's next key or click in the pane (or scroll, below).
  useEffect(() => {
    if (line === null) return;
    const target = paneRef.current ?? scrollerRef.current;
    if (!target) return;
    const controller = new AbortController();
    const drop = () => setLine(null);
    for (const type of ['keydown', 'pointerdown'])
      target.addEventListener(type, drop, { signal: controller.signal, passive: true });
    return () => controller.abort();
  }, [line, paneRef]);

  // The highlight and the hold's listeners go with the pane.
  useEffect(
    () => () => {
      clearMark.current?.();
      clearMark.current = null;
      cancelLine.current?.();
      cancelLine.current = null;
      holdInput.current?.abort();
      holdInput.current = null;
    },
    [],
  );

  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const onScroll = () => {
      if (scroller.clientHeight === 0) return;
      // A scroll the pane made itself (following, keeping anchors, or the
      // browser clamping it as content shrank under it) changes nothing: by
      // the time its event arrives the content may have grown again, and it
      // would read as the reader leaving the bottom. Read once per event:
      // the save hold and a reveal's line hear the same answer.
      const own = place.ownScroll();
      if (hold.scroll(own)) syncHold();
      if (!own) {
        setLine(null);
        following.current = isAtBottom(scroller);
        setScrolledAway(!following.current);
        // The reader moved: anchor on what is at the reading line now.
        place.measure();
      }
      // At the end of the conversation the reader is at the newest side, so
      // later replies trim the oldest entries, never the newest.
      const held = storeRef.current;
      if (following.current && held?.getSnapshot().atEnd) held.setReading('newest');
      if (saveTimer.current !== null) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        if (hold.maySave()) place.save();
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
      if (saveTimer.current !== null) clearTimeout(saveTimer.current);
      saveTimer.current = null;
      // The last measured place, so a switch to the terminal and back, or a
      // reload, reopens here. Never a revealed place the owner has not moved from.
      if (hold.maySave()) place.save();
    };
  }, [place, hold, syncHold]);

  const showsLatest = notice === null && turns.length > 0 && (scrolledAway || !snapshot.atEnd);

  // Back to the newest message: "Latest", and after a message was sent.
  // A pending reveal is cancelled: the owner asked for the newest message.
  const goLatest = useCallback(() => {
    hold.latest();
    syncHold();
    following.current = true;
    setScrolledAway(false);
    const held = storeRef.current?.getSnapshot();
    if (held?.reveal?.outcome !== 'pending' && (held?.atEnd ?? true)) place.bottom();
    else void storeRef.current?.loadNewest();
  }, [place, hold, syncHold]);
  useImperativeHandle(handle, () => ({ goLatest, readingItem: () => place.readingItem() }), [
    goLatest,
    place,
  ]);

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
      <div
        ref={announcementRef}
        role="status"
        aria-live="polite"
        data-chat-announcement
        className="sr-only"
      >
        {announcement.text ? <span key={announcement.count}>{announcement.text}</span> : null}
      </div>
      <ChatTerminalContext.Provider value={terminalNotes}>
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
                : retry
                  ? 'flex flex-1 flex-col items-center justify-center gap-2 py-10'
                  : 'flex flex-1 items-center justify-center py-10'
            }
          >
            {notice !== null ? (
              <>
                <p data-chat-notice className="max-w-sm text-center text-sm text-fg-muted">
                  {notice}
                </p>
                {retry ? <RetryAction onRetry={retry} /> : null}
              </>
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
                {error !== null ? (
                  <p data-chat-error className="text-center text-xs text-fg-muted">
                    {error}
                  </p>
                ) : null}
                {error !== null && retry ? <RetryAction onRetry={retry} /> : null}
              </>
            )}
          </div>
          {after}
          {/* Pinned to the bottom of the view, above the composer, while the
            reader is away from the newest message or a reveal has a line. It
            takes no height, so it never moves the list. */}
          {showsLatest || line !== null ? (
            <div className="pointer-events-none sticky bottom-[calc(var(--chat-composer-height,0px)+1rem)] flex h-0 flex-col items-center">
              <div className="flex -translate-y-full flex-col items-center gap-2">
                {line !== null ? (
                  <p
                    role="status"
                    data-chat-reveal-line={line}
                    className="pointer-events-auto max-w-sm rounded-xl bg-elevated/85 px-3 py-1.5 text-center text-xs text-fg-muted backdrop-blur-sm"
                  >
                    {revealLine(line, revealWords)}
                  </p>
                ) : null}
                {showsLatest ? (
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
                    className="island-outline pointer-events-auto inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-elevated/85 px-3 py-1.5 text-xs text-fg-muted backdrop-blur-sm transition-colors hover:bg-elevated hover:text-fg pointer-coarse:min-h-9 pointer-coarse:px-4"
                  >
                    <ArrowDown aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                    {CHAT_PANE_TEXT.latest}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </ChatTerminalContext.Provider>
    </div>
  );
}

/** "Try again", after the line a view's wording shows (memory and history M10b). */
function RetryAction({ onRetry }: { onRetry: () => void }) {
  return (
    <button
      type="button"
      data-chat-retry
      onClick={onRetry}
      className={cn(textAction, 'self-center')}
    >
      {CHAT_READER_RETRY}
    </button>
  );
}

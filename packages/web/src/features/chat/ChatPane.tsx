import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@puddle/shared';
import { ArrowDown } from 'lucide-react';
import { useViewStateKey } from '../editor/tabs/view-state-context';
import { reducedMotion } from '../../lib/appearance/motion';
import { useChatTranscript } from './queries';
import type { TranscriptHintSource } from './state/live';
import { chatAnnouncement, type ChatAnnounceState } from './announce';
import { buildTurns } from './state/turns';
import { liveTail } from './stopped-tools';
import { MessageList } from './MessageList';
import { ChatSubagentContext, type ChatSubagentScope } from './SubagentGroup';
import { CHAT_PANE_TEXT, chatPaneNotice, enteringItems, showsNewer } from './presentation';
import { conflictCopiesNote } from './marker-view';
import { ConflictCopiesNote } from './Markers';
import { ConversationNotes } from './ConversationNotes';
import {
  ANCHOR_LIMIT,
  anchorShift,
  firstReaching,
  innerShift,
  isAtBottom,
  pickAnchors,
  pickInnerAnchor,
  type AnchorBox,
  type ChatAnchor,
  type InnerAnchor,
} from './scroll-anchor';
import { chatPositionOf, itemCursors, readChatView, saveChatView } from './view-state';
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
import './chat.css';

/**
 * The session's own items. A subagent's items inside a call (C18) never
 * anchor: they nest inside an item, so their bottoms break the document
 * order `firstReaching` relies on, and no saved cursor can reach them. While
 * a subagent holds the reading line its own items anchor at a second level
 * (`pickInnerAnchor`), so its growth above the reader moves nothing.
 */
const OWN_ITEMS = '[data-chat-item]:not([data-chat-subagent] [data-chat-item])';
const ownItem = (id: string) =>
  `[data-chat-item="${CSS.escape(id)}"]:not([data-chat-subagent] [data-chat-item])`;

/** How long scrolling must pause before the reading position is saved. */
const SAVE_DELAY_MS = 300;
/** The fade of an arriving item (roadmap 3.7). */
const FADE_MS = 120;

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
 *
 * The reader's place (C15): the pane follows the newest message while the
 * reader is at the bottom. Away from it, it keeps the item at the reading
 * line where it is across older pages, trimmed edges and content that grows
 * (`scroll-anchor.ts`), and offers "Latest". It saves that place in the tab's
 * view state and reopens there through the pages around it (`view-state.ts`).
 */
export function ChatPane({
  session,
  readOnly,
  hints = null,
  subagents = false,
  promptAnswers = false,
  attachments = false,
  agentSettings = false,
  onShowTerminal,
}: {
  session: Session;
  readOnly: boolean;
  hints?: TranscriptHintSource | null;
  /** The host pages a subagent's own conversation (28.49, C18). */
  subagents?: boolean;
  /** The host answers a known permission prompt from the chat (28.51, C25). */
  promptAnswers?: boolean;
  /** The composer attaches files into `uploads/` (28.52, local transport, C27). */
  attachments?: boolean;
  /** The header reads and changes the model and effort (28.54, local transport, C29). */
  agentSettings?: boolean;
  /** Switches the tab to its terminal, where the pane can (Show in terminal). */
  onShowTerminal?: () => void;
}) {
  const viewKey = useViewStateKey('chat', session.id);
  // Where this tab last showed the chat, read once when the pane mounts.
  const [saved] = useState(() => readChatView(viewKey));
  const restoring = saved !== null && !saved.atBottom ? saved : null;
  const { snapshot, store } = useChatTranscript(session, hints, restoring?.cursor ?? null);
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
  // Messages sent from this window never fold into a continue marker (K5, K6).
  const own = useOwnEntries(session.id, CHAT_TERM, snapshot.entries, snapshot.events);
  const turns = useMemo(
    () => buildTurns(snapshot.entries, snapshot.events, own),
    [snapshot.entries, snapshot.events, own],
  );
  const cursors = useMemo(() => itemCursors(turns), [turns]);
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

  // The pane's work on the DOM, kept in one place. Every method reads the
  // current refs, so the observers set up once use the latest state.
  const place = useMemo(() => {
    // Where the pane last put the scroll itself, until the scroll event that follows.
    let ownTop: number | null = null;
    const setScroll = (scroller: HTMLElement, top: number) => {
      scroller.scrollTop = top;
      ownTop = scroller.scrollTop;
    };
    const parts = () => {
      const scroller = scrollerRef.current;
      const content = contentRef.current;
      return scroller && content && scroller.clientHeight > 0 ? { scroller, content } : null;
    };
    const itemTop = (scroller: HTMLElement, content: HTMLElement, id: string) => {
      const element = content.querySelector(ownItem(id));
      if (!element) return null;
      return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    };
    const section = (content: HTMLElement, agent: string) =>
      content.querySelector<HTMLElement>(`[data-chat-subagent="${CSS.escape(agent)}"]`);
    const nestedTop = (scroller: HTMLElement, content: HTMLElement, agent: string, id: string) => {
      const element = section(content, agent)?.querySelector(
        `[data-chat-item="${CSS.escape(id)}"]`,
      );
      if (!element) return null;
      return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    };
    const sectionEnd = (scroller: HTMLElement, content: HTMLElement, agent: string) => {
      const element = section(content, agent);
      if (!element) return null;
      return element.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top;
    };
    /** Boxes of `elements` in document order from the first that reaches below the line. */
    const reachingBoxes = (elements: ArrayLike<HTMLElement>, origin: number) => {
      const boxAt = (index: number): AnchorBox => {
        const element = elements[index]!;
        const rect = element.getBoundingClientRect();
        return {
          id: element.dataset.chatItem ?? element.dataset.chatSubagent ?? '',
          top: rect.top - origin,
          bottom: rect.bottom - origin,
        };
      };
      const first = firstReaching(elements.length, (index) => boxAt(index).bottom);
      const boxes: AnchorBox[] = [];
      for (let index = first; index < elements.length && boxes.length < ANCHOR_LIMIT; index += 1)
        boxes.push(boxAt(index));
      return { boxes, first, boxAt };
    };
    return {
      /** Measures the anchors at the reading line. */
      measure() {
        const found = parts();
        if (!found) return;
        const { scroller, content } = found;
        const origin = scroller.getBoundingClientRect().top;
        const items = content.querySelectorAll<HTMLElement>(OWN_ITEMS);
        const { boxes, first, boxAt } = reachingBoxes(items, origin);
        if (first >= items.length && items.length > 0) boxes.push(boxAt(items.length - 1));
        anchors.current = pickAnchors(boxes, scroller.clientHeight);
        // An open subagent in the item at the reading line anchors on its own items.
        const holder = items[Math.min(first, items.length - 1)];
        const sections = holder
          ? Array.from(holder.querySelectorAll<HTMLElement>('[data-chat-subagent]'), (element) => {
              const rect = element.getBoundingClientRect();
              return {
                id: element.dataset.chatSubagent ?? '',
                top: rect.top - origin,
                bottom: rect.bottom - origin,
              };
            })
          : [];
        inner.current = pickInnerAnchor(
          sections,
          (agent) => {
            const nested = section(content, agent);
            if (!nested) return [];
            return reachingBoxes(nested.querySelectorAll<HTMLElement>('[data-chat-item]'), origin)
              .boxes;
          },
          scroller.clientHeight,
        );
      },
      /**
       * Moves the scroll so the anchors stay where they were measured, then
       * keeps the same anchors: the items the reader was reading, not the
       * items that a change above happened to bring to the reading line.
       * Inside an open subagent its own anchor decides first (C18 review).
       */
      keep() {
        const found = parts();
        if (!found) return;
        const { scroller, content } = found;
        const held = inner.current;
        const innerMoved =
          held === null
            ? null
            : innerShift(
                held,
                (agent, id) => nestedTop(scroller, content, agent, id),
                (agent) => sectionEnd(scroller, content, agent),
              );
        const shift =
          innerMoved ?? anchorShift(anchors.current, (id) => itemTop(scroller, content, id));
        if (shift !== 0) setScroll(scroller, scroller.scrollTop + shift);
        const kept: ChatAnchor[] = [];
        for (const anchor of anchors.current) {
          const top = itemTop(scroller, content, anchor.id);
          if (top !== null) kept.push({ id: anchor.id, top });
        }
        if (kept.length === 0 || (held !== null && innerMoved === null)) {
          this.measure();
          return;
        }
        anchors.current = kept;
        if (held === null) return;
        const innerKept: ChatAnchor[] = [];
        for (const anchor of held.anchors) {
          const top = nestedTop(scroller, content, held.section, anchor.id);
          if (top !== null) innerKept.push({ id: anchor.id, top });
        }
        const end = sectionEnd(scroller, content, held.section);
        inner.current = { section: held.section, anchors: innerKept, end: end ?? held.end };
      },
      bottom() {
        const found = parts();
        if (found) setScroll(found.scroller, found.scroller.scrollHeight);
      },
      /** Puts a saved item at its saved offset. False when it is not shown. */
      restore(item: string, cursor: string, offset: number): boolean {
        const found = parts();
        if (!found) return false;
        const { scroller, content } = found;
        let top = itemTop(scroller, content, item);
        if (top === null)
          for (const [id, itemCursor] of cursorsRef.current) {
            if (itemCursor !== cursor) continue;
            top = itemTop(scroller, content, id);
            if (top !== null) break;
          }
        if (top === null) return false;
        setScroll(scroller, scroller.scrollTop + top - offset);
        return true;
      },
      /** Whether the scroll now is where the pane put it, for the scroll event that follows. */
      ownScroll() {
        const scroller = scrollerRef.current;
        const own = ownTop !== null && !!scroller && Math.abs(scroller.scrollTop - ownTop) < 1;
        ownTop = null;
        return own;
      },
      /** Saves the reading position in the tab's view state. */
      save() {
        if (!opened.current) return;
        const held = storeRef.current?.getSnapshot();
        const position = chatPositionOf({
          atBottom: following.current && (held?.atEnd ?? true),
          anchors: anchors.current,
          cursors: cursorsRef.current,
        });
        if (position) saveChatView(viewKey, position);
      },
    };
  }, [viewKey]);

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
  // An account switch in progress (28.67) shows the status it was decided at.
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
  const hasFooter =
    hasComposer || activity.line !== null || activity.attention !== null || activity.limit !== null;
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
  const showsHeader = agentSettings && !readOnly;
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
      <div
        ref={scrollerRef}
        // Focus target when the toggle switches here; not in the tab order.
        tabIndex={-1}
        data-chat-pane={session.id}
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
          <PendingMessages composer={composer} />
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
      {showsHeader ? (
        <div
          ref={headerRef}
          data-chat-header-band={session.id}
          className="chat-ground-band absolute inset-x-0 top-0"
        >
          <div className="mx-auto w-full max-w-[46rem] px-6">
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

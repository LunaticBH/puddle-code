import type { RefObject } from 'react';
import type { ChatStore } from './state/chat-store';
import {
  ANCHOR_LIMIT,
  anchorShift,
  firstReaching,
  innerShift,
  pickAnchors,
  pickInnerAnchor,
  type AnchorBox,
  type ChatAnchor,
  type InnerAnchor,
} from './scroll-anchor';
import { chatPositionOf, saveChatView } from './view-state';

/**
 * The session's own items. A subagent's items inside a call (C18) never
 * anchor: they nest inside an item, so their bottoms break the document
 * order `firstReaching` relies on, and no saved cursor can reach them. While
 * a subagent holds the reading line its own items anchor at a second level
 * (`pickInnerAnchor`), so its growth above the reader moves nothing.
 */
export const OWN_ITEMS = '[data-chat-item]:not([data-chat-subagent] [data-chat-item])';
export const ownItem = (id: string) =>
  `[data-chat-item="${CSS.escape(id)}"]:not([data-chat-subagent] [data-chat-item])`;

/** The refs the reading place reads. Every method reads them when called. */
export interface ReadingPlaceRefs {
  scrollerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  storeRef: RefObject<ChatStore | null>;
  cursorsRef: RefObject<Map<string, string>>;
  /** Following the newest message: at the bottom of a window that reaches the end. */
  following: RefObject<boolean>;
  opened: RefObject<boolean>;
  /** The items at the reading line when the pane last settled. */
  anchors: RefObject<ChatAnchor[]>;
  /** The reader's place inside an open subagent at the reading line (C18 review). */
  inner: RefObject<InnerAnchor | null>;
}

export type ReadingPlace = ReturnType<typeof createReadingPlace>;

/**
 * The reading surface's work on the DOM, kept in one place (chat-mode C15).
 * Every method reads the current refs, so the observers set up once use the
 * latest state.
 */
export function createReadingPlace(refs: ReadingPlaceRefs, viewKey: string | null) {
  const { scrollerRef, contentRef, storeRef, cursorsRef, following, opened, anchors, inner } = refs;
  // Where the pane last put the scroll itself, until the scroll event that follows.
  let ownTop: number | null = null;
  // Where the scroll was when the pane last put it or heard a scroll event.
  let lastTop: number | null = null;
  const setScroll = (scroller: HTMLElement, top: number) => {
    scroller.scrollTop = top;
    ownTop = scroller.scrollTop;
    lastTop = ownTop;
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
    const element = section(content, agent)?.querySelector(`[data-chat-item="${CSS.escape(id)}"]`);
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
    /**
     * The id of the first own item whose bottom is below the scroller's top,
     * or null when nothing is measured. Reads only: the anchors stay as they
     * are (Copy link, memory and history M10c).
     */
    readingItem(): string | null {
      const found = parts();
      if (!found) return null;
      const { scroller, content } = found;
      const items = content.querySelectorAll<HTMLElement>(OWN_ITEMS);
      const origin = scroller.getBoundingClientRect().top;
      const first = firstReaching(
        items.length,
        (index) => items[index]!.getBoundingClientRect().bottom - origin,
      );
      return items[first]?.dataset.chatItem ?? null;
    },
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
    /**
     * Whether the scroll now is the pane's or the browser's, for the scroll event
     * that follows: where the pane put it, or clamped to the end because content
     * shrank under a place past the new end. The clamp's event can come before
     * the pane's resize handler in a frame, so it is recognised by itself.
     */
    ownScroll() {
      const scroller = scrollerRef.current;
      const before = lastTop;
      const placed = ownTop;
      ownTop = null;
      if (!scroller) return false;
      const top = scroller.scrollTop;
      lastTop = top;
      if (placed !== null && Math.abs(top - placed) < 1) return true;
      const end = scroller.scrollHeight - scroller.clientHeight;
      return before !== null && before > end + 0.5 && Math.abs(top - end) < 1;
    },
    /**
     * Saves the reading position in the tab's view state. `atEnd` is the
     * window's when the DOM still shows an earlier snapshot than the store's
     * (a reveal about to replace it, memory and history M10a). A view with no
     * key keeps no place (memory and history M10b).
     */
    save(atEnd?: boolean) {
      if (viewKey === null || !opened.current) return;
      const held = storeRef.current?.getSnapshot();
      const position = chatPositionOf({
        atBottom: following.current && (atEnd ?? held?.atEnd ?? true),
        anchors: anchors.current,
        cursors: cursorsRef.current,
      });
      if (position) saveChatView(viewKey, position);
    },
  };
}

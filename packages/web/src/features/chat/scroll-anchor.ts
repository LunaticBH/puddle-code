/**
 * Where the chat keeps the reader's place (chat-mode C15, roadmap 3.7). Pure
 * arithmetic over measured boxes, so it is tested without a DOM. The pane
 * measures its items, keeps a few anchors, and after any change above the
 * reading line (an older page prepended, a diagram or a font that grew, a
 * trimmed edge, a turn that rendered for the first time) moves its scroll by
 * exactly what the anchor moved. The browser's own scroll anchoring is off in
 * the chat, so the two never correct the same change twice.
 *
 * The reading line is the top edge of the scroller. Box positions are in
 * pixels relative to it: negative above, positive below.
 */

/** How close to the bottom still counts as reading the newest messages. */
export const BOTTOM_SLACK_PX = 4;

/** Anchors kept at once, so one survives when trimming drops the first. */
export const ANCHOR_LIMIT = 8;

export interface AnchorBox {
  id: string;
  top: number;
  bottom: number;
}

export interface ChatAnchor {
  id: string;
  /** The item's top relative to the reading line when it was measured. */
  top: number;
}

export function isAtBottom(
  scroller: { scrollTop: number; clientHeight: number; scrollHeight: number },
  slack = BOTTOM_SLACK_PX,
): boolean {
  return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - slack;
}

/**
 * The anchors for boxes in document order: the first item that reaches below
 * the reading line, then the items after it that start inside the viewport,
 * at most `max`. When every item lies above the reading line, the last one.
 */
export function pickAnchors(
  boxes: readonly AnchorBox[],
  viewportHeight: number,
  max = ANCHOR_LIMIT,
): ChatAnchor[] {
  const anchors: ChatAnchor[] = [];
  for (const box of boxes) {
    if (anchors.length >= max) break;
    if (anchors.length === 0) {
      if (box.bottom > 0) anchors.push({ id: box.id, top: box.top });
    } else if (box.top < viewportHeight) anchors.push({ id: box.id, top: box.top });
    else break;
  }
  const last = boxes.at(-1);
  if (anchors.length === 0 && last) anchors.push({ id: last.id, top: last.top });
  return anchors;
}

/**
 * The index of the first of `count` items in document order whose bottom lies
 * below the reading line, or `count` when none does. Item bottoms only grow
 * down the list, so a binary search reads a handful of boxes, not all of them.
 */
export function firstReaching(count: number, bottomAt: (index: number) => number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bottomAt(middle) > 0) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * How far to move the scroll so the reading line stays on the same content:
 * how far the first anchor still present moved, or 0 when none is.
 */
export function anchorShift(
  anchors: readonly ChatAnchor[],
  topOf: (id: string) => number | null,
): number {
  for (const anchor of anchors) {
    const top = topOf(anchor.id);
    if (top !== null) return top - anchor.top;
  }
  return 0;
}

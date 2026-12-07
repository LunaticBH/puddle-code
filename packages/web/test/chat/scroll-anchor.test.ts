import { describe, expect, it } from 'vitest';
import {
  anchorShift,
  firstReaching,
  isAtBottom,
  pickAnchors,
  type AnchorBox,
} from '../../src/features/chat/scroll-anchor';

/** Boxes of `height` px stacked from `top`, relative to the reading line. */
function stack(ids: readonly string[], top: number, height = 100): AnchorBox[] {
  return ids.map((id, index) => ({
    id,
    top: top + index * height,
    bottom: top + (index + 1) * height,
  }));
}

/** The tops of boxes, as the pane measures them after a change. */
const measured = (boxes: readonly AnchorBox[]) => {
  const tops = new Map(boxes.map((box) => [box.id, box.top]));
  return (id: string) => tops.get(id) ?? null;
};

describe('chat scroll anchor', () => {
  it('anchors on the first item that reaches below the reading line', () => {
    // Items a and b lie above the viewport, c straddles its top edge.
    const boxes = stack(['a', 'b', 'c', 'd', 'e'], -250);
    expect(pickAnchors(boxes, 300).map((anchor) => anchor.id)).toEqual(['c', 'd', 'e']);
    expect(pickAnchors(boxes, 300)[0]).toEqual({ id: 'c', top: -50 });
  });

  it('keeps at most a few anchors, and none past the viewport', () => {
    const boxes = stack(['a', 'b', 'c', 'd', 'e', 'f'], 0, 50);
    expect(pickAnchors(boxes, 120).map((anchor) => anchor.id)).toEqual(['a', 'b', 'c']);
    expect(pickAnchors(boxes, 1000, 2).map((anchor) => anchor.id)).toEqual(['a', 'b']);
  });

  it('falls back to the last item when every item lies above the reading line', () => {
    const boxes = stack(['a', 'b'], -500);
    expect(pickAnchors(boxes, 300)).toEqual([{ id: 'b', top: -400 }]);
    expect(pickAnchors([], 300)).toEqual([]);
  });

  it('moves the scroll by exactly what a prepend added above the anchor', () => {
    const before = stack(['m', 'n', 'o'], -30);
    const anchors = pickAnchors(before, 300);
    // A page of 40 items of 25 px each now sits above m.
    const after = stack(['m', 'n', 'o'], -30 + 1000);
    expect(anchorShift(anchors, measured(after))).toBe(1000);
  });

  it('moves the scroll by what grew above the anchor and not by growth below it', () => {
    const anchors = pickAnchors(stack(['p', 'q', 'r'], 10), 300);
    // A diagram above p rendered 240 px taller.
    expect(anchorShift(anchors, measured(stack(['p', 'q', 'r'], 250)))).toBe(240);
    // The same diagram inside r, below the reading line, moves nothing above it.
    const grown = stack(['p', 'q', 'r'], 10);
    grown[2] = { ...grown[2]!, bottom: grown[2]!.bottom + 240 };
    expect(anchorShift(anchors, measured(grown))).toBe(0);
  });

  it('keeps the reading line when content above shrinks', () => {
    const anchors = pickAnchors(stack(['p', 'q'], -20), 300);
    expect(anchorShift(anchors, measured(stack(['p', 'q'], -80)))).toBe(-60);
  });

  it('follows the next anchor when the first one left the window', () => {
    const anchors = pickAnchors(stack(['s', 't', 'u'], -40), 300);
    // Trimming dropped s, and a newer page moved t up by 15 px.
    expect(anchorShift(anchors, measured(stack(['t', 'u'], 45)))).toBe(-15);
    expect(anchorShift(anchors, measured([]))).toBe(0);
    expect(anchorShift([], measured(stack(['t'], 0)))).toBe(0);
  });

  it('finds the first item below the reading line with a few reads', () => {
    const boxes = stack(
      Array.from({ length: 600 }, (_, index) => `i${index}`),
      -12_345,
      30,
    );
    const reads: number[] = [];
    const index = firstReaching(boxes.length, (at) => {
      reads.push(at);
      return boxes[at]!.bottom;
    });
    expect(boxes[index]!.top).toBeLessThanOrEqual(0);
    expect(boxes[index]!.bottom).toBeGreaterThan(0);
    expect(reads.length).toBeLessThanOrEqual(10);
    expect(firstReaching(3, () => -1)).toBe(3);
    expect(firstReaching(3, () => 5)).toBe(0);
    expect(firstReaching(0, () => 5)).toBe(0);
  });

  it('counts the bottom within a small slack as reading the newest messages', () => {
    expect(isAtBottom({ scrollTop: 696, clientHeight: 300, scrollHeight: 1000 })).toBe(true);
    expect(isAtBottom({ scrollTop: 690, clientHeight: 300, scrollHeight: 1000 })).toBe(false);
    expect(isAtBottom({ scrollTop: 0, clientHeight: 300, scrollHeight: 200 })).toBe(true);
  });
});

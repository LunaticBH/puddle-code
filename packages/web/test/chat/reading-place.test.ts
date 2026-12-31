import { describe, expect, it } from 'vitest';
import { createReadingPlace } from '../../src/features/chat/reading-place';

/**
 * Which scroll events the reading place calls its own (chat-mode C15). The
 * pane reads every other scroll as the reader moving: it drops a reveal's
 * line and stops following. A scroll the browser makes when content shrinks
 * under a place past the new end is nobody's movement, whichever comes first
 * in the frame, the scroll event or the pane's resize handler.
 */

/** A scroller as the browser keeps it: the top never passes the end. */
function scrollerOf(height: number, client = 820) {
  let top = 0;
  const box = {
    clientHeight: client,
    scrollHeight: height,
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      top = Math.max(0, Math.min(value, box.scrollHeight - box.clientHeight));
    },
    /** Content changed height. The browser clamps a top past the new end. */
    resize(next: number) {
      box.scrollHeight = next;
      box.scrollTop = top;
    },
  };
  return box;
}

function placeOn(scroller: ReturnType<typeof scrollerOf>) {
  const ref = <T>(current: T) => ({ current });
  return createReadingPlace(
    {
      scrollerRef: ref(scroller as unknown as HTMLDivElement),
      contentRef: ref({} as HTMLDivElement),
      storeRef: ref(null),
      cursorsRef: ref(new Map<string, string>()),
      following: ref(true),
      opened: ref(true),
      anchors: ref([]),
      inner: ref(null),
    },
    null,
  );
}

describe('reading place own scrolls', () => {
  it('calls the scroll that follows its own placement its own', () => {
    const scroller = scrollerOf(6881);
    const place = placeOn(scroller);
    place.bottom();
    expect(place.ownScroll()).toBe(true);
  });

  it('calls a clamp its own when content shrank before the pane moved', () => {
    const scroller = scrollerOf(6881);
    const place = placeOn(scroller);
    place.bottom();
    expect(place.ownScroll()).toBe(true);
    // A diagram drawn above the end takes less room than its source did.
    scroller.resize(6808);
    expect(scroller.scrollTop).toBe(6808 - 820);
    expect(place.ownScroll()).toBe(true);
  });

  it('calls a clamp its own after the pane went to the new end first', () => {
    const scroller = scrollerOf(6881);
    const place = placeOn(scroller);
    place.bottom();
    expect(place.ownScroll()).toBe(true);
    scroller.resize(6808);
    place.bottom();
    expect(place.ownScroll()).toBe(true);
  });

  it('calls a clamp its own at the end the reader reached by hand', () => {
    const scroller = scrollerOf(6881);
    const place = placeOn(scroller);
    scroller.scrollTop = 6881;
    expect(place.ownScroll()).toBe(false);
    scroller.resize(6808);
    expect(place.ownScroll()).toBe(true);
  });

  it('leaves the reader’s own scrolls to the reader', () => {
    const scroller = scrollerOf(6881);
    const place = placeOn(scroller);
    place.bottom();
    expect(place.ownScroll()).toBe(true);
    scroller.scrollTop = 4000;
    expect(place.ownScroll()).toBe(false);
    scroller.scrollTop = 6881;
    expect(place.ownScroll()).toBe(false);
    // Up again after a clamp: still the reader's.
    scroller.resize(6808);
    expect(place.ownScroll()).toBe(true);
    scroller.scrollTop = 5000;
    expect(place.ownScroll()).toBe(false);
  });

  it('leaves a scroll the reader made while content grew to the reader', () => {
    const scroller = scrollerOf(6881);
    const place = placeOn(scroller);
    place.bottom();
    expect(place.ownScroll()).toBe(true);
    scroller.resize(7000);
    scroller.scrollTop = 7000;
    expect(place.ownScroll()).toBe(false);
  });
});
